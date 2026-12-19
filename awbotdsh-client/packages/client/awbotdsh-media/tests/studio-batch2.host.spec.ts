import { describe, expect, it } from 'vitest'
import type { CaptionCue } from '../src/studio/captions/qc.ts'
import { batches, parseTranslations, translateCaptions, translatePrompt } from '../src/studio/captions/translate.ts'
import { autoMulticam, cutsToTimeline } from '../src/studio/multicam/auto-edit.ts'

const cue = (id: string, startSec: number, endSec: number, text: string): CaptionCue => ({ id, startSec, endSec, text })

describe('caption translation workflow', () => {
  it('batches by size', () => {
    expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(batches([], 2)).toEqual([])
    expect(batches([1, 2], 0)).toEqual([[1], [2]])
  })

  it('builds a numbered prompt naming the target language', () => {
    const prompt = translatePrompt(['你好', '世界'], 'en')
    expect(prompt).toContain('English')
    expect(prompt).toContain('1. 你好')
    expect(prompt).toContain('2. 世界')
  })

  it('parses numbered replies, backfilling missing lines with the original', () => {
    const originals = ['第一句', '第二句', '第三句']
    const reply = '1. First\n3. Third\n99. Extra'
    expect(parseTranslations(reply, originals)).toEqual(['First', '第二句', 'Third'])
    expect(parseTranslations('1、一\n2: 二\n2) 重复', ['a', 'b'])).toEqual(['一', '二'])
  })

  it('translates in batches then resegments to the target language length', async () => {
    const cues = [
      cue('a', 0, 1, '短'),
      cue('b', 1, 2, '短'),
      cue('c', 2, 3, '短'),
    ]
    const calls: string[] = []
    // 德语更长：模拟每条都膨胀，重分段应把它们拆开或借时间。
    const result = await translateCaptions(cues, 'de', async (prompt) => {
      calls.push(prompt)
      return prompt.split('\n').filter(line => /^\d+\. /u.test(line)).map(line => `${line} 非常长的德文翻译内容补充`).join('\n')
    }, { maxCharsPerLine: 12 })
    expect(calls).toHaveLength(1)
    expect(result.cues.map(item => item.text).join('')).toContain('德文')
    // 文本变长后 QC 仍有问题时必须如实返回。
    expect(Array.isArray(result.issues)).toBe(true)
  })
})

describe('multicam auto edit', () => {
  const angles = [
    { id: 'cam-a', startSec: 0, durationSec: 10 },
    { id: 'cam-b', startSec: 0, durationSec: 10 },
    { id: 'cam-c', startSec: 0, durationSec: 10 },
  ]

  it('switches cameras with the speaker and covers the whole timeline', () => {
    const cuts = autoMulticam(angles, [
      { startSec: 0, endSec: 3, speaker: 1 },
      { startSec: 3, endSec: 6, speaker: 2 },
      { startSec: 6, endSec: 10, speaker: 1 },
    ], 10)
    expect(cuts[0]?.startSec).toBe(0)
    expect(cuts.at(-1)?.endSec).toBe(10)
    expect(cuts.filter(cut => cut.speaker === 2)[0]?.angleId).toBe('cam-b')
    for (let index = 1; index < cuts.length; index += 1) {
      expect(cuts[index]?.startSec).toBeCloseTo(cuts[index - 1]?.endSec ?? NaN)
      expect(cuts[index]?.angleId).not.toBe(cuts[index - 1]?.angleId)
    }
  })

  it('honors preferred angles and merges short cuts', () => {
    const cuts = autoMulticam(angles, [
      { startSec: 0, endSec: 2, speaker: 1 },
      { startSec: 2, endSec: 2.2, speaker: 2 },
      { startSec: 2.2, endSec: 6, speaker: 1 },
    ], 6, { preferredAngle: { 1: 'cam-c', 2: 'cam-a' }, minShotSec: 0.8 })
    // 0.2 秒的第二人镜头被并入邻居。
    expect(cuts.every(cut => cut.endSec - cut.startSec >= 0.8 || cuts.length === 1)).toBe(true)
    expect(cuts[0]?.angleId).toBe('cam-c')
  })

  it('returns nothing without angles and converts cuts to timeline items', () => {
    expect(autoMulticam([], [], 5)).toEqual([])
    const items = cutsToTimeline([
      { angleId: 'cam-a', startSec: 0, endSec: 2, speaker: 1 },
      { angleId: 'cam-missing', startSec: 2, endSec: 3, speaker: 2 },
    ], id => (id === 'cam-a' ? 'clips/a.mp4' : ''))
    expect(items).toEqual([{ id: 'cam-1', kind: 'video', startSec: 0, durationSec: 2, file: 'clips/a.mp4', sourceStartSec: 0 }])
  })

  it('tolerates overlapping speaker spans', () => {
    const cuts = autoMulticam(angles, [
      { startSec: 0, endSec: 4, speaker: 1 },
      { startSec: 2, endSec: 6, speaker: 2 },
    ], 6)
    expect(cuts.at(-1)?.endSec).toBe(6)
    for (let index = 1; index < cuts.length; index += 1) {
      expect(cuts[index]?.startSec).toBeGreaterThanOrEqual(cuts[index - 1]?.endSec ?? 0)
    }
  })
})
