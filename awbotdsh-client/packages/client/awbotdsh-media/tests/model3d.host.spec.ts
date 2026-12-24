/**
 * 3D 生成（图片 → 3D）宿主层单测：模型解析顺序、模型目录、DSH 模型网关注入调用、
 * 输出解析（data URL / JSON / URL）与落盘。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MODEL_3D_MAX_IMAGE_BYTES } from '../src/contract/model3d.ts'
import {
  generateModel3d,
  missingModel3dError,
  parseModel3dReply,
  readModel3dCatalog,
  resolveModel3d,
} from '../src/models/model3d.ts'
import type { DramaSettings } from '../src/types.ts'
import { createProject, projectDir } from '../src/store.ts'

const PROJECT_ID = 'prj_model3d'
let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-model3d-'))
  await createProject(workspace, {
    id: PROJECT_ID,
    title: '3D 生成',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 1,
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(workspace, { recursive: true, force: true })
})

/** 合法 GLB 的最小字节：魔数 glTF + 版本 2。 */
function sampleGlb(text = 'hello'): Uint8Array {
  const bytes = new Uint8Array(12 + text.length)
  bytes[0] = 0x67
  bytes[1] = 0x6c
  bytes[2] = 0x54
  bytes[3] = 0x46
  const view = new DataView(bytes.buffer)
  view.setUint32(4, 2, true)
  for (let i = 0; i < text.length; i += 1) bytes[12 + i] = text.charCodeAt(i)
  return bytes
}

const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgo='

interface FakeOptions {
  readonly providers?: readonly { readonly id: string; readonly name?: string }[]
  readonly models?: Readonly<Record<string, readonly { readonly id: string; readonly name?: string }[]>>
  readonly reply?: string
  readonly streamError?: Error
  readonly modelDefaults?: Record<string, { provider: string; model: string } | null>
  readonly platformDefaults?: Record<string, string>
  readonly attachments?: boolean
  readonly ignoreAttachments?: boolean
  /** 指定 provider 的 listModels 抛错，用于验证目录容错。 */
  readonly failingProviders?: readonly string[]
  /** 流结束原因，默认 `{ kind: 'stop' }`；用于模拟网关异常结束。 */
  readonly finishReason?: { readonly kind: string; readonly message?: string }
}

/** 构造带 DSH 模型网关、分类默认和附件服务的假 Context。 */
function fakeCtx(options: FakeOptions = {}) {
  const models = options.models ?? { dsh: [{ id: 'hy3d-2.1', name: 'Hunyuan3D 2.1' }] }
  const providers = options.providers ?? Object.keys(models).map(id => ({ id, name: id }))
  const savedImages: Array<{ data: Uint8Array; mediaType: string }> = []
  const finishReason = options.finishReason ?? { kind: 'stop' }
  const prepareCall = vi.fn(async (config: { provider: string; model: string }) => ({
    config,
    stream: async function* (request: { messages: Array<Record<string, unknown>> }) {
      requests.push(request)
      if (options.streamError) throw options.streamError
      yield { type: 'text-delta', index: 0, text: options.reply ?? '' }
      yield { type: 'finish', reason: finishReason }
    },
  }))
  const requests: Array<Record<string, unknown>> = []
  const ctx = {
    llm: {
      listProviders: () => providers,
      listModels: async (provider: string) => {
        if (options.failingProviders?.includes(provider)) throw new Error(`provider ${provider} offline`)
        return models[provider] ?? []
      },
      prepareCall,
    },
    get: (name: string) => {
      if (name === 'awbotdshPlatformModel') return { defaults: () => options.platformDefaults ?? {} }
      if (name === 'awbotdshModelDefaults') return { get: (kind: string) => options.modelDefaults?.[kind] ?? null }
      if (name === 'attachments' && options.attachments !== false) {
        return {
          saveImage: async (input: { data: Uint8Array; mediaType: string }) => {
            savedImages.push(input)
            return { id: `att-${savedImages.length}`, mediaType: input.mediaType, width: 16, height: 16, bytes: input.data.byteLength }
          },
        }
      }
      return undefined
    },
  } as unknown as Context
  return { ctx, prepareCall, requests, savedImages }
}

