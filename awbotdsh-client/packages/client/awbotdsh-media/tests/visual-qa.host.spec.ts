import { describe, expect, it } from 'vitest'
import { detectVisualIssues, isTalkingHead } from '../src/pipeline/visual-qa.ts'

const normal = { luma: 120, stddev: 40 }

describe('画面问题检测', () => {
  it('连续黑帧合并成一段并换算成秒', () => {
    const frames = [normal, { luma: 5, stddev: 1 }, { luma: 5, stddev: 1 }, { luma: 5, stddev: 1 }, { luma: 5, stddev: 1 }, normal]
    const issues = detectVisualIssues(frames, 30, { minSec: 0.1 })
    const black = issues.find(issue => issue.kind === 'black')
    expect(black).toMatchObject({ startSec: 0.033, endSec: 0.167 })
  })

  it('太短的段被忽略', () => {
    const frames = [normal, { luma: 5, stddev: 1 }, normal]
    expect(detectVisualIssues(frames, 30, { minSec: 1 }).some(issue => issue.kind === 'black')).toBe(false)
  })

  it('过曝、低对比与静止分别识别', () => {
    const frames = Array.from({ length: 30 }, () => ({ luma: 240, stddev: 5 }))
    const kinds = new Set(detectVisualIssues(frames, 30, { minSec: 0.5 }).map(issue => issue.kind))
    expect(kinds.has('too-bright')).toBe(true)
    const flat = Array.from({ length: 30 }, () => ({ luma: 128, stddev: 2 }))
    expect(detectVisualIssues(flat, 30, { minSec: 0.5 }).some(issue => issue.kind === 'low-contrast')).toBe(true)
    expect(detectVisualIssues(frames, 30, { minSec: 0.5 }).some(issue => issue.kind === 'static')).toBe(true)
  })

  it('正常画面没有问题', () => {
    const frames = Array.from({ length: 20 }, (_, index) => ({ luma: 100 + (index % 7) * 10, stddev: 40 + (index % 5) }))
    expect(detectVisualIssues(frames, 30)).toEqual([])
  })

  it('结果按时间排序', () => {
    const frames = [{ luma: 250, stddev: 3 }, { luma: 250, stddev: 3 }, { luma: 10, stddev: 30 }, { luma: 10, stddev: 30 }]
    const starts = detectVisualIssues(frames, 30, { minSec: 0 }).map(issue => issue.startSec)
    expect(starts).toEqual([...starts].sort((a, b) => a - b))
  })
})

describe('讲者画面判断', () => {
  it('人脸帧占比达到阈值才算讲者画面', () => {
    expect(isTalkingHead([0.05, 0.06, 0.04, 0.01])).toBe(true)
    expect(isTalkingHead([0.05, 0.01, 0.01, 0.01])).toBe(false)
    expect(isTalkingHead([])).toBe(false)
    expect(isTalkingHead([0.01, 0.01], 0.02, 0.5)).toBe(false)
  })
})
