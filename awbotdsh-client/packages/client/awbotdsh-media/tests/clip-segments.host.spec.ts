import { describe, expect, it } from 'vitest'
import { buildClipDocument, normalizeClips, pickForDuration, totalClipSeconds, validateClipDocument } from '../src/pipeline/clip-segments.js'

describe('高光片段 document', () => {
  it('归一化：排序、去重叠、过滤过短、重新编号', () => {
    const clips = normalizeClips([
      { start: 10, end: 14, score: 0.5, description: '  A  ' },
      { start: 12, end: 18, score: 0.9, description: 'B' },
      { start: 1, end: 1.5, score: 0.9 },
      { start: 0, end: 3, score: 0.7 },
    ])
    // 10–14 与 12–18 重叠：保留高分区间并吸收成 10–18。
    expect(clips.map(clip => [clip.start, clip.end])).toEqual([[0, 3], [10, 18]])
    expect(clips[1]?.score).toBe(0.9)
    expect(clips[0]?.clipId).toBe(0)
    expect(clips[0]?.description).toBe('')
    expect(clips.map(clip => clip.clipId)).toEqual([0, 1])
  })

  it('maxClips 只保留最高分再按时间排序', () => {
    const clips = normalizeClips([
      { start: 0, end: 3, score: 0.1 },
      { start: 5, end: 8, score: 0.9 },
      { start: 10, end: 13, score: 0.5 },
    ], { maxClips: 2 })
    expect(clips.map(clip => clip.start)).toEqual([5, 10])
  })

  it('文档构建与校验', () => {
    const clips = normalizeClips([{ start: 1, end: 5, score: 0.8 }])
    const doc = buildClipDocument('raw/a.mp4', 20, clips, 'scoring')
    expect(validateClipDocument(doc)).toEqual([])
    expect(totalClipSeconds(clips)).toBe(4)
    expect(validateClipDocument({ ...doc, sourceVideo: '' }).some(item => item.includes('sourceVideo'))).toBe(true)
    expect(validateClipDocument({ ...doc, totalDurationSec: 2 }).some(item => item.includes('超出素材时长'))).toBe(true)
  })

  it('按目标时长挑高分片段，最后一刀可截断', () => {
    const clips = normalizeClips([
      { start: 0, end: 6, score: 0.9 },
      { start: 10, end: 16, score: 0.5 },
      { start: 20, end: 30, score: 0.7 },
    ])
    const picked = pickForDuration(clips, 8)
    const total = picked.reduce((sum, clip) => sum + clip.durationSec, 0)
    expect(total).toBeCloseTo(8)
  })
})
