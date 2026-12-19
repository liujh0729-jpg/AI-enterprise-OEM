import { describe, expect, it } from 'vitest'
import {
  alignScores,
  checkPacing,
  durationProfile,
  mergeOverlaps,
  selectByScore,
  slideshowRisk,
  snapToCues,
  toSeconds,
  toSrtTime,
} from '../src/pipeline/quality-guard.ts'

const CUES = [
  { start: 0, end: 4.2 },
  { start: 4.2, end: 9.8 },
  { start: 9.8, end: 15.5 },
]

describe('时长档位', () => {
  it('短素材与长播客用不同档位', () => {
    expect(durationProfile(30)).toMatchObject({ minClipSec: 3, maxClipSec: 15 })
    expect(durationProfile(300)).toMatchObject({ minClipSec: 10 })
    expect(durationProfile(1800)).toMatchObject({ minClipSec: 20 })
    expect(durationProfile(7200)).toMatchObject({ minClipSec: 30 })
    expect(durationProfile(7200).promptHint).toContain('长素材')
  })

  it('非法时长按 0 处理', () => {
    expect(durationProfile(Number.NaN).minClipSec).toBe(3)
  })
})

describe('时间码', () => {
  it('秒与 SRT 时间码互转', () => {
    expect(toSrtTime(3723.456)).toBe('01:02:03,456')
    expect(toSeconds('01:02:03,456')).toBeCloseTo(3723.456, 3)
    expect(() => toSeconds('bad')).toThrow(/无效时间码/u)
  })
})

describe('区间整理', () => {
  it('对齐到最近的 cue 边界', () => {
    expect(snapToCues({ start: 0.5, end: 9.5 }, CUES, { minSec: 2, maxSec: 30 })).toEqual({ start: 0, end: 9.8 })
  })

  it('过短或空 cue 时返回 null', () => {
    expect(snapToCues({ start: 4.3, end: 4.4 }, CUES, { minSec: 2, maxSec: 30 })).toBeNull()
    expect(snapToCues({ start: 0, end: 5 }, [], { minSec: 1, maxSec: 10 })).toBeNull()
  })

  it('超长区间被夹到上限', () => {
    expect(snapToCues({ start: 0, end: 15 }, CUES, { minSec: 2, maxSec: 5 })).toEqual({ start: 0, end: 5 })
  })

  it('重叠区间合并并保留最高分', () => {
    const merged = mergeOverlaps([
      { start: 0, end: 5, score: 0.4 },
      { start: 4, end: 9, score: 0.9 },
      { start: 20, end: 25, score: 0.5 },
    ])
    expect(merged).toEqual([
      { start: 0, end: 9, score: 0.9 },
      { start: 20, end: 25, score: 0.5 },
    ])
  })

  it('全部重叠时合成一条', () => {
    expect(mergeOverlaps([{ start: 0, end: 8 }, { start: 2, end: 9 }, { start: 5, end: 12 }])).toHaveLength(1)
  })
})

describe('评分筛选', () => {
  it('阈值以上全留，超过上限截断', () => {
    const clips = [0.9, 0.8, 0.7, 0.3].map((score, index) => ({ start: index, end: index + 1, score }))
    expect(selectByScore(clips, { threshold: 0.5, maxClips: 2 })).toHaveLength(2)
  })

  it('不足 minKeep 时按分补齐', () => {
    const clips = [0.2, 0.1].map((score, index) => ({ start: index, end: index + 1, score }))
    expect(selectByScore(clips, { threshold: 0.5, minKeep: 2 })).toHaveLength(2)
  })

  it('评分缺失时按大纲对齐不丢条目', () => {
    expect(alignScores([0.8], 3)).toEqual([0.8, null, null])
    expect(alignScores([0.8, 0.6, 0.4], 2)).toEqual([0.8, 0.6])
  })
})

describe('PPT 化风险', () => {
  it('丰富的分镜判定 strong', () => {
    const scenes = [
      { layout: 'hero', motion: 'slam', shots: 3 },
      { layout: 'stat', motion: 'count', shots: 2 },
      { layout: 'chart', motion: 'draw', shots: 4 },
    ]
    const risk = slideshowRisk(scenes, { shotIntent: '每镜提供新信息' })
    expect(risk.verdict).toBe('strong')
    expect(Object.keys(risk.dimensions)).toHaveLength(6)
  })

  it('纯文字、无运动、无结构时判定 fail', () => {
    const scenes = Array.from({ length: 6 }, () => ({ layout: 'title', textOnly: true, cinematic: true }))
    const risk = slideshowRisk(scenes)
    expect(risk.verdict).toBe('fail')
    expect(risk.score).toBeGreaterThanOrEqual(4)
  })

  it('空场景直接 fail', () => {
    expect(slideshowRisk([])).toMatchObject({ score: 5, verdict: 'fail' })
  })
})

describe('节奏对齐', () => {
  it('返回没有匹配步骤的旁白 cue', () => {
    const steps = [{ at: 10 }, { at: 20.5 }, { at: 40 }]
    const missing = checkPacing(steps, { sceneStart: 0, sceneEnd: 30, narrationCues: [10, 21, 25], tolerance: 1 })
    expect(missing).toEqual([25])
  })

  it('容差内全部匹配时返回空数组', () => {
    expect(checkPacing([{ at: 5 }], { sceneStart: 0, sceneEnd: 10, narrationCues: [5.5], tolerance: 1 })).toEqual([])
  })
})
