import { describe, expect, it } from 'vitest'
import { isMonotonic, monotone, track } from '../src/pipeline/keyframe-track.ts'

describe('单调三次插值', () => {
  it('经过所有关键帧', () => {
    const f = monotone([[0, 0], [1, 2], [2, 1], [3, 3]])
    expect(f(0)).toBe(0)
    expect(f(1)).toBe(2)
    expect(f(2)).toBe(1)
    expect(f(3)).toBe(3)
  })

  it('不越过相邻关键帧的取值范围（不过冲）', () => {
    const f = monotone([[0, 0], [1, 1], [2, 0]])
    const samples = Array.from({ length: 21 }, (_, index) => f(index / 10))
    expect(Math.max(...samples)).toBeLessThanOrEqual(1 + 1e-9)
    expect(Math.min(...samples)).toBeGreaterThanOrEqual(0 - 1e-9)
  })

  it('递增数据保持单调', () => {
    const f = monotone([[0, 0], [1, 0.8], [2, 0.9], [4, 4]])
    const samples = Array.from({ length: 41 }, (_, index) => f(index / 10))
    expect(isMonotonic(samples)).toBe(true)
  })

  it('超出范围夹到首尾值', () => {
    const f = monotone([[1, 10], [2, 20]])
    expect(f(-5)).toBe(10)
    expect(f(9)).toBe(20)
  })

  it('单帧返回常量，空输入报错', () => {
    expect(monotone([[2, 7]])(100)).toBe(7)
    expect(() => monotone([])).toThrow(/关键帧不能为空/u)
  })

  it('平台段保持平坦（相邻斜率异号时切线为 0）', () => {
    const f = monotone([[0, 0], [1, 1], [2, 1], [3, 3]])
    expect(f(1.5)).toBeCloseTo(1, 6)
  })
})

describe('多维轨迹', () => {
  it('逐维独立插值', () => {
    const t = track([[0, [0, 0]], [1, [10, -10]]])
    expect(t(0.5)).toEqual([5, -5])
  })

  it('维度不一致时明确报错', () => {
    expect(() => track([[0, [0, 0]], [1, [1]]])).toThrow(/维度不一致/u)
    expect(() => track([])).toThrow(/关键帧不能为空/u)
  })
})
