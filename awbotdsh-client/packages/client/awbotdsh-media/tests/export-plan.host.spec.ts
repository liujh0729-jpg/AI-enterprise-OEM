import { describe, expect, it } from 'vitest'
import type { RemakeTimelineItem } from '../src/contract/remake.ts'
import {
  addComment, estimateProgress, formatProgress, planSegments, setCommentStatus, summarizeComments, summarizePlan,
  type ReviewComment,
} from '../src/studio/export/plan.ts'

const items: RemakeTimelineItem[] = [
  { id: 'a', kind: 'video', startSec: 0, durationSec: 2, file: 'clips/1.mp4' },
  { id: 'b', kind: 'video', startSec: 2, durationSec: 3, file: 'clips/1.mp4', sourceStartSec: 2 },
  { id: 'c', kind: 'subtitle', startSec: 0.5, durationSec: 1, file: '', text: '字幕' },
  { id: 'd', kind: 'video', startSec: 5, durationSec: 2, file: 'clips/2.mp4' },
]

describe('export segment plan', () => {
  it('merges contiguous same-source items and skips text-only ones', () => {
    const plan = planSegments(items)
    expect(plan.map(entry => [entry.file, entry.startSec, entry.durationSec])).toEqual([
      ['clips/1.mp4', 0, 5],
      ['clips/2.mp4', 5, 2],
    ])
  })

  it('marks unchanged sources as passthrough segments', () => {
    const plan = planSegments(items, new Set(['clips/1.mp4']))
    expect(plan.map(entry => entry.passthrough)).toEqual([true, false])
    const summary = summarizePlan(plan)
    expect(summary.segments).toBe(2)
    expect(summary.passthrough).toBe(1)
    expect(summary.passthroughRatio).toBeCloseTo(5 / 7, 3)
  })

  it('does not merge across a gap', () => {
    const plan = planSegments([
      { id: 'x', kind: 'video', startSec: 0, durationSec: 1, file: 'clips/1.mp4' },
      { id: 'y', kind: 'video', startSec: 2, durationSec: 1, file: 'clips/1.mp4' },
    ])
    expect(plan).toHaveLength(2)
  })
})

describe('progress estimate', () => {
  it('withholds an ETA until there is a useful sample', () => {
    expect(estimateProgress(0, 100, 0.2)).toEqual({ done: 0, total: 100, percent: 0, etaSec: null, fps: null })
  })

  it('estimates remaining time from the encoded rate', () => {
    const estimate = estimateProgress(50, 100, 5)
    expect(estimate.percent).toBe(50)
    expect(estimate.fps).toBe(10)
    expect(estimate.etaSec).toBe(5)
    expect(formatProgress(estimate)).toBe('50% · 剩余 5 秒 · 10 帧/秒')
  })

  it('clamps counters', () => {
    expect(estimateProgress(200, 100, 10).percent).toBe(100)
    expect(estimateProgress(-5, 100, 10).done).toBe(0)
  })
})

describe('review comments', () => {
  const base: ReviewComment[] = []

  it('adds trimmed comments and rejects empty ones', () => {
    const list = addComment(base, { timeSec: 2, shotIndex: 1, text: '  这一镜太暗  ' }, '2026-12-14T00:00:00.000Z')
    expect(list[0]).toMatchObject({ timeSec: 2, shotIndex: 1, text: '这一镜太暗', status: 'open' })
    expect(() => addComment(base, { timeSec: 0, text: '   ' })).toThrow(/不能为空/)
  })

  it('updates status and summarizes in time order', () => {
    let list = addComment(base, { timeSec: 5, text: '后' })
    list = addComment(list, { timeSec: 1, text: '前' })
    list = setCommentStatus(list, list[1]?.id ?? '', 'resolved')
    const summary = summarizeComments(list)
    expect(summary.items.map(comment => comment.text)).toEqual(['前', '后'])
    expect(summary.counts).toEqual({ open: 1, resolved: 1, wontfix: 0 })
  })
})
