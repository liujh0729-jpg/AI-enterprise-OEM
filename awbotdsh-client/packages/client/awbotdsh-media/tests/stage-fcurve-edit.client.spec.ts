/**
 * F-Curve 编辑纯函数：增删改、手柄、区间缩放/平移与求值联动。
 *
 * 断言两件事：函数不可变且边界安全；编辑结果经 {@link evaluateFCurve} 采样后符合预期。
 */
import { describe, expect, it } from 'vitest'
import type { StageFCurve, StageFCurveKeypoint } from '../src/contract/stage.ts'
import { evaluateFCurve } from '../src/client/stage/domain/fcurve.ts'
import {
  deleteKeypoint,
  insertKeypoint,
  moveKeypoint,
  scaleKeyRange,
  setHandle,
  setKeypointInterpolation,
  shiftKeyRange,
} from '../src/client/stage/domain/fcurve-edit.ts'

const key = (frame: number, value: number, interpolation: StageFCurveKeypoint['interpolation'] = 'linear'): StageFCurveKeypoint =>
  ({ frame, value, interpolation })

const baseCurve = (keypoints: readonly StageFCurveKeypoint[] = [key(0, 0), key(10, 10)]): StageFCurve =>
  ({ dataPath: 'location', index: 0, keypoints, extrapolation: 'constant' })

const frames = (curve: StageFCurve): number[] => curve.keypoints.map(item => item.frame)

describe('stage fcurve edit: insertKeypoint', () => {
  it('按帧插入并保持排序', () => {
    const curve = insertKeypoint(baseCurve(), key(5, 2))
    expect(frames(curve)).toEqual([0, 5, 10])
    expect(curve.keypoints[1]).toEqual(key(5, 2))
  })

  it('同帧覆盖整条关键帧', () => {
    const curve = insertKeypoint(baseCurve(), key(10, 99, 'constant'))
    expect(curve.keypoints).toHaveLength(2)
    expect(curve.keypoints[1]).toEqual(key(10, 99, 'constant'))
  })

  it('乱序输入也得到规范排序，且不改动入参', () => {
    const source = baseCurve([key(10, 10), key(0, 0)])
    const curve = insertKeypoint(source, key(4, 4))
    expect(frames(curve)).toEqual([0, 4, 10])
    expect(source.keypoints.map(item => item.frame)).toEqual([10, 0])
  })

  it('非有限帧或值返回原曲线', () => {
    const source = baseCurve()
    expect(insertKeypoint(source, key(Number.NaN, 1))).toBe(source)
    expect(insertKeypoint(source, key(3, Number.POSITIVE_INFINITY))).toBe(source)
  })

  it('插入后该帧取值等于关键帧 value', () => {
    const curve = insertKeypoint(baseCurve(), key(7, 42))
    expect(evaluateFCurve(curve, 7)).toBe(42)
  })
})

describe('stage fcurve edit: moveKeypoint', () => {
  it('改帧号与值并保持排序', () => {
    const curve = moveKeypoint(baseCurve(), 0, 15, 5)
    expect(frames(curve)).toEqual([10, 15])
    expect(curve.keypoints[1]).toEqual(key(15, 5))
    expect(evaluateFCurve(curve, 15)).toBe(5)
  })

  it('目标帧已有键时被覆盖', () => {
    const curve = moveKeypoint(baseCurve(), 0, 10, 3)
    expect(curve.keypoints).toEqual([key(10, 3)])
  })

  it('手柄随关键帧平移', () => {
    const source = baseCurve([{ frame: 0, value: 0, interpolation: 'bezier', handleLeft: { frame: -1, value: -2 }, handleRight: { frame: 1, value: 2 } }])
    const curve = moveKeypoint(source, 0, 4, 8)
    expect(curve.keypoints[0]).toEqual({
      frame: 4,
      value: 8,
      interpolation: 'bezier',
      handleLeft: { frame: 3, value: -2 },
      handleRight: { frame: 5, value: 2 },
    })
  })

  it('越界下标或非法数值返回原曲线', () => {
    const source = baseCurve()
    expect(moveKeypoint(source, 5, 1, 1)).toBe(source)
    expect(moveKeypoint(source, -1, 1, 1)).toBe(source)
    expect(moveKeypoint(source, 0.5, 1, 1)).toBe(source)
    expect(moveKeypoint(source, 0, Number.NaN, 1)).toBe(source)
  })

  it('空曲线安全返回原值', () => {
    const empty = baseCurve([])
    expect(moveKeypoint(empty, 0, 1, 1)).toBe(empty)
  })
})

describe('stage fcurve edit: setKeypointInterpolation', () => {
  it('只改目标关键帧', () => {
    const curve = setKeypointInterpolation(baseCurve(), 0, 'constant')
    expect(curve.keypoints[0]!.interpolation).toBe('constant')
    expect(curve.keypoints[1]!.interpolation).toBe('linear')
  })

  it('constant 后区间取值保持左端点', () => {
    const curve = setKeypointInterpolation(baseCurve([key(0, 2), key(10, 8)]), 0, 'constant')
    expect(evaluateFCurve(curve, 5)).toBe(2)
  })

  it('越界下标返回原曲线', () => {
    const source = baseCurve()
    expect(setKeypointInterpolation(source, 2, 'linear')).toBe(source)
  })
})

