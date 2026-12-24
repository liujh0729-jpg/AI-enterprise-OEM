/**
 * 多图拼贴执行器：
 * ① collageGrid 的自动网格、显式布局与非法回退；
 * ② 两张图时只调用一次 ffmpeg，并产出 collage.png；
 * ③ 没有图片时给出可操作的中文错误。
 */
import { describe, expect, it, vi } from 'vitest'
import { collageGrid, imageCollageExecutor } from '../src/toolbox/impl/image-collage.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface StubOptions {
  readonly sizes?: Array<{ width: number; height: number }>
  readonly ffmpeg?: () => Promise<void>
}

function runStub(options: StubOptions = {}): { run: ToolRun; ffmpeg: ReturnType<typeof vi.fn>; asset: ReturnType<typeof vi.fn> } {
  const sizes = options.sizes ?? [{ width: 800, height: 600 }, { width: 400, height: 300 }]
  let probeIndex = 0
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  const ffmpeg = vi.fn(options.ffmpeg ?? (async () => undefined))
  const asset = vi.fn(async (name: string) => file(name))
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
    asset,
    publicUrl: vi.fn(),
    download: vi.fn(),
    read: vi.fn(async () => Buffer.from('source')),
    absolute: vi.fn((relative: string) => `/workspace/${relative}`),
    frames: vi.fn(),
    fetchMedia: vi.fn(),
    render: vi.fn(),
    ffmpeg,
    probe: vi.fn(),
    probeStrict: vi.fn(async () => {
      const size = sizes[Math.min(probeIndex, sizes.length - 1)] ?? { width: 1, height: 1 }
      probeIndex += 1
      return { durationSec: 0, width: size.width, height: size.height }
    }),
  }
  return { run: stub as ToolRun, ffmpeg, asset }
}

const upload = (name: string): { relative: string; name: string; url: string } => ({ relative: `toolbox/uploads/${name}`, name, url: '' })

describe('collageGrid', () => {
  it('picks a near-square grid from the count', () => {
    expect(collageGrid(1, 'auto')).toEqual({ cols: 1, rows: 1 })
    expect(collageGrid(2, 'auto')).toEqual({ cols: 2, rows: 1 })
    expect(collageGrid(3, 'auto')).toEqual({ cols: 2, rows: 2 })
    expect(collageGrid(4, 'auto')).toEqual({ cols: 2, rows: 2 })
    expect(collageGrid(5, 'auto')).toEqual({ cols: 3, rows: 2 })
    expect(collageGrid(6, 'auto')).toEqual({ cols: 3, rows: 2 })
    expect(collageGrid(7, 'auto')).toEqual({ cols: 3, rows: 3 })
    expect(collageGrid(9, 'auto')).toEqual({ cols: 3, rows: 3 })
    expect(collageGrid(10, 'auto')).toEqual({ cols: 4, rows: 3 })
    expect(collageGrid(12, 'auto')).toEqual({ cols: 4, rows: 3 })
  })

  it('extends past twelve with ceil(sqrt) columns', () => {
    expect(collageGrid(13, 'auto')).toEqual({ cols: 4, rows: 4 })
    expect(collageGrid(16, 'auto')).toEqual({ cols: 4, rows: 4 })
    expect(collageGrid(17, 'auto')).toEqual({ cols: 5, rows: 4 })
  })

  it('parses an explicit columns x rows layout', () => {
    expect(collageGrid(4, '2x2')).toEqual({ cols: 2, rows: 2 })
    expect(collageGrid(4, '1x2')).toEqual({ cols: 1, rows: 2 })
    expect(collageGrid(2, '2x3')).toEqual({ cols: 2, rows: 3 })
    expect(collageGrid(9, '3×3')).toEqual({ cols: 3, rows: 3 })
  })

  it('falls back to auto for invalid layouts', () => {
    expect(collageGrid(4, '')).toEqual({ cols: 2, rows: 2 })
    expect(collageGrid(4, 'grid')).toEqual({ cols: 2, rows: 2 })
    expect(collageGrid(4, '0x2')).toEqual({ cols: 2, rows: 2 })
    expect(collageGrid(4, '2x')).toEqual({ cols: 2, rows: 2 })
    expect(collageGrid(4, '-1x2')).toEqual({ cols: 2, rows: 2 })
  })
})

describe('image collage', () => {
  it('runs one ffmpeg pass and produces collage.png for two images', async () => {
    const { run, ffmpeg, asset } = runStub()
    const result = await imageCollageExecutor.run(
      { images: [upload('a.png'), upload('b.png')], layout: 'auto', gap: 8, background: 'white' },
      run,
    ) as { layout: { cols: number; rows: number }; cell: { width: number; height: number }; image: ToolFile }
    expect(ffmpeg).toHaveBeenCalledTimes(1)
    expect(asset).toHaveBeenCalledWith('collage.png')
    expect(result.layout).toEqual({ cols: 2, rows: 1 })
    expect(result.cell).toEqual({ width: 800, height: 600 })
    expect(result.image.relative).toBe('toolbox/assets/collage.png')
    const args = ffmpeg.mock.calls[0]?.[0] as string[]
    expect(args).toContain('-filter_complex')
    expect(args.join(' ')).toContain('overlay=')
  })

  it('honours the explicit layout and gap', async () => {
    const { run } = runStub()
    const result = await imageCollageExecutor.run(
      { images: [upload('a.png')], layout: '1x2', gap: 0, background: 'black' },
      run,
    ) as { layout: { cols: number; rows: number } }
    expect(result.layout).toEqual({ cols: 1, rows: 2 })
  })

  it('requires at least one image', async () => {
    const { run, ffmpeg } = runStub()
    await expect(imageCollageExecutor.run({}, run)).rejects.toThrow('请至少上传一张图片')
    expect(ffmpeg).not.toHaveBeenCalled()
  })

  it('surfaces an unreadable image size', async () => {
    const { run } = runStub({ sizes: [{ width: 0, height: 0 }] })
    await expect(imageCollageExecutor.run({ images: [upload('bad.png')] }, run)).rejects.toThrow('无法读取图片尺寸')
  })
})
