/**
 * 创作域·图片创作：文生图入库（ImageStore）、动作分发（image/list、image/catalog、image/generate）、
 * 两个 Agent 工具（daily_creation_image_generate、daily_creation_image_list）与图片描述 / 问答的降级行为。
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { imageStore } from '../../src/daily/artifacts.ts'
import { creationImageAction, creationImageTools } from '../../src/creations/image-actions.ts'
import {
  DESCRIBE_IMAGE_SYSTEM_PROMPT, IMAGE_DESCRIPTION_REQUIRED_MESSAGE, IMAGE_EMPTY_BYTES_MESSAGE, IMAGE_EMPTY_PROMPT_MESSAGE,
  IMAGE_EMPTY_RESULT_MESSAGE, IMAGE_MEDIA_UNAVAILABLE_MESSAGE, IMAGE_VISION_UNSUPPORTED_MESSAGE, LLM_UNAVAILABLE_MESSAGE,
  describeImage, describeImagePrompt, generateImage, imageExtFor, imageExtOfBytes, imageNameFor, listGenerated, listImages,
} from '../../src/creations/image-tools.ts'
import { CreationService } from '../../src/creations/service.ts'
import type { PrototypeMediaBridge } from '../../src/daily/public.ts'
import { removeTreeTolerant } from '../helpers/cleanup.host.ts'

const exec = { signal: new AbortController().signal } as never

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString('base64')

let home = ''
let originHome: string | undefined
const roots: string[] = []

beforeEach(() => {
  originHome = process.env.DSH_HOME
  home = mkdtempSync(join(tmpdir(), 'awb-creation-image-'))
  roots.push(home)
  process.env.DSH_HOME = home
})

afterEach(async () => {
  // 共享图片库是进程级单例：先清掉本文件创建的图片，再恢复环境变量并清理临时目录。
  try {
    const store = await imageStore()
    for (const item of store.list()) await store.remove(item.id)
  } catch { /* 尚未初始化时忽略。 */ }
  if (originHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originHome
  vi.unstubAllGlobals()
  for (const root of roots.splice(0)) await removeTreeTolerant(root)
})

