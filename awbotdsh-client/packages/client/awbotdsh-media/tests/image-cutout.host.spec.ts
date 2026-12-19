/**
 * 抠图执行器：
 * ① 每张上传图片各调用一次图像模型，提示词带上模式语义；
 * ② 缺图、自定义模式缺指令都有可操作结论。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageCutoutExecutor } from '../src/toolbox/impl/image-cutout.ts'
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
      return [file(`cutout-${index}.png`)]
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
    ffmpeg: vi.fn(),
    probe: vi.fn(),
    probeStrict: vi.fn(async () => ({ durationSec: 0, width: 800, height: 600 })),
  }
  return stub as ToolRun
}

describe('image cutout', () => {
  it('runs one model call per image with the mode semantics in the prompt', async () => {
    const calls: ImageCall[] = []
    const result = await imageCutoutExecutor.run(
      {
        images: [
          { relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' },
          { relative: 'toolbox/uploads/b.png', name: 'b.png', url: '' },
        ],
        mode: 'person',
      },
      runStub(calls),
    ) as { mode: string; images: ToolFile[]; count: number }
    expect(calls).toHaveLength(2)
    expect(calls[0]!.prompt).toContain('人物')
    expect(calls[1]!.prompt).toContain('透明背景')
    expect(calls[0]!.images.map(image => image.name)).toEqual(['a.png'])
    expect(calls[1]!.images.map(image => image.name)).toEqual(['b.png'])
    expect(result.mode).toBe('person')
    expect(result.count).toBe(2)
  })

  it('uses the custom instruction as the prompt', async () => {
    const calls: ImageCall[] = []
    await imageCutoutExecutor.run(
      { images: [{ relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }], mode: 'custom', prompt: '只保留左上角的 logo' },
      runStub(calls),
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]!.prompt).toContain('只保留左上角的 logo')
  })

  it('requires at least one image', async () => {
    await expect(imageCutoutExecutor.run({}, runStub([]))).rejects.toThrow('请至少上传一张图片')
  })

  it('requires an instruction in the custom mode', async () => {
    await expect(imageCutoutExecutor.run(
      { images: [{ relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }], mode: 'custom' },
      runStub([]),
    )).rejects.toThrow('请填写抠图指令')
  })
})
