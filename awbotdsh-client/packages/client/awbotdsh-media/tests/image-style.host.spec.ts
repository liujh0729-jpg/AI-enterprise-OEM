/**
 * 图片风格化执行器：
 * ① 风格名与强度写进提示词；
 * ② 主图与风格参考图一起提交，最多 4 张；
 * ③ 无图、自定义风格缺补充指令时有可操作的中文结论。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageStyleExecutor } from '../src/toolbox/impl/image-style.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface ImageCall {
  readonly prompt: string
  readonly model?: string
  readonly images: Array<{ name: string; bytes: Buffer }>
}

function runStub(calls: ImageCall[]): ToolRun {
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
      return [file('styled.png')]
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
    ffmpeg: vi.fn(),
    probe: vi.fn(),
    probeStrict: vi.fn(async () => ({ durationSec: 0, width: 800, height: 600 })),
  }
  return stub as ToolRun
}

const upload = (name: string): { relative: string; name: string; url: string } => ({
  relative: `toolbox/uploads/${name}`,
  name,
  url: '',
})

describe('image style', () => {
  it('puts the style name and strength into the prompt', async () => {
    const calls: ImageCall[] = []
    const result = await imageStyleExecutor.run(
      { images: [upload('a.png')], style: 'oil', strength: 'strong', prompt: '暖色调' },
      runStub(calls),
    ) as { style: string; strength: string; count: number }
    expect(calls).toHaveLength(1)
    expect(calls[0]!.prompt).toContain('油画')
    expect(calls[0]!.prompt).toContain('强烈风格化')
    expect(calls[0]!.prompt).toContain('暖色调')
    expect(result.style).toBe('oil')
    expect(result.strength).toBe('strong')
    expect(result.count).toBe(1)
  })

  it('defaults to anime and medium when nothing is chosen', async () => {
    const calls: ImageCall[] = []
    await imageStyleExecutor.run({ images: [upload('a.png')] }, runStub(calls))
    expect(calls[0]!.prompt).toContain('动漫')
    expect(calls[0]!.prompt).toContain('中度风格化')
  })

  it('sends at most four images with the first one as the subject', async () => {
    const calls: ImageCall[] = []
    await imageStyleExecutor.run(
      { images: ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'].map(upload), style: 'anime' },
      runStub(calls),
    )
    expect(calls[0]!.images).toHaveLength(4)
    expect(calls[0]!.images[0]!.name).toBe('a.png')
    expect(calls[0]!.prompt).toContain('风格参考')
  })

  it('requires a prompt for the custom style', async () => {
    await expect(
      imageStyleExecutor.run({ images: [upload('a.png')], style: 'custom' }, runStub([])),
    ).rejects.toThrow('自定义')
  })

  it('requires at least one image', async () => {
    await expect(imageStyleExecutor.run({ style: 'anime' }, runStub([]))).rejects.toThrow('请至少上传一张图片')
  })
})
