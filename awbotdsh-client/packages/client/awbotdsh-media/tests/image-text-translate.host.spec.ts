/**
 * 图片文字翻译执行器：
 * ① 视觉模型逐条识别图内文字与位置；
 * ② 文本模型把原文按序号翻译成目标语言；
 * ③ 图像模型带着译文清单重绘，提示词里必须有译文。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageTextTranslateExecutor } from '../src/toolbox/impl/image-text-translate.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface ImageCall {
  readonly prompt: string
  readonly model?: string
  readonly images?: Array<{ name: string; bytes: Buffer }>
}

interface VisionCall {
  readonly prompt: string
  readonly system?: string
  readonly model?: string
}

interface TextCall {
  readonly system?: string
  readonly user: string
}

const OCR_JSON = JSON.stringify([
  { original: 'Hello', box: { x: 0.1, y: 0.2, width: 0.3, height: 0.06 }, fontSize: 0.05, color: '#FFFFFF' },
  { original: 'World', box: { x: 0.1, y: 0.3, width: 0.25, height: 0.06 }, fontSize: 0.05, color: '#FFFFFF' },
])

const TRANSLATED_JSON = JSON.stringify(['你好', '世界'])

function runStub(
  calls: { images: ImageCall[]; visions: VisionCall[]; texts: TextCall[] },
): ToolRun {
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  // 只实现被测路径用到的成员；其余按 unknown 转换，不伪造完整运行环境。
  const stub: Partial<ToolRun> = {
    ctx: {} as ToolRun['ctx'],
    workspaceDir: '/workspace',
    projectId: '__tools__',
    settings: {} as ToolRun['settings'],
    signal: new AbortController().signal,
    progress: vi.fn(),
    log: vi.fn(),
    pickModel: (_kind: string, explicit?: string) => explicit ?? 'host|vision-default',
    resolvedModels: [],
    text: vi.fn(async (input: TextCall) => {
      calls.texts.push(input)
      return TRANSLATED_JSON
    }),
    vision: vi.fn(async (input: VisionCall) => {
      calls.visions.push(input)
      return OCR_JSON
    }),
    image: vi.fn(async (input: ImageCall) => {
      calls.images.push(input)
      return [file('translated-1.png')]
    }),
    video: vi.fn(),
    speech: vi.fn(),
    music: vi.fn(),
    transcribe: vi.fn(),
    save: vi.fn(),
    saveNamed: vi.fn(),
    writeText: vi.fn(),
    asset: vi.fn(async (name: string) => file(name)),
    publicUrl: vi.fn(),
    download: vi.fn(),
    read: vi.fn(async () => Buffer.from('source')),
    absolute: vi.fn((relative: string) => `/workspace/${relative}`),
    frames: vi.fn(),
    fetchMedia: vi.fn(),
    render: vi.fn(),
    ffmpeg: vi.fn(async () => undefined),
    probe: vi.fn(),
    probeStrict: vi.fn(async () => ({ durationSec: 0, width: 800, height: 600 })),
  }
  return stub as ToolRun
}

function emptyCalls(): { images: ImageCall[]; visions: VisionCall[]; texts: TextCall[] } {
  return { images: [], visions: [], texts: [] }
}

describe('image text translate', () => {
  it('recognizes, translates and redraws with the translations in the image prompt', async () => {
    const calls = emptyCalls()
    const result = await imageTextTranslateExecutor.run(
      { images: [{ relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }], target: 'en' },
      runStub(calls),
    ) as { target: string; items: Array<{ original: string; translated: string }>; images: ToolFile[]; count: number }
    expect(calls.visions).toHaveLength(1)
    expect(calls.texts).toHaveLength(1)
    expect(calls.images).toHaveLength(1)
    expect(calls.images[0]?.prompt).toContain('你好')
    expect(calls.images[0]?.prompt).toContain('世界')
    expect(calls.images[0]?.images).toHaveLength(1)
    expect(result.target).toBe('en')
    expect(result.items.map(item => item.translated)).toEqual(['你好', '世界'])
    expect(result.count).toBe(1)
  })

  it('asks for the chosen target language in the translation prompt', async () => {
    const calls = emptyCalls()
    await imageTextTranslateExecutor.run(
      { images: [{ relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }], target: 'ja' },
      runStub(calls),
    )
    expect(calls.texts[0]?.user).toContain('日本語')
    expect(calls.texts[0]?.user).toContain('Hello')
  })

  it('requires at least one image', async () => {
    await expect(imageTextTranslateExecutor.run({}, runStub(emptyCalls()))).rejects.toThrow('请至少上传一张图片')
  })
})
