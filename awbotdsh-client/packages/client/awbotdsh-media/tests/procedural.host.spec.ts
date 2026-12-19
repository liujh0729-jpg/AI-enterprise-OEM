import { describe, expect, it } from 'vitest'
import {
  cycle01,
  fbm2,
  hash2,
  hashString,
  loopT,
  makeRng,
  pulse,
  snapPeriod,
  valueNoise2,
  wave,
} from '../src/pipeline/procedural.ts'

describe('确定性随机', () => {
  it('同一种子序列相同，不同种子不同，且都在 [0,1)', () => {
    const a = makeRng(7)
    const b = makeRng(7)
    const c = makeRng(8)
    const seqA = [a(), a(), a()]
    expect([b(), b(), b()]).toEqual(seqA)
    expect(c()).not.toBe(seqA[0])
    for (const value of seqA) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
    }
  })

  it('fork 派生独立子序列，不影响主序列', () => {
    const rng = makeRng(1)
    const childA = rng.fork(1)
    const childB = rng.fork(2)
    expect([childA(), childA()]).not.toEqual([childB(), childB()])
    // 再 fork 同一 salt 得到同一子序列。
    expect(rng.fork(1)()).toBe(makeRng(1).fork(1)())
  })

  it('range/int/chance/pick/signed 的边界', () => {
    const rng = makeRng(3)
    for (let i = 0; i < 20; i += 1) {
      const r = rng.range(5, 6)
      expect(r).toBeGreaterThanOrEqual(5)
      expect(r).toBeLessThan(6)
      const n = rng.int(1, 3)
      expect([1, 2, 3]).toContain(n)
      expect(['x', 'y']).toContain(rng.pick(['x', 'y']))
      expect(Math.abs(rng.signed())).toBeLessThanOrEqual(1)
    }
    expect(() => makeRng(1).pick([])).toThrow(/不能为空/u)
  })
})

describe('哈希与噪声', () => {
  it('哈希稳定于负坐标', () => {
    expect(hash2(-3, 5)).toBe(hash2(-3, 5))
    expect(hash2(-3, 5)).not.toBe(hash2(3, 5))
    expect(hash2(1, 2)).toBeGreaterThanOrEqual(0)
    expect(hash2(1, 2)).toBeLessThan(1)
  })

  it('字符串哈希稳定且不同串不同', () => {
    expect(hashString('场景A')).toBe(hashString('场景A'))
    expect(hashString('场景A')).not.toBe(hashString('场景B'))
    expect(Number.isInteger(hashString('x'))).toBe(true)
  })

  it('噪声连续且在 [0,1)', () => {
    for (let x = 0; x < 10; x += 0.25) {
      const v = valueNoise2(x, x / 2)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
    }
    // 相邻采样差很小（平滑）。
    expect(Math.abs(valueNoise2(1, 1) - valueNoise2(1.01, 1))).toBeLessThan(0.1)
  })

  it('fbm 层数越多细节越多但仍有界', () => {
    for (let i = 0; i < 10; i += 1) {
      const v = fbm2(i * 0.3, i * 0.7, 6)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })
})

describe('无缝循环', () => {
  it('loopT 绕回周期', () => {
    expect(loopT(11, 10)).toBeCloseTo(1, 10)
    expect(loopT(-1, 10)).toBeCloseTo(9, 10)
    expect(loopT(5, 0)).toBe(5)
  })

  it('周期函数在接缝处连续（t=0 与 t=T 相等）', () => {
    for (const n of [1, 2, 3]) {
      expect(wave(0, 2, n)).toBeCloseTo(wave(2, 2, n), 10)
      expect(cycle01(0, 2, n)).toBeCloseTo(cycle01(2, 2, n), 10)
    }
  })

  it('非整数循环次数被取整以保接缝', () => {
    expect(cycle01(1, 2, 2.4)).toBeCloseTo(cycle01(1, 2, 2), 10)
  })

  it('pulse 按时宽切换', () => {
    expect(pulse(0, 1, 1, 0, 0.5)).toBe(1)
    expect(pulse(0.6, 1, 1, 0, 0.5)).toBe(0)
  })

  it('snapPeriod 吸附到整除周期的最近值', () => {
    expect(snapPeriod(0.041, 10)).toBeCloseTo(10 / 244, 10)
    expect(snapPeriod(1, 10)).toBe(1)
    expect(snapPeriod(0, 10)).toBe(0)
  })
})