describe('stage fcurve edit: setHandle', () => {
  it('分别写入左右手柄', () => {
    const right = setHandle(baseCurve(), 0, 'right', { frame: 3, value: 4 })
    expect(right.keypoints[0]!.handleRight).toEqual({ frame: 3, value: 4 })
    expect(right.keypoints[0]!.handleLeft).toBeUndefined()
    const left = setHandle(right, 0, 'left', { frame: -2, value: -1 })
    expect(left.keypoints[0]!.handleLeft).toEqual({ frame: -2, value: -1 })
    expect(left.keypoints[0]!.handleRight).toEqual({ frame: 3, value: 4 })
  })

  it('手柄影响贝塞尔采样', () => {
    const plain = baseCurve([{ frame: 0, value: 0, interpolation: 'bezier' }, key(10, 10)])
    const slow = setHandle(plain, 0, 'right', { frame: 9, value: 0 })
    const fast = setHandle(plain, 0, 'right', { frame: 1, value: 10 })
    expect(evaluateFCurve(slow, 5)).toBeLessThan(evaluateFCurve(plain, 5))
    expect(evaluateFCurve(fast, 5)).toBeGreaterThan(evaluateFCurve(plain, 5))
  })

  it('非法手柄或越界下标返回原曲线', () => {
    const source = baseCurve()
    expect(setHandle(source, 0, 'left', { frame: Number.NaN, value: 0 })).toBe(source)
    expect(setHandle(source, 9, 'left', { frame: 0, value: 0 })).toBe(source)
  })
})

describe('stage fcurve edit: deleteKeypoint', () => {
  it('删除指定下标', () => {
    const curve = deleteKeypoint(baseCurve([key(0, 0), key(5, 5), key(10, 10)]), 1)
    expect(frames(curve)).toEqual([0, 10])
    expect(evaluateFCurve(curve, 5)).toBeCloseTo(5)
  })

  it('删空得到空曲线，求值为 0', () => {
    const curve = deleteKeypoint(baseCurve([key(0, 0)]), 0)
    expect(curve.keypoints).toEqual([])
    expect(evaluateFCurve(curve, 3)).toBe(0)
  })

  it('越界下标返回原曲线', () => {
    const source = baseCurve()
    expect(deleteKeypoint(source, 3)).toBe(source)
  })
})

describe('stage fcurve edit: scaleKeyRange', () => {
  const spread = (): StageFCurve => baseCurve([key(0, 0), key(10, 10), key(20, 20), key(40, 40)])

  it('只缩放区间内的关键帧', () => {
    const curve = scaleKeyRange(spread(), 10, 20, 2, 0.5)
    expect(curve.keypoints.map(item => [item.frame, item.value])).toEqual([[0, 0], [10, 5], [30, 10], [40, 40]])
  })

  it('区间外完全不动', () => {
    const source = spread()
    const curve = scaleKeyRange(source, 10, 20, 2, 0.5)
    const untouched = source.keypoints.filter(item => item.frame < 10 || item.frame > 20)
    for (const key of untouched) expect(curve.keypoints).toContainEqual(key)
    expect(curve.keypoints.filter(item => item.frame < 10)).toEqual(source.keypoints.filter(item => item.frame < 10))
  })

  it('区间内位置成比例', () => {
    const curve = scaleKeyRange(baseCurve([key(10, 1), key(15, 2), key(20, 3)]), 10, 20, 2, 1)
    expect(frames(curve)).toEqual([10, 20, 30])
  })

  it('起点倒置时自动交换，手柄一并缩放', () => {
    const source = baseCurve([
      { frame: 10, value: 10, interpolation: 'bezier', handleRight: { frame: 15, value: 10 } },
      key(20, 20),
    ])
    const curve = scaleKeyRange(source, 20, 10, 0.5, 2)
    expect(curve.keypoints[0]!.frame).toBe(10)
    expect(curve.keypoints[0]!.handleRight).toEqual({ frame: 12.5, value: 20 })
    expect(curve.keypoints[1]!.frame).toBe(15)
  })

  it('区间内没有关键帧、比例为 0 或参数非法时返回原曲线', () => {
    const source = spread()
    expect(scaleKeyRange(source, 100, 200, 2, 2)).toBe(source)
    expect(scaleKeyRange(source, 0, 10, 0, 1)).toBe(source)
    expect(scaleKeyRange(source, 0, 10, Number.NaN, 1)).toBe(source)
  })
})

describe('stage fcurve edit: shiftKeyRange', () => {
  const spread = (): StageFCurve => baseCurve([key(0, 0), key(10, 10), key(20, 20), key(30, 30)])

  it('区间内整体平移，值不变', () => {
    const curve = shiftKeyRange(spread(), 10, 20, 5)
    expect(curve.keypoints.map(item => [item.frame, item.value])).toEqual([[0, 0], [15, 10], [25, 20], [30, 30]])
  })

  it('负偏移同样生效', () => {
    const curve = shiftKeyRange(spread(), 20, 30, -5)
    expect(frames(curve)).toEqual([0, 10, 15, 25])
  })

  it('手柄随关键帧平移', () => {
    const source = baseCurve([{ frame: 10, value: 1, interpolation: 'bezier', handleLeft: { frame: 8, value: 1 }, handleRight: { frame: 12, value: 1 } }])
    const curve = shiftKeyRange(source, 0, 20, 4)
    expect(curve.keypoints[0]!.handleLeft).toEqual({ frame: 12, value: 1 })
    expect(curve.keypoints[0]!.handleRight).toEqual({ frame: 16, value: 1 })
  })

  it('区间内无关键帧或参数非法时返回原曲线', () => {
    const source = spread()
    expect(shiftKeyRange(source, 50, 60, 1)).toBe(source)
    expect(shiftKeyRange(source, 0, 10, Number.NaN)).toBe(source)
  })
})
