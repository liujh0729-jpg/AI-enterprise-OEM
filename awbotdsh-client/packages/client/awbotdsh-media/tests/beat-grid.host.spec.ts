import { describe, expect, it } from 'vitest'
import { beatAt, beatFrame, fitBeatGrid, gridAccepts, snapToBeat, tempoAmbiguity } from '../src/pipeline/beat-grid.ts'

/** 生成 131.97 BPM、首拍 0.2244 秒的拍点。 */
function synthetic(bpm: number, phase: number, count: number, jitterMs = 0): number[] {
  const period = 60 / bpm
  return Array.from({ length: count }, (_, index) => phase + index * period + (jitterMs / 1000) * Math.sin(index * 7.3))
}

describe('节拍网格拟合', () => {
  it('从拍点恢复真实 BPM 与相位，而不是相信标量', () => {
    const grid = fitBeatGrid(synthetic(131.97, 0.2244, 20))
    expect(grid?.bpm).toBeCloseTo(131.97, 1)
    expect(grid?.phaseSec).toBeCloseTo(0.2244, 3)
    expect(grid?.maxResidualMs).toBeLessThan(1)
    expect(grid?.outlierCount).toBe(0)
  })

  it('少量抖动仍通过验收', () => {
    const grid = fitBeatGrid(synthetic(120, 0.1, 30, 5))
    expect(grid).not.toBeNull()
    expect(gridAccepts(grid!, 30)).toBe(true)
  })

  it('明显离群的拍点被计数', () => {
    const beats = synthetic(120, 0, 10)
    beats[5] = (beats[5] ?? 0) + 0.5
    const grid = fitBeatGrid(beats)
    expect(grid?.outlierCount).toBeGreaterThan(0)
    expect(gridAccepts(grid!, 30)).toBe(false)
  })

  it('拍点不足或无效时返回 null', () => {
    expect(fitBeatGrid([])).toBeNull()
    expect(fitBeatGrid([1])).toBeNull()
    expect(fitBeatGrid([5, 5, 5])).toBeNull()
    expect(fitBeatGrid([Number.NaN, 1, 2])).not.toBeNull()
  })

  it('乱序拍点会先排序', () => {
    const beats = synthetic(100, 0, 8)
    const shuffled = [...beats].reverse()
    expect(fitBeatGrid(shuffled)?.bpm).toBeCloseTo(fitBeatGrid(beats)!.bpm, 6)
  })
})

describe('时间换算', () => {
  const grid = fitBeatGrid(synthetic(120, 0.5, 10))!

  it('拍号与帧号对应', () => {
    expect(beatAt(grid, 0.5)).toBeCloseTo(0, 6)
    expect(beatAt(grid, 1.0)).toBeCloseTo(1, 6)
    expect(beatFrame(grid, 3, 30)).toBe(Math.round((0.5 + 3 * 0.5) * 30))
  })

  it('吸附到最近拍', () => {
    const period = grid.periodSec
    expect(snapToBeat(grid, 0.5 + period * 2.2)).toBeCloseTo(0.5 + period * 2, 6)
    expect(snapToBeat(grid, 0.5 + period * 2.8)).toBeCloseTo(0.5 + period * 3, 6)
  })
})

describe('半倍/双倍歧义', () => {
  it('偶数编号拍点构成同样拟合的网格时给出提示', () => {
    const beats = synthetic(120, 0, 20)
    const grid = fitBeatGrid(beats)!
    expect(tempoAmbiguity(grid, beats)).toContain('半速')
  })
})
