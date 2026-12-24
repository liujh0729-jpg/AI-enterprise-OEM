/**
 * 长图切分执行器：
 * ① sliceRanges 从 y=0 按片高前进、相邻片重叠、末片不越界；
 * ② 每段调用一次 ffmpeg crop 输出到 `slice-<n>.<format>`；
 * ③ 无图直接报中文错误；图片比一片还矮时只输出整图一段。
 */
import { describe, expect, it, vi, type Mock } from 'vitest'
import { imageSliceExecutor, sliceRanges } from '../src/toolbox/impl/image-slice.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface SliceStub {
  readonly run: ToolRun
  readonly ffmpeg: Mock<(args: string[], label?: string) => Promise<void>>
}

function runStub(options: { width?: number; height?: number } = {}): SliceStub {
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  const ffmpeg = vi.fn(async (_args: string[], _label?: string): Promise<void> => undefined)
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
    image: vi.fn(),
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
    ffmpeg,
    probe: vi.fn(),
    probeStrict: vi.fn(async () => ({ durationSec: 0, width: options.width ?? 800, height: options.height ?? 1000 })),
  }
  return { run: stub as ToolRun, ffmpeg }
}

const upload = { relative: 'toolbox/uploads/long.png', name: 'long.png', url: '' }

describe('sliceRanges', () => {
  it('slices exactly without overlap and stops at the total height', () => {
    expect(sliceRanges(1000, 400, 0)).toEqual([
      { y: 0, height: 400 },
      { y: 400, height: 400 },
      { y: 800, height: 200 },
    ])
  })

  it('steps back by the overlap and keeps the last slice inside the image', () => {
    expect(sliceRanges(1000, 400, 100)).toEqual([
      { y: 0, height: 400 },
      { y: 300, height: 400 },
      { y: 600, height: 400 },
      { y: 900, height: 100 },
    ])
    for (const range of sliceRanges(1234, 500, 120)) {
      expect(range.y + range.height).toBeLessThanOrEqual(1234)
    }
  })

  it('returns the whole image as one range when the image is shorter than a slice', () => {
    expect(sliceRanges(300, 2000, 0)).toEqual([{ y: 0, height: 300 }])
  })

  it('falls back to one range for invalid parameters', () => {
    expect(sliceRanges(1000, 0, 0)).toEqual([{ y: 0, height: 1000 }])
    expect(sliceRanges(1000, 400, 400)).toEqual([{ y: 0, height: 1000 }])
    expect(sliceRanges(1000, 400, -10)).toEqual([{ y: 0, height: 1000 }])
    expect(sliceRanges(0, 400, 0)).toEqual([{ y: 0, height: 0 }])
  })
})

describe('image slice', () => {
  it('crops a 1000-high image into three 400-high slices', async () => {
    const { run, ffmpeg } = runStub({ width: 640, height: 1000 })
    const result = await imageSliceExecutor.run({ images: [upload], sliceHeight: 400 }, run) as {
      source: { width: number; height: number }
      slices: Array<{ index: number; y: number; height: number; file: ToolFile }>
      count: number
    }
    expect(ffmpeg).toHaveBeenCalledTimes(3)
    const calls = ffmpeg.mock.calls
    expect(calls.map(call => call[0][4])).toEqual([
      'crop=640:400:0:0',
      'crop=640:400:0:400',
      'crop=640:200:0:800',
    ])
    expect(result.source).toEqual({ width: 640, height: 1000 })
    expect(result.count).toBe(3)
    expect(result.slices.map(slice => slice.y)).toEqual([0, 400, 800])
    expect(result.slices.map(slice => slice.file.relative)).toEqual([
      'toolbox/assets/slice-1.png',
      'toolbox/assets/slice-2.png',
      'toolbox/assets/slice-3.png',
    ])
  })

  it('honors the overlap and the output format', async () => {
    const { run } = runStub({ width: 320, height: 500 })
    const result = await imageSliceExecutor.run({ images: [upload], sliceHeight: 200, overlap: 50, format: 'jpg' }, run) as {
      slices: Array<{ y: number; height: number; file: ToolFile }>
      count: number
    }
    expect(result.slices.map(slice => slice.y)).toEqual([0, 150, 300, 450])
    expect(result.slices.map(slice => slice.height)).toEqual([200, 200, 200, 50])
    expect(result.slices[0]!.file.relative).toBe('toolbox/assets/slice-1.jpg')
    expect(result.count).toBe(4)
  })

  it('returns the whole image when it is shorter than one slice', async () => {
    const { run, ffmpeg } = runStub({ width: 100, height: 120 })
    const result = await imageSliceExecutor.run({ images: [upload] }, run) as {
      count: number
      slices: Array<{ y: number; height: number }>
    }
    expect(ffmpeg).toHaveBeenCalledTimes(1)
    expect(result.count).toBe(1)
    expect(result.slices[0]!.y).toBe(0)
    expect(result.slices[0]!.height).toBe(120)
  })

  it('requires an image', async () => {
    await expect(imageSliceExecutor.run({}, runStub().run)).rejects.toThrow('请上传一张要切分的长图')
  })
})
