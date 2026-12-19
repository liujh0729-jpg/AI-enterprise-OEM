/**
 * 图片换背景执行器：
 * ① 每张目标图单独调用一次图像模型；
 * ② 有背景参考图时作为第二张图传入，只有描述时只传目标图；
 * ③ 缺目标图、或背景图与描述都没有时报中文错误。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageBgReplaceExecutor } from '../src/toolbox/impl/image-bg-replace.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface ImageCall {
  readonly prompt: string
  readonly model?: string
  readonly images: Array<{ name: string; bytes: Buffer }>
}

function runStub(calls: ImageCall[]): ToolRun {
  let index = 0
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
    pickModel: (_kind: string, explicit?: string) => explicit ?? 'host|seedream-4.0',
    resolvedModels: [],
    text: vi.fn(),
    vision: vi.fn(),
    image: vi.fn(async (input: ImageCall) => {
      calls.push(input)
      index += 1
      return [file(`bg-${index}.png`)]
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
    read: vi.fn(async (relative: string) => Buffer.from(relative)),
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

const upload = (name: string): { relative: string; name: string; url: string } =>
  ({ relative: `toolbox/uploads/${name}`, name, url: '' })

describe('image background replace', () => {
  it('passes the background reference as a second image', async () => {
    const calls: ImageCall[] = []
    const result = await imageBgReplaceExecutor.run(
      { images: [upload('a.png')], background: upload('bg.png'), prompt: '海边黄昏' },
      runStub(calls),
    ) as { prompt: string; images: ToolFile[]; count: number }
    expect(calls).toHaveLength(1)
    expect(calls[0]!.images.map(image => image.name)).toEqual(['a.png', 'bg.png'])
    expect(calls[0]!.prompt).toContain('第二张参考图中的背景')
    expect(result.count).toBe(1)
  })

  it('sends only the target image when the background comes from the description', async () => {
    const calls: ImageCall[] = []
    await imageBgReplaceExecutor.run({ images: [upload('a.png')], prompt: '城市夜景' }, runStub(calls))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.images.map(image => image.name)).toEqual(['a.png'])
    expect(calls[0]!.prompt).toContain('城市夜景')
  })

  it('honours the blend mode in the prompt', async () => {
    const calls: ImageCall[] = []
    await imageBgReplaceExecutor.run({ images: [upload('a.png')], prompt: '森林', blend: 'keep' }, runStub(calls))
    expect(calls[0]!.prompt).toContain('保留人物原有的光线')
    const matched: ImageCall[] = []
    await imageBgReplaceExecutor.run({ images: [upload('a.png')], prompt: '森林' }, runStub(matched))
    expect(matched[0]!.prompt).toContain('贴合新背景')
  })

  it('rejects a submission without a background reference or description', async () => {
    await expect(imageBgReplaceExecutor.run({ images: [upload('a.png')] }, runStub([])))
      .rejects.toThrow('请上传背景参考图或填写背景描述')
  })

  it('rejects a submission without a target image', async () => {
    await expect(imageBgReplaceExecutor.run({ prompt: '海边黄昏' }, runStub([])))
      .rejects.toThrow('请至少上传一张目标图片')
  })

  it('runs one model call per target image', async () => {
    const calls: ImageCall[] = []
    const result = await imageBgReplaceExecutor.run(
      { images: [upload('a.png'), upload('b.png'), upload('c.png')], prompt: '海边黄昏' },
      runStub(calls),
    ) as { count: number }
    expect(calls).toHaveLength(3)
    expect(calls.map(call => call.images[0]!.name)).toEqual(['a.png', 'b.png', 'c.png'])
    expect(result.count).toBe(3)
  })
})