function stubPngFetch (): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(PNG_BYTES, { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function mediaOf (generate: ReturnType<typeof vi.fn>): PrototypeMediaBridge {
  return { imageGenerate: generate } as unknown as PrototypeMediaBridge
}

function toolOf (tools: ToolDefinition[], name: string): ToolDefinition {
  const found = tools.find(tool => tool.name === name)
  if (!found) throw new Error(`tool missing: ${name}`)
  return found
}

describe('generateImage', () => {
  it('generates an image through the media bridge and stores it in the unified image library', async () => {
    const imageGenerate = vi.fn(async () => ({ model: 'm-img', images: [{ url: 'https://example.test/a.png' }] }))
    const fetchMock = stubPngFetch()
    const service = await CreationService.create({ media: mediaOf(imageGenerate) })

    const result = await generateImage(service, { prompt: '  一只橘猫在窗台上  ' })

    expect(imageGenerate).toHaveBeenCalledTimes(1)
    const [input, signal] = imageGenerate.mock.calls[0] as unknown as [Record<string, unknown>, AbortSignal]
    expect(input).toEqual({ prompt: '一只橘猫在窗台上', count: 1, size: '1024x1536' })
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect((fetchMock.mock.calls[0] as unknown[])[0]).toBe('https://example.test/a.png')

    expect(result.model).toBe('m-img')
    expect(result.prompt).toBe('一只橘猫在窗台上')
    expect(result.artifact.kind).toBe('image')
    expect(result.artifact.previewKind).toBe('image')
    expect(result.artifact.title).toMatch(/^生成图片-\d+\.png$/)
    expect(result.artifact.previewUrl).toBe(`/api/intelligent-work/daily/download?what=image&id=${encodeURIComponent(String(result.artifact.rawId))}`)

    const store = await imageStore()
    const records = store.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ id: result.artifact.rawId, name: result.artifact.title, ext: 'png', source: 'generate', bytes: PNG_BYTES.length })
    const { bytes } = await store.bytes(String(result.artifact.rawId))
    expect(Buffer.from(bytes).equals(PNG_BYTES)).toBe(true)

    const listed = await listGenerated()
    expect(listed.map(item => item.id)).toEqual([result.artifact.id])
  })

  it('uses the settings aspect ratio for the default size and passes model / custom size / source', async () => {
    const imageGenerate = vi.fn(async () => ({ model: 'm-img', images: [{ url: 'https://example.test/a.png' }] }))
    stubPngFetch()
    const service = await CreationService.create({ media: mediaOf(imageGenerate) })
    await service.saveSettings({ aspectRatio: '16:9', imageModel: 'img-default' })

    const first = await generateImage(service, { prompt: '海边日落', source: 'my-source' })
    const [firstInput] = imageGenerate.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(firstInput).toEqual({ prompt: '海边日落', count: 1, model: 'img-default', size: '1536x1024' })
    expect(first.artifact.title).toMatch(/\.png$/)
    const store = await imageStore()
    expect(store.list().find(item => item.id === first.artifact.rawId)?.source).toBe('my-source')

    const second = await generateImage(service, { prompt: '城市夜景', model: 'img-explicit', size: '512x512' })
    const [secondInput] = imageGenerate.mock.calls[1] as unknown as [Record<string, unknown>]
    expect(secondInput).toEqual({ prompt: '城市夜景', count: 1, model: 'img-explicit', size: '512x512' })
    expect(second.artifact.kind).toBe('image')
  })

  it('reads local file paths and detects jpg from bytes', async () => {
    const source = join(home, 'source-file.jpg')
    writeFileSync(source, JPG_BYTES)
    const imageGenerate = vi.fn(async () => ({ model: 'm-local', images: [{ path: source }] }))
    const service = await CreationService.create({ media: mediaOf(imageGenerate) })

    const result = await generateImage(service, { prompt: '黑白人像', name: '人像' })
    expect(result.artifact.title).toBe('人像.jpg')
    const store = await imageStore()
    const record = store.get(String(result.artifact.rawId))
    expect(record).toMatchObject({ ext: 'jpg', bytes: JPG_BYTES.length, source: 'generate' })
  })

  it('keeps the user-provided name consistent with the actual bytes extension', async () => {
    const imageGenerate = vi.fn(async () => ({ model: 'm-img', images: [{ url: 'https://example.test/a.png' }] }))
    stubPngFetch()
    const service = await CreationService.create({ media: mediaOf(imageGenerate) })

    const fixed = await generateImage(service, { prompt: '海报', name: '活动海报.jpg' })
    expect(fixed.artifact.title).toBe('活动海报.png')

    const kept = await generateImage(service, { prompt: '海报', name: '活动海报.png' })
    expect(kept.artifact.title).toBe('活动海报.png')

    const longName = await generateImage(service, { prompt: '海报', name: '长'.repeat(300) })
    expect(longName.artifact.title.length).toBeLessThanOrEqual(160)
    expect(longName.artifact.title.endsWith('.png')).toBe(true)
  })

  it('rejects an empty prompt', async () => {
    const imageGenerate = vi.fn(async () => ({ model: 'm-img', images: [{ url: 'https://example.test/a.png' }] }))
    const service = await CreationService.create({ media: mediaOf(imageGenerate) })
    await expect(generateImage(service, { prompt: '   ' })).rejects.toThrow(IMAGE_EMPTY_PROMPT_MESSAGE)
    await expect(generateImage(service, {})).rejects.toThrow(IMAGE_EMPTY_PROMPT_MESSAGE)
    expect(imageGenerate).not.toHaveBeenCalled()
  })

  it('reports an actionable error without the media bridge', async () => {
    const service = await CreationService.create()
    await expect(generateImage(service, { prompt: '无媒体桥' })).rejects.toThrow(IMAGE_MEDIA_UNAVAILABLE_MESSAGE)
    const withoutGenerate = await CreationService.create({ media: {} })
    await expect(generateImage(withoutGenerate, { prompt: '无生图方法' })).rejects.toThrow(IMAGE_MEDIA_UNAVAILABLE_MESSAGE)
  })

  it('rejects an empty images result and empty bytes', async () => {
    const empty = vi.fn(async () => ({ model: 'm-img', images: [] }))
    const service = await CreationService.create({ media: mediaOf(empty) })
    await expect(generateImage(service, { prompt: '空结果' })).rejects.toThrow(IMAGE_EMPTY_RESULT_MESSAGE)

    const noSource = vi.fn(async () => ({ model: 'm-img', images: [{ url: '', path: '' }] }))
    const service2 = await CreationService.create({ media: mediaOf(noSource) })
    await expect(generateImage(service2, { prompt: '空地址' })).rejects.toThrow(IMAGE_EMPTY_RESULT_MESSAGE)

    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(0), { status: 200 })))
    const withUrl = vi.fn(async () => ({ model: 'm-img', images: [{ url: 'https://example.test/empty.png' }] }))
    const service3 = await CreationService.create({ media: mediaOf(withUrl) })
    await expect(generateImage(service3, { prompt: '空字节' })).rejects.toThrow(IMAGE_EMPTY_BYTES_MESSAGE)
  })

  it('rejects an oversized image response before storing it', async () => {
    const headers = new Headers({ 'content-length': String(50 * 1024 * 1024 + 1) })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(PNG_BYTES, { status: 200, headers })))
    const imageGenerate = vi.fn(async () => ({ model: 'm-img', images: [{ url: 'https://example.test/huge.png' }] }))
    const service = await CreationService.create({ media: mediaOf(imageGenerate) })
    await expect(generateImage(service, { prompt: '超大图' })).rejects.toThrow('图片超过 50 MB 上限')
    expect((await imageStore()).list()).toHaveLength(0)
  })

  it('detects png and jpg from the first bytes and normalizes names', () => {
    expect(imageExtOfBytes(new Uint8Array(PNG_BYTES))).toBe('png')
    expect(imageExtOfBytes(new Uint8Array(JPG_BYTES))).toBe('jpg')
    expect(imageExtOfBytes(new Uint8Array([]))).toBe('jpg')
    expect(imageExtFor('https://example.test/a.png', new Uint8Array(PNG_BYTES))).toBe('png')
    expect(imageExtFor('https://example.test/a.webp?x=1', new Uint8Array(JPG_BYTES))).toBe('webp')
    expect(imageExtFor('https://example.test/a', new Uint8Array(JPG_BYTES))).toBe('jpg')
    expect(imageExtFor(join(home, 'a.png'), new Uint8Array(JPG_BYTES))).toBe('jpg')
    expect(imageNameFor('', 'png', 123456)).toBe('生成图片-123456.png')
    expect(imageNameFor('封面', 'jpg', 123456)).toBe('封面.jpg')
    expect(imageNameFor('封面.png', 'jpg', 123456)).toBe('封面.jpg')
    expect(imageNameFor('封面.jpeg', 'jpg', 123456)).toBe('封面.jpeg')
    expect(imageNameFor('封面.', 'png', 123456)).toBe('封面.png')
    expect(imageNameFor(`${'a'.repeat(200)}.png`, 'png', 123456)).toHaveLength(160)
  })
})

