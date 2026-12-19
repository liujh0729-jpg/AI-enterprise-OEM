/**
 * 图片换装执行器：
 * ① 有服装参考图时，目标图与服装图一起作为两张参考图提交；
 * ② 只有服装描述时，只提交目标图一张；
 * ③ 两者都缺、或缺目标图时有可操作的中文结论。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageOutfitExecutor } from '../src/toolbox/impl/image-outfit.ts'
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
      return [file('outfit.png')]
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

const target = { relative: 'toolbox/uploads/person.png', name: 'person.png', url: '' }

describe('image outfit', () => {
  it('sends the garment reference as a second image', async () => {
    const calls: ImageCall[] = []
    const result = await imageOutfitExecutor.run(
      { images: [target], garment: [{ relative: 'toolbox/uploads/dress.png', name: 'dress.png', url: '' }], prompt: '' },
      runStub(calls),
    ) as { images: ToolFile[]; count: number }
    expect(calls).toHaveLength(1)
    expect(calls[0]!.images).toHaveLength(2)
    expect(calls[0]!.images[0]!.name).toBe('person.png')
    expect(calls[0]!.images[1]!.name).toBe('dress.png')
    expect(result.count).toBe(1)
  })

  it('sends only the target image when the garment is described in the prompt', async () => {
    const calls: ImageCall[] = []
    await imageOutfitExecutor.run({ images: [target], prompt: '换成红色连衣裙' }, runStub(calls))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.images).toHaveLength(1)
    expect(calls[0]!.prompt).toContain('红色连衣裙')
  })

  it('requires a garment reference or a description', async () => {
    await expect(imageOutfitExecutor.run({ images: [target] }, runStub([]))).rejects.toThrow('请上传服装参考图或填写服装描述')
    await expect(imageOutfitExecutor.run({ prompt: '红色连衣裙' }, runStub([]))).rejects.toThrow('请至少上传一张目标图片')
  })
})
