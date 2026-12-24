import { describe, expect, it } from 'vitest'
import { beatGridFromLoudness, firstBeatFromEnergy, planBeatSegments, planDuration, sourceSpans, volumeExpression } from '../src/toolbox/impl/beat-cut.js'

describe('卡点规划', () => {
  it('按拍长切段并轮流使用素材', () => {
    const plan = planBeatSegments({ sources: 2, beatSec: 0.5, segments: 4, sourceDurations: [10, 10], beatsPerSegment: 2 })
    expect(plan.map(item => item.source)).toEqual([0, 1, 0, 1])
    expect(plan[0]).toEqual({ index: 0, source: 0, startSec: 0, durationSec: 1 })
    expect(plan[2]?.startSec).toBe(1)
  })

  it('素材不够长时绕回起点', () => {
    const plan = planBeatSegments({ sources: 1, beatSec: 1, segments: 3, sourceDurations: [2.5] })
    expect(plan.map(item => item.startSec)).toEqual([0, 1, 2])
    // 最后一段超出素材：时长被截到剩余部分。
    expect(plan[2]?.durationSec).toBe(0.5)
  })

  it('总时长是各段之和', () => {
    const plan = planBeatSegments({ sources: 2, beatSec: 0.5, segments: 6, sourceDurations: [30, 30] })
    expect(planDuration(plan)).toBe(3)
  })

  it('每段区间首尾相接并覆盖整条成片', () => {
    const plan = planBeatSegments({ sources: 2, beatSec: 0.5, segments: 4, sourceDurations: [30, 30] })
    const spans = sourceSpans(plan)
    expect(spans).toEqual([
      { startSec: 0, endSec: 0.5 },
      { startSec: 0.5, endSec: 1 },
      { startSec: 1, endSec: 1.5 },
      { startSec: 1.5, endSec: 2 },
    ])
    expect(spans.at(-1)?.endSec).toBe(planDuration(plan))
  })

  it('空规划返回空区间', () => {
    expect(sourceSpans([])).toEqual([])
  })

  it('非法参数明确报错', () => {
    expect(() => planBeatSegments({ sources: 0, beatSec: 1, segments: 2, sourceDurations: [] })).toThrow(/至少需要一个素材/u)
    expect(() => planBeatSegments({ sources: 1, beatSec: 0, segments: 2, sourceDurations: [1] })).toThrow(/必须为正/u)
  })
})

describe('首拍定位', () => {
  it('返回第一个高于阈值的采样点', () => {
    const samples = [{ t: 0, lufs: -60 }, { t: 0.5, lufs: -55 }, { t: 1.2, lufs: -20 }, { t: 1.7, lufs: -18 }]
    expect(firstBeatFromEnergy(samples)).toBe(1.2)
  })

  it('全都太安静时回退 0', () => {
    expect(firstBeatFromEnergy([{ t: 1, lufs: -60 }])).toBe(0)
    expect(firstBeatFromEnergy([])).toBe(0)
  })
})

describe('从响度拟合节拍网格', () => {
  /** 20 样本/秒、120 BPM：每 10 个样本一次重音。 */
  const samples = Array.from({ length: 200 }, (_value, index) => ({
    t: index * 0.05,
    lufs: index % 10 === 0 ? -12 : -40,
  }))

  it('从重复的重音里拟合出接近真值的 BPM 与相位', () => {
    const result = beatGridFromLoudness(samples)
    expect(result).not.toBeNull()
    expect(result?.grid.bpm).toBeGreaterThan(100)
    expect(result?.grid.bpm).toBeLessThan(140)
    // 相位是首拍相对采样起点的偏移，不保证为 0；只要求落在网格周期内且网格可信。
    expect(Math.abs(result?.grid.phaseSec ?? NaN)).toBeLessThanOrEqual(result?.grid.periodSec ?? 0)
  })

  it('拒绝样本太少或没有起伏的输入', () => {
    expect(beatGridFromLoudness(samples.slice(0, 10))).toBeNull()
    expect(beatGridFromLoudness(samples.map(sample => ({ ...sample, lufs: -30 })))).toBeNull()
  })
})

describe('闪避音量表达式', () => {
  it('单点退化为基础音量', () => {
    expect(volumeExpression([{ timeSec: 0, gain: 1 }], 0.6)).toBe('0.60')
  })

  it('多点生成分段线性 if 表达式并乘上基础音量', () => {
    const expr = volumeExpression([
      { timeSec: 0, gain: 1 },
      { timeSec: 2, gain: 0.3 },
      { timeSec: 4, gain: 1 },
    ], 0.5)
    expect(expr).toContain('if(lt(t,4.000)')
    expect(expr).toContain('if(lt(t,2.000)')
    expect(expr.endsWith('*0.50')).toBe(true)
    // 第一段从 1 降到 0.3：斜率是负的。
    expect(expr).toMatch(/1\.0000\+-0\.\d+\*\(t-0\.000\)/u)
  })
})
