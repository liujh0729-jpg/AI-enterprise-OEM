import { describe, expect, it } from 'vitest'
import { DEFAULT_STITCH_PLAN, stitchArgs } from '../src/pipeline/stitch.ts'

describe('多轨拼接', () => {
  it('少于两段时明确报错', () => {
    expect(() => stitchArgs(['a.mp4'])).toThrow(/至少需要两段/u)
  })

  it('顺序拼接用 concat，并统一到目标画布', () => {
    const { args, filter } = stitchArgs(['a.mp4', 'b.mp4', 'c.mp4'])
    expect(args.filter(arg => arg === '-i')).toHaveLength(3)
    expect(filter).toContain('concat=n=2:v=1:a=0')
    expect(filter).toContain('pad=1080:1920')
    expect(args).toEqual(expect.arrayContaining(['-pix_fmt', 'yuv420p']))
  })

  it('交叉淡化用 xfade，偏移按真实时长累加', () => {
    const { filter } = stitchArgs(['a.mp4', 'b.mp4', 'c.mp4'], {
      ...DEFAULT_STITCH_PLAN,
      transition: 'crossfade',
      transitionSec: 0.5,
      segmentSecs: [4, 6],
    })
    const offsets = [...filter.matchAll(/offset=([0-9.]+)/g)].map(match => match[1])
    expect(offsets).toEqual(['0.000', '3.500'])
    expect(filter).toContain('xfade=transition=fade')
  })

  it('左右并排用 hstack 且各占半宽', () => {
    const { filter } = stitchArgs(['a.mp4', 'b.mp4'], { ...DEFAULT_STITCH_PLAN, mode: 'spatial', layout: 'side-by-side' })
    expect(filter).toContain('hstack=inputs=2')
    expect(filter).toContain('scale=540:1920')
  })

  it('上下堆叠用 vstack', () => {
    const { filter } = stitchArgs(['a.mp4', 'b.mp4'], { ...DEFAULT_STITCH_PLAN, mode: 'spatial', layout: 'stacked' })
    expect(filter).toContain('vstack=inputs=2')
  })

  it('画中画用 overlay 放在右下角', () => {
    const { filter } = stitchArgs(['a.mp4', 'b.mp4'], { ...DEFAULT_STITCH_PLAN, mode: 'spatial', layout: 'pip', pipScale: 0.5 })
    expect(filter).toContain('overlay=W-w-40:H-h-40')
    expect(filter).toContain('scale=540:960')
  })
})
