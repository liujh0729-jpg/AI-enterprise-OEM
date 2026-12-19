/**
 * 图片换脸执行器：
 * ① 每张目标图各调用一次图像模型，图片顺序是 [目标图, 参考脸]；
 * ② 缺少目标图或参考脸时报中文可操作错误；
 * ③ 返回的产物汇总为 images 与 count。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageFaceSwapExecutor } from '../src/toolbox/impl/image-face-swap.ts'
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
      return [file(`swap-${index}.png`)]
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

const upload = (name: string): { relative: string; name: string; url: string } => ({
  relative: `toolbox/uploads/${name}`,
  name,
  url: '',
})

describe('image face swap', () => {
  it('runs one model call per target image with the face reference second', async () => {
    const calls: ImageCall[] = []
    const result = await imageFaceSwapExecutor.run(
      { images: [upload('a.png'), upload('b.png')], face: upload('face.png'), model: 'host|seedream-4.0' },
      runStub(calls),
    ) as { images: ToolFile[]; count: number }
    expect(calls).toHaveLength(2)
    // 每张目标图各一次，且顺序是 [目标图, 参考脸]。
    expect(calls[0]!.images.map(image => image.name)).toEqual(['a.png', 'face.png'])
    expect(calls[1]!.images.map(image => image.name)).toEqual(['b.png', 'face.png'])
    expect(calls[0]!.images[1]!.bytes.toString()).toBe('toolbox/uploads/face.png')
    expect(calls[0]!.model).toBe('host|seedream-4.0')
    expect(calls[0]!.prompt).toContain('保留目标图片的姿势')
    expect(result.count).toBe(2)
    expect(result.images.map(image => image.relative)).toEqual(['toolbox/assets/swap-1.png', 'toolbox/assets/swap-2.png'])
  })

  it('appends the extra instructions to the prompt', async () => {
    const calls: ImageCall[] = []
    await imageFaceSwapExecutor.run(
      { images: [upload('a.png')], face: upload('face.png'), prompt: '保留原图妆容' },
      runStub(calls),
    )
    expect(calls[0]!.prompt).toContain('保留原图妆容')
  })

  it('requires target images and a face reference', async () => {
    await expect(imageFaceSwapExecutor.run({ face: upload('face.png') }, runStub([]))).rejects.toThrow('请上传目标图片')
    await expect(imageFaceSwapExecutor.run({ images: [upload('a.png')] }, runStub([]))).rejects.toThrow('请上传人脸参考图')
  })
})
