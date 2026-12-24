import { describe, expect, it } from 'vitest'
import { cutsAsTimeline, envelopeFromSamples, exportInterchange, interchangeExtension, parseSpeakerSpans, planExport, planMulticam, planSync } from '../src/pipeline/edit-workbench.js'
import { parseHex, toHex } from '../src/toolbox/impl/color-motion-preset.js'

const angles = [
  { file: 'a.mp4', durationSec: 20 },
  { file: 'b.mp4', durationSec: 20 },
]

describe('混剪工作台', () => {
  it('解析说话人区间，忽略坏行', () => {
    const spans = parseSpeakerSpans('0-8.5 1\n8.5-20 2\nbad line\n10~12 3')
    expect(spans).toEqual([
      { startSec: 0, endSec: 8.5, speaker: 1 },
      { startSec: 8.5, endSec: 20, speaker: 2 },
      { startSec: 10, endSec: 12, speaker: 3 },
    ])
  })

  it('有说话人时按区间切镜，无时整条单机位', () => {
    const cut = planMulticam(angles, parseSpeakerSpans('0-9 1\n9-20 2'))
    expect(cut.totalSec).toBe(20)
    expect(cut.cuts.length).toBeGreaterThanOrEqual(2)
    expect(new Set(cut.cuts.map(item => item.angleId)).size).toBeGreaterThan(1)
    const single = planMulticam(angles, [])
    expect(new Set(single.cuts.map(item => item.angleId)).size).toBe(1)
  })

  it('切点表转时间轴并给出导出计划', () => {
    const { cuts } = planMulticam(angles, parseSpeakerSpans('0-9 1\n9-20 2'))
    const timeline = cutsAsTimeline(cuts, angles)
    expect(timeline.every(item => item.file === 'a.mp4' || item.file === 'b.mp4')).toBe(true)
    const { plan, summary } = planExport(timeline, ['a.mp4'])
    expect(plan.length).toBe(timeline.length)
    expect(summary.passthroughRatio).toBeGreaterThanOrEqual(0)
  })

  it('三种互操作格式都能导出', () => {
    const { cuts } = planMulticam(angles, [])
    const timeline = cutsAsTimeline(cuts, angles)
    const otio = exportInterchange(timeline, 'otio', { title: 'T', fps: 30 })
    const fcpxml = exportInterchange(timeline, 'fcpxml', { title: 'T', fps: 30 })
    const edl = exportInterchange(timeline, 'edl', { title: 'T', fps: 30 })
    expect(() => JSON.parse(otio)).not.toThrow()
    expect(fcpxml).toContain('<fcpxml')
    expect(edl).toContain('TITLE: T')
    expect(interchangeExtension('edl')).toBe('edl')
  })

  it('空机位返回空切点', () => {
    expect(planMulticam([], [])).toEqual({ cuts: [], totalSec: 0, angles: [] })
  })
})

describe('调色工具的颜色换算', () => {
  it('十六进制往返，非法输入为黑', () => {
    expect(toHex(parseHex('#ff0080'))).toBe('#ff0080')
    expect(parseHex('not-a-color')).toEqual([0, 0, 0])
    expect(parseHex('00ff00')).toEqual([0, 1, 0])
  })
})

describe('机位同步', () => {
  it('包络抽取与同步偏移', () => {
    // 平直的包络（无起伏）→ 置信度低，视为未对齐。
    const flat = { rate: 20, samples: Array.from({ length: 400 }, () => 0.5) }
    const { starts, results } = planSync([flat, flat])
    expect(starts).toHaveLength(2)
    expect(starts[0]).toBe(0)
    expect(results[0]).toMatchObject({ offsetSec: 0, aligned: true })
  })

  it('从样本求 RMS 包络并归一化', () => {
    const samples = [0, 0.5, -0.5, 0, 0.25, -0.25, 0, 0]
    const envelope = envelopeFromSamples(samples, 100, 0.02)
    expect(envelope.rate).toBe(50)
    expect(Math.max(...envelope.samples)).toBe(1)
    expect(envelope.samples.every(value => value >= 0 && value <= 1)).toBe(true)
  })

  it('机位起点参与切点计算', () => {
    const late = planMulticam(angles, [], 0.8, [0, 3])
    expect(late.totalSec).toBe(23)
    expect(late.angles[1]?.startSec).toBe(3)
  })
})