describe('listImages', () => {
  it('lists all images or filters by source', async () => {
    const store = await imageStore()
    await store.save({ name: 'a.png', base64: PNG_BASE64, source: 'generate' })
    await store.save({ name: 'b.png', base64: PNG_BASE64, source: 'upload' })

    const all = await listImages()
    expect(all).toHaveLength(2)
    expect(all.every(item => item.kind === 'image')).toBe(true)
    const generated = await listImages('generate')
    expect(generated.map(item => item.title)).toEqual(['a.png'])
    expect((await listGenerated()).map(item => item.title)).toEqual(['a.png'])
    expect(await listImages('   ')).toHaveLength(2)
    expect(await listImages('missing')).toEqual([])
  })
})

describe('describeImage', () => {
  function fakeLlm (reply = '图片描述结果') {
    const complete = vi.fn(async (_input: unknown) => reply)
    const selection = vi.fn(() => ({ provider: 'p', model: 'm-text' }))
    return { llm: { complete, json: vi.fn(), selection } as never, complete, selection }
  }

  it('answers from a text description through the host model gateway', async () => {
    const { llm, complete } = fakeLlm('主体是橘猫，构图居中。')
    const service = await CreationService.create({ llm })
    const result = await describeImage(service, { name: 'cat.png', prompt: '主体是什么？', description: '一只橘猫坐在窗台上，夕阳侧光。' })

    expect(result).toMatchObject({ answer: '主体是橘猫，构图居中。', model: 'm-text', name: 'cat.png', question: '主体是什么？', mode: 'text' })
    expect(result.note).toContain('没有看到图片')
    expect(complete).toHaveBeenCalledTimes(1)
    const [input] = complete.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(input).toMatchObject({ system: DESCRIBE_IMAGE_SYSTEM_PROMPT, maxTokens: 1200 })
    expect(String(input.system)).toContain('视觉与图像分析专家')
    expect(String(input.user)).toContain('cat.png')
    expect(String(input.user)).toContain('一只橘猫坐在窗台上，夕阳侧光。')
    expect(String(input.user)).toContain('主体是什么？')
  })

  it('uses the default question when prompt is omitted', async () => {
    const { llm, complete } = fakeLlm()
    const service = await CreationService.create({ llm })
    const result = await describeImage(service, { name: 'scene.png', description: '雨夜街道，霓虹倒影。' })
    expect(result.question).toContain('请概括这张图片的内容')
    const [input] = complete.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(String(input.user)).toContain('请概括这张图片的内容')
  })

  it('refuses base64 image input instead of pretending the model saw the image', async () => {
    const { llm, complete } = fakeLlm()
    const service = await CreationService.create({ llm })
    await expect(describeImage(service, { name: 'cat.png', base64: `data:image/png;base64,${PNG_BASE64}`, prompt: '描述图片' }))
      .rejects.toThrow(IMAGE_VISION_UNSUPPORTED_MESSAGE)
    await expect(describeImage(service, { base64: PNG_BASE64 })).rejects.toThrow(IMAGE_VISION_UNSUPPORTED_MESSAGE)
    expect(complete).not.toHaveBeenCalled()
  })

  it('requires a text description when no image payload is given', async () => {
    const { llm, complete } = fakeLlm()
    const service = await CreationService.create({ llm })
    await expect(describeImage(service, { name: 'cat.png', prompt: '这是什么？' })).rejects.toThrow(IMAGE_DESCRIPTION_REQUIRED_MESSAGE)
    expect(complete).not.toHaveBeenCalled()
  })

  it('reports an actionable error without the host model gateway', async () => {
    const service = await CreationService.create()
    await expect(describeImage(service, { name: 'cat.png', description: '一只橘猫' })).rejects.toThrow(LLM_UNAVAILABLE_MESSAGE)
  })

  it('builds a pure-text prompt that never claims the model can see the image', () => {
    const prompt = describeImagePrompt({ name: 'a.png', prompt: '配色如何？', description: '蓝底白字海报。' })
    expect(prompt.system).toBe(DESCRIBE_IMAGE_SYSTEM_PROMPT)
    expect(prompt.user).toContain('当前模型看不到图片本身')
    expect(prompt.user).toContain('蓝底白字海报。')
    expect(prompt.user).toContain('配色如何？')
  })
})

