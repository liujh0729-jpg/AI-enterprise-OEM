/**
 * 批量叠加水印执行器：
 * ① 文字模式：drawtext 带位置、字号与不透明度；
 * ② 水印图模式：scale + overlay 定位并输出 stamped-<序号>.png；
 * ③ 既无文字也无水印图时报错；
 * ④ 两张图各调用一次 ffmpeg。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageWatermarkStampExecutor, drawtextPosition, overlayPosition } from '../src/toolbox/impl/image-watermark-stamp.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface Stub {
  readonly run: ToolRun
  readonly ffmpeg: ReturnType<typeof vi.fn>
  readonly asset: ReturnType<typeof vi.fn>
}

function runStub(options: { width?: number; height?: number } = {}): Stub {
  const width = options.width ?? 800
  const height = options.height ?? 600
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  const ffmpeg = vi.fn(async () => undefined)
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
    probeStrict: vi.fn(async () => ({ durationSec: 0, width, height })),
  }
  return { run: stub as ToolRun, ffmpeg, asset }
}

const upload = (name: string): { relative: string; name: string; url: string } => ({ relative: `toolbox/uploads/${name}`, name, url: '' })

describe('watermark position expressions', () => {
  it('anchors overlay and drawtext at each corner', () => {
    expect(overlayPosition('br', 10)).toEqual({ x: 'main_w-overlay_w-10', y: 'main_h-overlay_h-10' })
    expect(overlayPosition('center', 10)).toEqual({ x: '(main_w-overlay_w)/2', y: '(main_h-overlay_h)/2' })
    expect(drawtextPosition('tl', 10)).toEqual({ x: '10', y: '10' })
    expect(drawtextPosition('bl', 10)).toEqual({ x: '10', y: 'h-text_h-10' })
  })
})

describe('image watermark stamp', () => {
  it('draws text with drawtext and the chosen position', async () => {
    const { run, ffmpeg } = runStub()
    await imageWatermarkStampExecutor.run(
      { images: [upload('a.png')], text: '样品:水印', position: 'tl', opacity: 0.4 },
      run,
    )
    const args = ffmpeg.mock.calls[0]?.[0] as string[]
    const filter = args[args.indexOf('-vf') + 1] ?? ''
    expect(filter).toContain('drawtext=')
    expect(filter).toContain('fontcolor=white@0.4')
    expect(filter).toContain('x=16:y=16')
    // 冒号必须转义，否则会被滤镜解析成下一个选项。
    expect(filter).toContain('样品\\:水印')
  })

  it('overlays the watermark image scaled to the width fraction', async () => {
    const { run, ffmpeg } = runStub()
    await imageWatermarkStampExecutor.run(
      { images: [upload('a.png')], watermark: upload('logo.png'), scale: 0.2, position: 'br' },
      run,
    )
    const args = ffmpeg.mock.calls[0]?.[0] as string[]
    const filter = args[args.indexOf('-filter_complex') + 1] ?? ''
    expect(filter).toContain('scale=160:-1')
    expect(filter).toContain('colorchannelmixer=aa=0.6')
    expect(filter).toContain('overlay=x=main_w-overlay_w-16:y=main_h-overlay_h-16')
    expect(args).toContain('/workspace/toolbox/uploads/logo.png')
  })

  it('rejects when neither text nor a watermark image is given', async () => {
    const { run, ffmpeg } = runStub()
    await expect(imageWatermarkStampExecutor.run({ images: [upload('a.png')] }, run)).rejects.toThrow('水印图')
    expect(ffmpeg).not.toHaveBeenCalled()
  })

  it('requires at least one image', async () => {
    const { run } = runStub()
    await expect(imageWatermarkStampExecutor.run({ text: '水印' }, run)).rejects.toThrow('请至少上传一张图片')
  })

  it('stamps each of two images once and names outputs by index', async () => {
    const { run, ffmpeg, asset } = runStub()
    const result = await imageWatermarkStampExecutor.run(
      { images: [upload('a.png'), upload('b.png')], text: '水印' },
      run,
    ) as { count: number; mode: string; images: Array<{ file: ToolFile }> }
    expect(ffmpeg).toHaveBeenCalledTimes(2)
    expect(asset).toHaveBeenNthCalledWith(1, 'stamped-1.png')
    expect(asset).toHaveBeenNthCalledWith(2, 'stamped-2.png')
    expect(result.count).toBe(2)
    expect(result.mode).toBe('text')
    expect(result.images.map(item => item.file.relative)).toEqual(['toolbox/assets/stamped-1.png', 'toolbox/assets/stamped-2.png'])
  })
})
