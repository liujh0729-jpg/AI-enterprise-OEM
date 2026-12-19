/**
 * 图片扩图执行器：
 * ① 按目标比例算出覆盖原图的偶数画布，用 ffmpeg 把原图居中 pad 成中间素材；
 * ② 中间素材交给图像模型延展四周背景；
 * ③ original 画幅不调用模型，直接返回原图并提示选择画幅。
 */
import { describe, expect, it, vi } from 'vitest'
import { expandedSize, imageExpandExecutor } from '../src/toolbox/impl/image-expand.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface ImageCall {
  readonly prompt: string
  readonly model?: string
  readonly size?: string
  readonly images: Array<{ name: string; bytes: Buffer }>
}

function runStub(calls: ImageCall[], options: { width?: number; height?: number; ffmpeg?: ToolRun['ffmpeg'] } = {}): ToolRun {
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
      return [file('expanded.png')]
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
    ffmpeg: options.ffmpeg ?? vi.fn(async () => undefined),
    probe: vi.fn(),
    probeStrict: vi.fn(async () => ({ durationSec: 0, width: options.width ?? 800, height: options.height ?? 600 })),
  }
  return stub as ToolRun
}

const source = { relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }

describe('image expand', () => {
  it('computes an even canvas that covers the source at the target aspect', () => {
    expect(expandedSize(800, 600, '16:9')).toEqual({ width: 1068, height: 600 })
    expect(expandedSize(800, 600, '1:1')).toEqual({ width: 800, height: 800 })
    expect(expandedSize(800, 600, '9:16')).toEqual({ width: 800, height: 1424 })
    expect(expandedSize(800, 600, '4:3')).toEqual({ width: 800, height: 600 })
    expect(expandedSize(800, 600, 'original')).toEqual({ width: 800, height: 600 })
    expect(expandedSize(800, 600, 'unknown')).toEqual({ width: 800, height: 600 })
    for (const aspect of ['16:9', '1:1', '9:16', '3:4', '2:3', '3:2']) {
      const size = expandedSize(801, 601, aspect)
      expect(size.width % 2).toBe(0)
      expect(size.height % 2).toBe(0)
      expect(size.width).toBeGreaterThanOrEqual(801)
      expect(size.height).toBeGreaterThanOrEqual(601)
    }
  })

  it('pads to the target canvas and asks the model for one 16:9 extension', async () => {
    const calls: ImageCall[] = []
    const ffmpeg = vi.fn(async () => undefined)
    const run = runStub(calls, { ffmpeg })
    const result = await imageExpandExecutor.run({ images: [source], aspect: '16:9', prompt: '延展为天空' }, run) as {
      aspect: string
      target: { width: number; height: number }
      images: ToolFile[]
      count: number
    }
    expect(ffmpeg).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.size).toBe('1068x600')
    expect(calls[0]!.prompt).toContain('1068x600')
    expect(calls[0]!.prompt).toContain('延展为天空')
    expect(calls[0]!.images).toHaveLength(1)
    expect(result.aspect).toBe('16:9')
    expect(result.target).toEqual({ width: 1068, height: 600 })
    expect(result.count).toBe(1)
  })

  it('returns the source with a warning on the original aspect', async () => {
    const calls: ImageCall[] = []
    const result = await imageExpandExecutor.run({ images: [source], aspect: 'original' }, runStub(calls)) as {
      images: ToolFile[]
      count: number
      warning?: string
    }
    expect(calls).toHaveLength(0)
    expect(result.count).toBe(1)
    expect(result.images[0]!.relative).toBe(source.relative)
    expect(result.warning).toBeTruthy()
  })

  it('requires an image', async () => {
    await expect(imageExpandExecutor.run({}, runStub([]))).rejects.toThrow('请上传一张要扩图的图片')
  })
})
