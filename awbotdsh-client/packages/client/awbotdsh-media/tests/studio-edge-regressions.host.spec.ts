/**
 * 回归测试：studio 纯函数对退化输入的边界行为。
 *
 * 每个断言都对应源码里的一条防御分支：
 * - resegment 的零时长区间跳过加片循环；
 * - 色轮的 base 钳到非负后再做幂运算；
 * - batches / sampleCurve 对非有限或非正的数量兜底；
 * - estimateProgress 对 NaN 参数兜底；
 * - addComment 的 id 由序列号 + 已用集合生成，不依赖时钟。
 */

import { describe, expect, it } from 'vitest'
import type { CaptionCue } from '../src/studio/captions/qc.ts'
import { resegmentCaptions } from '../src/studio/captions/resegment.ts'
import { batches } from '../src/studio/captions/translate.ts'
import { applyWheels } from '../src/studio/color/grade.ts'
import { addComment, estimateProgress, type ReviewComment } from '../src/studio/export/plan.ts'
import { easing } from '../src/studio/motion/easing.ts'
import { sampleCurve } from '../src/studio/motion/text-animation.ts'

const cue = (id: string, startSec: number, endSec: number, text: string): CaptionCue => ({ id, startSec, endSec, text })

const isUnitInterval = (value: number): boolean => Number.isFinite(value) && value >= 0 && value <= 1

describe('resegment: zero-duration overlong cue', () => {
  it('returns promptly with non-empty cues whose start never exceeds end', () => {
    // 入点等于出点：span 为 0，加片循环必须跳过，否则比值无穷大会卡死。
    const overlong = '这是一段远远超过阅读速度与版面上限的超长字幕文字'.repeat(8)
    const input = [cue('z', 5, 5, overlong)]
    const out = resegmentCaptions(input)
    expect(out.length).toBeGreaterThan(0)
    for (const entry of out) {
      expect(entry.startSec).toBeLessThanOrEqual(entry.endSec)
      expect(Number.isFinite(entry.startSec)).toBe(true)
      expect(Number.isFinite(entry.endSec)).toBe(true)
      expect(entry.text.length).toBeGreaterThan(0)
    }
    // 零时长区间无法提供时间，所有切片都落在同一个时刻。
    expect(out.every(entry => entry.startSec === 5 && entry.endSec === 5)).toBe(true)
  })
})

describe('applyWheels: negative lift with gamma above one', () => {
  it('keeps every channel finite and inside 0..1', () => {
    const color = [0.2, 0.5, 0.8] as const
    const wheels = {
      lift: { offset: -1, range: 1 },
      gamma: { offset: 1, range: 1 },
      gain: { offset: 0, range: 1 },
    }
    const out = applyWheels(color, wheels)
    expect(out).toHaveLength(3)
    for (const channel of out) {
      expect(Number.isNaN(channel)).toBe(false)
      expect(isUnitInterval(channel)).toBe(true)
    }
  })

  it('still brightens with ordinary parameters', () => {
    const color = [0.25, 0.5, 0.75] as const
    const out = applyWheels(color, {
      lift: { offset: 0 },
      gamma: { offset: 0 },
      gain: { offset: 1, range: 1 },
    })
    expect(out[0]).toBeGreaterThan(color[0])
    expect(out[1]).toBeGreaterThan(color[1])
    expect(out[2]).toBeGreaterThan(color[2])
    for (const channel of out) expect(isUnitInterval(channel)).toBe(true)
  })
})

describe('batches: invalid sizes fall back or clamp', () => {
  const items = [1, 2, 3, 4, 5]

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['zero', 0],
    ['negative', -5],
  ])('size %s still yields legal non-empty batches that lose nothing', (_label, size) => {
    const groups = batches(items, size)
    expect(groups.length).toBeGreaterThan(0)
    for (const group of groups) expect(group.length).toBeGreaterThan(0)
    expect(groups.flat()).toEqual(items)
  })

  it('zero and negative sizes clamp to one item per batch', () => {
    expect(batches(items, 0).map(group => group.length)).toEqual([1, 1, 1, 1, 1])
    expect(batches(items, -5).map(group => group.length)).toEqual([1, 1, 1, 1, 1])
  })
})

describe('estimateProgress: NaN inputs', () => {
  it('returns finite numbers with a bounded percent and a null or finite ETA', () => {
    const estimate = estimateProgress(Number.NaN, Number.NaN, Number.NaN)
    expect(Number.isFinite(estimate.done)).toBe(true)
    expect(Number.isFinite(estimate.total)).toBe(true)
    expect(Number.isFinite(estimate.percent)).toBe(true)
    expect(estimate.percent).toBeGreaterThanOrEqual(0)
    expect(estimate.percent).toBeLessThanOrEqual(100)
    expect(estimate.etaSec === null || Number.isFinite(estimate.etaSec)).toBe(true)
    expect(estimate.total).toBeGreaterThan(0)
  })

  it('treats a NaN elapsed time as no sample', () => {
    const estimate = estimateProgress(5, 10, Number.NaN)
    expect(estimate.percent).toBe(50)
    expect(estimate.etaSec).toBeNull()
  })
})

describe('addComment: reproducible and unique ids', () => {
  const now = '2026-12-01T00:00:00.000Z'

  it('produces the same id for the same input when now is fixed', () => {
    const first = addComment([], { timeSec: 1, text: '第一条' }, now)
    const second = addComment([], { timeSec: 1, text: '第一条' }, now)
    expect(first[0]?.id).toBe(second[0]?.id)
    expect(first[0]?.createdAt).toBe(now)
  })

  it('does not reuse an id after deleting a middle comment', () => {
    let comments: ReviewComment[] = []
    comments = addComment(comments, { timeSec: 0, text: 'a' }, now)
    comments = addComment(comments, { timeSec: 1, text: 'b' }, now)
    comments = addComment(comments, { timeSec: 2, text: 'c' }, now)
    const idsBefore = comments.map(comment => comment.id)
    expect(new Set(idsBefore).size).toBe(3)

    // 删掉中间一条：剩余 ids 是首尾两条，新增时序列号必须跳过仍占用的 id。
    const kept = comments.filter(comment => comment.id !== idsBefore[1])
    const after = addComment(kept, { timeSec: 3, text: 'd' }, now)
    const idsAfter = after.map(comment => comment.id)
    expect(new Set(idsAfter).size).toBe(idsAfter.length)
    expect(idsAfter).not.toContain(idsBefore[1])
  })
})

describe('sampleCurve: invalid sample counts', () => {
  const curve = easing('cubic-out')

  it.each([
    ['zero', 0],
    ['NaN', Number.NaN],
    ['negative', -5],
  ])('samples %s yields at least two finite values', (_label, samples) => {
    const out = sampleCurve(curve, samples)
    expect(out.length).toBeGreaterThanOrEqual(2)
    for (const value of out) expect(Number.isFinite(value)).toBe(true)
  })

  it('anchors the endpoints', () => {
    const out = sampleCurve(curve, 0)
    expect(out).toEqual([curve(0), curve(1)])
  })
})