describe('creationImageAction', () => {
  const ctxOf = (service: CreationService, method: 'GET' | 'POST', action: string, body: Record<string, unknown> = {}, query = '') =>
    ({ service, method, action, body, query: new URLSearchParams(query) })

  it('returns the image catalog from settings and media availability', async () => {
    const noMedia = await CreationService.create()
    expect(await creationImageAction(ctxOf(noMedia, 'GET', 'image/catalog')))
      .toEqual({ imageModel: '', aspectRatio: '9:16', size: '1024x1536', mediaAvailable: false })

    const imageGenerate = vi.fn(async () => ({ model: 'm-img', images: [{ url: 'https://example.test/a.png' }] }))
    const service = await CreationService.create({ media: mediaOf(imageGenerate) })
    await service.saveSettings({ imageModel: 'img-custom', aspectRatio: '16:9' })
    expect(await creationImageAction(ctxOf(service, 'GET', 'image/catalog')))
      .toEqual({ imageModel: 'img-custom', aspectRatio: '16:9', size: '1536x1024', mediaAvailable: true })
  })

  it('lists images and filters by source', async () => {
    const store = await imageStore()
    await store.save({ name: 'g.png', base64: PNG_BASE64, source: 'generate' })
    await store.save({ name: 'u.png', base64: PNG_BASE64, source: 'upload' })
    const service = await CreationService.create()

    const all = await creationImageAction(ctxOf(service, 'GET', 'image/list')) as Array<{ title: string }>
    expect(all.map(item => item.title).sort()).toEqual(['g.png', 'u.png'])
    const generated = await creationImageAction(ctxOf(service, 'GET', 'image/list', {}, 'source=generate')) as Array<{ title: string }>
    expect(generated.map(item => item.title)).toEqual(['g.png'])
  })

  it('generates an image through POST image/generate', async () => {
    const imageGenerate = vi.fn(async () => ({ model: 'm-img', images: [{ url: 'https://example.test/a.png' }] }))
    stubPngFetch()
    const service = await CreationService.create({ media: mediaOf(imageGenerate) })
    const result = await creationImageAction(ctxOf(service, 'POST', 'image/generate', { prompt: '窗台上的橘猫', name: '窗台橘猫' })) as {
      artifact: { kind: string; title: string }
      model: string
      prompt: string
    }
    expect(result).toMatchObject({ model: 'm-img', prompt: '窗台上的橘猫' })
    expect(result.artifact.kind).toBe('image')
    expect(result.artifact.title).toBe('窗台橘猫.png')

    const invalid = await CreationService.create()
    await expect(Promise.resolve(creationImageAction(ctxOf(invalid, 'POST', 'image/generate', { prompt: '' }))))
      .rejects.toThrow(IMAGE_EMPTY_PROMPT_MESSAGE)
  })

  it('returns undefined for unknown actions', () => {
    const service = CreationService.empty()
    expect(creationImageAction(ctxOf(service, 'GET', 'image/unknown'))).toBeUndefined()
    expect(creationImageAction(ctxOf(service, 'POST', 'image/unknown'))).toBeUndefined()
    expect(creationImageAction(ctxOf(service, 'POST', 'image/list'))).toBeUndefined()
    expect(creationImageAction(ctxOf(service, 'GET', 'image/generate'))).toBeUndefined()
  })
})