function settings(overrides: Partial<DramaSettings> = {}): DramaSettings {
  return { model3dModel: '', ...overrides } as DramaSettings
}

describe('3D 模型解析顺序', () => {
  it('显式 model → 创作设置 model3dModel → 分类默认 → 平台默认 → undefined', () => {
    const { ctx } = fakeCtx({
      modelDefaults: { threeD: { provider: 'dsh', model: 'category-model' } },
      platformDefaults: { threeD: 'platform-model' },
    })
    expect(resolveModel3d(ctx, settings({ model3dModel: 'creation|creation-model' }), 'dsh|explicit-model')).toEqual({
      provider: 'dsh', model: 'explicit-model', source: 'explicit',
    })
    expect(resolveModel3d(ctx, settings({ model3dModel: 'creation|creation-model' }))).toEqual({
      provider: 'creation', model: 'creation-model', source: 'creation',
    })
    expect(resolveModel3d(ctx, settings())).toEqual({ provider: 'dsh', model: 'category-model', source: 'global' })

    const platformOnly = fakeCtx({ platformDefaults: { threeD: 'platform-model' } })
    expect(resolveModel3d(platformOnly.ctx, settings())).toEqual({ provider: '', model: 'platform-model', source: 'platform' })

    const none = fakeCtx()
    expect(resolveModel3d(none.ctx, settings())).toBeUndefined()
  })

  it('只给模型 id 时 provider 为空；支持 provider|model 与 provider:model', () => {
    const { ctx } = fakeCtx()
    expect(resolveModel3d(ctx, settings(), 'hy3d-2.1')).toEqual({ provider: '', model: 'hy3d-2.1', source: 'explicit' })
    expect(resolveModel3d(ctx, settings(), 'dsh:hy3d-2.1')).toEqual({ provider: 'dsh', model: 'hy3d-2.1', source: 'explicit' })
  })

  it('missingModel3dError 指向设置入口', () => {
    expect(missingModel3dError()).toContain('设置 → 模型')
    expect(missingModel3dError()).toContain('3D 模型')
  })

  it('创作设置里的 model3dModel 为空白字符串时不会挡住后面的分类默认', () => {
    const { ctx } = fakeCtx({
      modelDefaults: { threeD: { provider: 'dsh', model: 'category-model' } },
      platformDefaults: { threeD: 'platform-model' },
    })
    expect(resolveModel3d(ctx, settings({ model3dModel: '   ' }))).toEqual({
      provider: 'dsh', model: 'category-model', source: 'global',
    })
    expect(resolveModel3d(ctx, settings({ model3dModel: '\t\n ' }), '   ')).toEqual({
      provider: 'dsh', model: 'category-model', source: 'global',
    })
    const platformOnly = fakeCtx({ platformDefaults: { threeD: 'platform-model' } })
    expect(resolveModel3d(platformOnly.ctx, settings({ model3dModel: '   ' }))).toEqual({
      provider: '', model: 'platform-model', source: 'platform',
    })
  })
})

