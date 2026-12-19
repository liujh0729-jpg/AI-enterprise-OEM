import { describe, expect, it } from 'vitest'
import {
  dampedSettle,
  EASE,
  lagged,
  mulberry32,
  springValue,
  stagger,
  velocityAt,
} from '../src/pipeline/motion-math.ts'

describe('物理弹簧', () => {
  it('起始为 0，最终收敛到 1', () => {
    expect(springValue(0)).toBe(0)
    expect(springValue(-5)).toBe(0)
    expect(springValue(300)).toBeCloseTo(1, 3)
  })

  it('欠阻尼时会越过 1 再回落（回弹）', () => {
    const values = Array.from({ length: 60 }, (_, frame) => springValue(frame, { damping: 12 }))
    expect(Math.max(...values)).toBeGreaterThan(1.01)
  })

  it('过阻尼单调不越过 1', () => {
    const values = Array.from({ length: 60 }, (_, frame) => springValue(frame, { damping: 40 }))
    expect(Math.max(...values)).toBeLessThanOrEqual(1.0001)
  })

  it('同一帧永远得到同一结果（可跳帧渲染）', () => {
    expect(springValue(17)).toBe(springValue(17))
  })
})

describe('错峰', () => {
  it('首个不延迟，末个满跨度', () => {
    expect(stagger(0, 5, 100)).toBe(0)
    expect(stagger(4, 5, 100)).toBe(100)
    expect(stagger(0, 1, 100)).toBe(0)
  })

  it('可按缓动分布', () => {
    expect(stagger(2, 5, 100, EASE.in)).toBeCloseTo(12.5, 5)
  })
})

describe('阻尼回落', () => {
  it('撞击前为 0，之后衰减到接近 0', () => {
    expect(dampedSettle(0)).toBe(0)
    expect(Math.abs(dampedSettle(120))).toBeLessThan(0.01)
  })
})

describe('运动派生', () => {
  const circle = (frame: number) => ({ x: Math.cos(frame / 10) * 100, y: Math.sin(frame / 10) * 100 })

  it('中心差分求速度：圆周上速率恒定', () => {
    const a = velocityAt(circle, 10)
    const b = velocityAt(circle, 40)
    expect(a.speed).toBeCloseTo(b.speed, 5)
    expect(a.speed).toBeGreaterThan(0)
  })

  it('直线运动方向正确', () => {
    const { direction } = velocityAt(frame => ({ x: frame * 2, y: 0 }), 5)
    expect(direction).toBeCloseTo(0, 5)
  })

  it('拖尾取延迟之前的值，且是纯函数', () => {
    const stateAt = (frame: number) => frame * 3
    expect(lagged(stateAt, 10, 4)).toBe(18)
    expect(lagged(stateAt, 10, 4)).toBe(lagged(stateAt, 10, 4))
  })
})

describe('确定性随机', () => {
  it('同一 seed 序列相同，不同 seed 不同', () => {
    const a = mulberry32(42)
    const b = mulberry32(42)
    const c = mulberry32(43)
    const seqA = [a(), a(), a()]
    const seqB = [b(), b(), b()]
    expect(seqA).toEqual(seqB)
    expect(c()).not.toBe(seqA[0])
    for (const value of seqA) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
    }
  })
})