describe('creationImageTools', () => {
  it('exposes two deferred tools that generate and list images', async () => {
    const imageGenerate = vi.fn(async () => ({ model: 'm-img', images: [{ url: 'https://example.test/a.png' }] }))
    stubPngFetch()
    const service = await CreationService.create({ media: mediaOf(imageGenerate) })
    const tools = creationImageTools(service)
    const generate = toolOf(tools, 'daily_creation_image_generate')
    const list = toolOf(tools, 'daily_creation_image_list')
    expect(tools).toHaveLength(2)
    expect(generate.deferLoading).toBe(true)
    expect(list.deferLoading).toBe(true)
    expect(generate.description).toContain('英文：')
    expect(list.description).toContain('英文：')

    const created = await generate.execute({ prompt: '工具生成', name: '工具图', source: 'generate' }, exec) as {
      artifact: { id: string; kind: string; title: string; previewUrl: string }
      model: string
      prompt: string
    }
    expect(created.artifact.kind).toBe('image')
    expect(created.artifact.title).toBe('工具图.png')
    expect(created.model).toBe('m-img')
    expect(created.prompt).toBe('工具生成')
    expect(created.artifact.previewUrl)
      .toBe(`/api/intelligent-work/daily/download?what=image&id=${encodeURIComponent(created.artifact.id.replace(/^image:/, ''))}`)

    const listed = await list.execute({ source: 'generate' }, exec) as Array<{ id: string }>
    expect(listed.map(item => item.id)).toEqual([created.artifact.id])
    const none = await list.execute({ source: 'other' }, exec) as unknown[]
    expect(none).toEqual([])

    await expect(generate.execute({ prompt: '   ' }, exec)).rejects.toThrow(IMAGE_EMPTY_PROMPT_MESSAGE)
  })

  it('validates that prompt is required', async () => {
    const service = CreationService.empty()
    const generate = toolOf(creationImageTools(service), 'daily_creation_image_generate')
    await expect(generate.execute({}, exec)).rejects.toThrow()
  })
})