describe('3D 模型目录（DSH 模型网关）', () => {
  it('列出全部模型选项，并标记分类默认', async () => {
    const { ctx } = fakeCtx({
      models: { dsh: [{ id: 'hy3d-2.1', name: 'Hunyuan3D 2.1' }, { id: 'tripo-v2' }], local: [{ id: 'trellis' }] },
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    const catalog = await readModel3dCatalog(ctx, settings())
    expect(catalog.defaultModel).toEqual({ provider: 'dsh', model: 'hy3d-2.1' })
    expect(catalog.options.map(option => option.id)).toEqual(['dsh|hy3d-2.1', 'dsh|tripo-v2', 'local|trellis'])
    expect(catalog.options.find(option => option.id === 'dsh|hy3d-2.1')).toMatchObject({ label: 'dsh / Hunyuan3D 2.1', provider: 'dsh', isDefault: true })
    expect(catalog.options.find(option => option.id === 'dsh|tripo-v2')?.isDefault).toBe(false)
  })

  it('默认模型不在模型目录里时也放进选项，方便下拉显示', async () => {
    const { ctx } = fakeCtx({
      models: { dsh: [] },
      modelDefaults: { threeD: { provider: 'custom', model: 'my-3d' } },
    })
    const catalog = await readModel3dCatalog(ctx, settings())
    expect(catalog.options[0]).toMatchObject({ id: 'custom|my-3d', isDefault: true })
    expect(catalog.defaultModel).toEqual({ provider: 'custom', model: 'my-3d' })
  })

  it('目录为空且没有默认时 defaultModel 缺省', async () => {
    const { ctx } = fakeCtx({ models: {} })
    const catalog = await readModel3dCatalog(ctx, settings())
    expect(catalog).toEqual({ options: [] })
  })

  it('某个 provider 的 listModels 抛错时仍返回其它 provider 的模型（容错，不抛）', async () => {
    const { ctx } = fakeCtx({
      models: { broken: [{ id: 'should-not-appear' }], dsh: [{ id: 'hy3d-2.1', name: 'Hunyuan3D 2.1' }], local: [{ id: 'trellis' }] },
      failingProviders: ['broken'],
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    const catalog = await readModel3dCatalog(ctx, settings())
    expect(catalog.options.map(option => option.id)).toEqual(['dsh|hy3d-2.1', 'local|trellis'])
    expect(catalog.defaultModel).toEqual({ provider: 'dsh', model: 'hy3d-2.1' })
    expect(catalog.options.some(option => option.provider === 'broken')).toBe(false)
  })
})

describe('3D 模型输出解析', () => {
  it('解析 data URL', () => {
    const glb = sampleGlb()
    const parsed = parseModel3dReply(`data:model/gltf-binary;base64,${Buffer.from(glb).toString('base64')}`)
    expect(parsed?.format).toBe('glb')
    expect(Array.from(parsed?.bytes ?? [])).toEqual(Array.from(glb))
  })

  it('解析 ```json 代码块里的 glbBase64', () => {
    const glb = sampleGlb()
    const reply = '```json\n' + JSON.stringify({ glbBase64: Buffer.from(glb).toString('base64'), format: 'glb' }) + '\n```'
    const parsed = parseModel3dReply(reply)
    expect(parsed?.format).toBe('glb')
    expect(Array.from(parsed?.bytes ?? [])).toEqual(Array.from(glb))
  })

  it('解析带 URL 的 JSON 与纯文本 URL', () => {
    expect(parseModel3dReply('{"url":"https://example.test/model.glb","format":"glb"}')).toEqual({
      url: 'https://example.test/model.glb', format: 'glb',
    })
    expect(parseModel3dReply('结果下载地址：https://example.test/a.gltf')).toEqual({
      url: 'https://example.test/a.gltf', format: 'glb',
    })
  })

  it('无模型内容返回 null', () => {
    expect(parseModel3dReply('')).toBeNull()
    expect(parseModel3dReply('抱歉，我无法生成 3D 模型')).toBeNull()
  })

  it('解析 JSON 的 base64 与 data 字段，以及带 ```json 代码块前缀/后缀的输出', () => {
    const glb = sampleGlb('fields')
    const encoded = Buffer.from(glb).toString('base64')
    const fromBase64 = parseModel3dReply(JSON.stringify({ base64: encoded, format: 'glb' }))
    expect(fromBase64?.format).toBe('glb')
    expect(Array.from(fromBase64?.bytes ?? [])).toEqual(Array.from(glb))

    const fromData = parseModel3dReply(JSON.stringify({ data: encoded, format: 'glb' }))
    expect(fromData?.format).toBe('glb')
    expect(Array.from(fromData?.bytes ?? [])).toEqual(Array.from(glb))

    const fenced = '```json\n' + JSON.stringify({ glbBase64: encoded, format: 'glb' }) + '\n```'
    const parsedFenced = parseModel3dReply(fenced)
    expect(parsedFenced?.format).toBe('glb')
    expect(Array.from(parsedFenced?.bytes ?? [])).toEqual(Array.from(glb))

    // ```json 前缀带额外空白时同样可解析。
    const spacedFence = '  ```json\n' + JSON.stringify({ base64: encoded }) + '\n```  '
    const parsedSpaced = parseModel3dReply(spacedFence)
    expect(parsedSpaced?.format).toBe('glb')
    expect(Array.from(parsedSpaced?.bytes ?? [])).toEqual(Array.from(glb))
  })

  it('```json 代码块前后带说明文字时也能解析出模型', () => {
    const glb = sampleGlb('prose')
    const encoded = Buffer.from(glb).toString('base64')
    const reply = '好的，模型如下：\n```json\n' + JSON.stringify({ glbBase64: encoded, format: 'glb' }) + '\n```\n请查收。'
    const parsed = parseModel3dReply(reply)
    expect(parsed?.format).toBe('glb')
    expect(Array.from(parsed?.bytes ?? [])).toEqual(Array.from(glb))
  })
})

describe('generateModel3d 通过 DSH 模型网关生成并落盘', () => {
  it('未配置 3D 模型时返回 ok=false 与可操作错误，不调用网关', async () => {
    const { ctx, prepareCall } = fakeCtx({ reply: 'never' })
    const result = await generateModel3d(ctx, settings(), { projectId: PROJECT_ID, imageBase64: PNG_DATA_URL }, workspace)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('设置 → 模型')
    expect(prepareCall).not.toHaveBeenCalled()
  })

  it('调用分类默认模型：带图片消息，生成 GLB 写入 stage/models 并返回 artifact', async () => {
    const glb = sampleGlb('garment')
    const reply = `data:model/gltf-binary;base64,${Buffer.from(glb).toString('base64')}`
    const { ctx, prepareCall, requests, savedImages } = fakeCtx({
      reply,
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    const result = await generateModel3d(ctx, settings(), {
      projectId: PROJECT_ID,
      imageBase64: PNG_DATA_URL,
      prompt: '一件连衣裙',
    }, workspace)
    expect(result.ok).toBe(true)
    expect(result.model).toEqual({ provider: 'dsh', model: 'hy3d-2.1' })
    expect(result.artifact?.format).toBe('glb')
    expect(result.artifact?.file).toMatch(new RegExp('^stage/models/img3d-[a-z0-9]+\\.glb$'))
    expect(result.artifact?.url).toBe(`/drama-media/${PROJECT_ID}/${result.artifact?.file}`)
    expect(result.artifact?.bytes).toBe(glb.length)
    const artifactFile = result.artifact?.file ?? ''
    const saved = await readFile(join(projectDir(workspace, PROJECT_ID), artifactFile))
    expect(saved.subarray(0, 4).toString('ascii')).toBe('glTF')

    expect(prepareCall).toHaveBeenCalledWith(expect.objectContaining({ provider: 'dsh', model: 'hy3d-2.1' }), expect.anything())
    expect(savedImages).toHaveLength(1)
    expect(savedImages[0]?.mediaType).toBe('image/png')
    const request = requests[0] as { messages: Array<{ role: string; content: Array<{ type: string }> }> }
    expect(request.messages.map(message => message.role)).toEqual(['system', 'user'])
    expect(request.messages[1]?.content.map(block => block.type)).toEqual(['text', 'image'])
  })

  it('显式 model 覆盖分类默认', async () => {
    const glb = sampleGlb()
    const { ctx, prepareCall } = fakeCtx({
      reply: `data:model/gltf-binary;base64,${Buffer.from(glb).toString('base64')}`,
      models: { dsh: [{ id: 'hy3d-2.1' }, { id: 'tripo-v2' }] },
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    const result = await generateModel3d(ctx, settings(), {
      projectId: PROJECT_ID,
      imageBase64: PNG_DATA_URL,
      model: 'dsh|tripo-v2',
    }, workspace)
    expect(result.ok).toBe(true)
    expect(result.model).toEqual({ provider: 'dsh', model: 'tripo-v2' })
    expect(prepareCall).toHaveBeenCalledWith(expect.objectContaining({ provider: 'dsh', model: 'tripo-v2' }), expect.anything())
  })

  it('模型返回无法识别的文本时返回 ok=false 并带原始文本', async () => {
    const { ctx } = fakeCtx({
      reply: '抱歉，这个模型不支持 3D 输出',
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    const result = await generateModel3d(ctx, settings(), { projectId: PROJECT_ID, imageBase64: PNG_DATA_URL }, workspace)
    expect(result.ok).toBe(false)
    expect(result.text).toBe('抱歉，这个模型不支持 3D 输出')
    expect(result.error).toContain('没有可识别的 3D 模型')
  })

  it('网关调用失败时返回可操作错误', async () => {
    const { ctx } = fakeCtx({
      streamError: new Error('配额不足'),
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    const result = await generateModel3d(ctx, settings(), { projectId: PROJECT_ID, imageBase64: PNG_DATA_URL }, workspace)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('调用 3D 模型失败')
    expect(result.error).toContain('配额不足')
  })

  it('图片类型不支持、内容为空或附件服务缺失时给出可操作错误', async () => {
    const { ctx } = fakeCtx({
      reply: 'data:model/gltf-binary;base64,AAAA',
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    await expect(generateModel3d(ctx, settings(), { projectId: PROJECT_ID, imageBase64: 'data:image/gif;base64,AAAA' }, workspace))
      .rejects.toThrow(/不支持的图片类型/)
    await expect(generateModel3d(ctx, settings(), { projectId: PROJECT_ID, imageBase64: '' }, workspace))
      .rejects.toThrow(/请先上传一张图片/)
    await expect(generateModel3d(ctx, settings(), { projectId: PROJECT_ID, imageBase64: 'not base64!!!', mime: 'image/png' }, workspace))
      .rejects.toThrow(/不是合法 base64/)

    const noAttachments = fakeCtx({
      reply: 'data:model/gltf-binary;base64,AAAA',
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
      attachments: false,
    })
    const result = await generateModel3d(noAttachments.ctx, settings(), { projectId: PROJECT_ID, imageBase64: PNG_DATA_URL }, workspace)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('附件服务未就绪')
  })

  it('接受裸 base64 + mime，data URL 支持 PNG/JPEG/WebP；缺 mime 或超 10MB 与空 projectId 给出可操作错误', async () => {
    const glb = sampleGlb('mime')
    const reply = `data:model/gltf-binary;base64,${Buffer.from(glb).toString('base64')}`
    const bareBase64 = Buffer.from('bare-png-bytes').toString('base64')

    const bare = fakeCtx({ reply, modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } } })
    const bareResult = await generateModel3d(bare.ctx, settings(), {
      projectId: PROJECT_ID,
      imageBase64: bareBase64,
      mime: 'image/png',
    }, workspace)
    expect(bareResult.ok).toBe(true)
    expect(bare.savedImages).toHaveLength(1)
    expect(bare.savedImages[0]?.mediaType).toBe('image/png')

    for (const mime of ['image/jpeg', 'image/webp'] as const) {
      const dataUrlCtx = fakeCtx({ reply, modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } } })
      const dataUrlResult = await generateModel3d(dataUrlCtx.ctx, settings(), {
        projectId: PROJECT_ID,
        imageBase64: `data:${mime};base64,${bareBase64}`,
      }, workspace)
      expect(dataUrlResult.ok).toBe(true)
      expect(dataUrlCtx.savedImages).toHaveLength(1)
      expect(dataUrlCtx.savedImages[0]?.mediaType).toBe(mime)
    }

    const noMime = fakeCtx({ reply, modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } } })
    await expect(generateModel3d(noMime.ctx, settings(), { projectId: PROJECT_ID, imageBase64: bareBase64 }, workspace))
      .rejects.toThrow('不支持的图片类型：未知。请上传 PNG、JPEG 或 WebP 图片')

    const oversized = Buffer.alloc(MODEL_3D_MAX_IMAGE_BYTES + 3, 1).toString('base64')
    const tooBig = fakeCtx({ reply, modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } } })
    await expect(generateModel3d(tooBig.ctx, settings(), {
      projectId: PROJECT_ID,
      imageBase64: oversized,
      mime: 'image/png',
    }, workspace)).rejects.toThrow('图片超过 10MB 上限，请压缩后再上传')

    await expect(generateModel3d(bare.ctx, settings(), { projectId: '', imageBase64: PNG_DATA_URL }, workspace))
      .rejects.toThrow('请提供项目 id')
    await expect(generateModel3d(bare.ctx, settings(), { projectId: '   ', imageBase64: PNG_DATA_URL }, workspace))
      .rejects.toThrow('请提供项目 id')
  })

  it('模型返回 URL 时下载 GLB 写入文件；HTTP 非 2xx 时返回 ok=false 与下载失败错误', async () => {
    const glb = sampleGlb('remote')
    const fetchMock = vi.fn(async () => new Response(Buffer.from(glb), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { ctx } = fakeCtx({
      reply: JSON.stringify({ url: 'https://example.test/models/garment.glb', format: 'glb' }),
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    const result = await generateModel3d(ctx, settings(), { projectId: PROJECT_ID, imageBase64: PNG_DATA_URL }, workspace)
    expect(result.ok).toBe(true)
    expect(result.artifact?.format).toBe('glb')
    expect(result.artifact?.bytes).toBe(glb.length)
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/models/garment.glb', expect.anything())
    const artifactFile = result.artifact?.file ?? ''
    const saved = await readFile(join(projectDir(workspace, PROJECT_ID), artifactFile))
    expect(Array.from(saved)).toEqual(Array.from(glb))
    expect(saved.subarray(0, 4).toString('ascii')).toBe('glTF')

    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })))
    const { ctx: failingCtx } = fakeCtx({
      reply: JSON.stringify({ url: 'https://example.test/models/missing.glb', format: 'glb' }),
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    const failed = await generateModel3d(failingCtx, settings(), { projectId: PROJECT_ID, imageBase64: PNG_DATA_URL }, workspace)
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('下载 3D 模型失败')
    expect(failed.error).toContain('404')
  })

  it('模型返回 base64 字段（JSON 与 ```json 代码块）时也能生成并落盘', async () => {
    const glb = sampleGlb('json-b64')
    const encoded = Buffer.from(glb).toString('base64')
    for (const reply of [
      JSON.stringify({ base64: encoded, format: 'glb' }),
      '```json\n' + JSON.stringify({ glbBase64: encoded, format: 'glb' }) + '\n```',
    ]) {
      const { ctx } = fakeCtx({ reply, modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } } })
      const result = await generateModel3d(ctx, settings(), { projectId: PROJECT_ID, imageBase64: PNG_DATA_URL }, workspace)
      expect(result.ok).toBe(true)
      expect(result.artifact?.format).toBe('glb')
      const artifactFile = result.artifact?.file ?? ''
      const saved = await readFile(join(projectDir(workspace, PROJECT_ID), artifactFile))
      expect(Array.from(saved)).toEqual(Array.from(glb))
    }
  })

  it('网关流以非 stop 结束（finish.reason.kind === error）时返回 ok=false 与未正常完成错误', async () => {
    const { ctx } = fakeCtx({
      reply: 'data:model/gltf-binary;base64,AAAA',
      finishReason: { kind: 'error', message: '上游超时' },
      modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } },
    })
    const result = await generateModel3d(ctx, settings(), { projectId: PROJECT_ID, imageBase64: PNG_DATA_URL }, workspace)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('3D 模型调用未正常完成')
    expect(result.error).toContain('上游超时')
  })
})
