import { describe, expect, it } from 'vitest'
import type { RemakeSpeechLine } from '../src/contract/remake.ts'
import { assembleShots, paceLabels, shotsFromCuts, speechByShot } from '../src/studio/remake/replication.ts'
import { CHARS_PER_SECOND, fitLine, speakableSeconds, speechRateFor, subtitleItems, timelineDuration, videoItems } from '../src/studio/remake/retarget.ts'

describe('replication: shot bounds from scene cuts', () => {
  it('dedupes, sorts and drops cuts that are too close', () => {
    const shots = shotsFromCuts([{ timeSec: 3 }, { timeSec: 1 }, { timeSec: 3.05 }, { timeSec: 1.1 }, { timeSec: 0 }], 10)
    expect(shots.map(shot => shot.startSec)).toEqual([0, 1, 3])
    expect(shots.at(-1)).toEqual({ startSec: 3, endSec: 10 })
  })

  it('ignores cuts outside the clip and keeps a single shot for none', () => {
    expect(shotsFromCuts([], 6)).toEqual([{ startSec: 0, endSec: 6 }])
    expect(shotsFromCuts([{ timeSec: 6.2 }, { timeSec: -1 }], 6)).toEqual([{ startSec: 0, endSec: 6 }])
  })

  it('labels pace relative to the median shot length', () => {
    const shots = [{ startSec: 0, endSec: 0.5 }, { startSec: 0.5, endSec: 2 }, { startSec: 2, endSec: 3.5 }, { startSec: 3.5, endSec: 8 }]
    const labels = paceLabels(shots)
    // 较低中位数是 1.5 秒：0.5 秒快，1.5 与 2 秒正常，4.5 秒慢。
    expect(labels).toEqual(['fast', 'mid', 'mid', 'slow'])
  })
})

describe('replication: speech mapping', () => {
  const speech: RemakeSpeechLine[] = [
    { startSec: 0.2, endSec: 1.4, speaker: 's1', text: '第一句' },
    { startSec: 2.2, endSec: 3.6, speaker: 's1', text: '第二句' },
    { startSec: 5.1, endSec: 5.4, speaker: 's2', text: '第三句' },
  ]

  it('assigns each line to the shot containing its midpoint', () => {
    expect(speechByShot(speech, [{ startSec: 0, endSec: 2 }, { startSec: 2, endSec: 5 }, { startSec: 5, endSec: 6 }]))
      .toEqual(['第一句', '第二句', '第三句'])
  })

  it('falls back to the last shot for out-of-range lines', () => {
    expect(speechByShot(speech, [{ startSec: 0, endSec: 1 }])[0]).toBe('第一句 第二句 第三句')
  })

  it('assembles normalized shots', () => {
    const shots = assembleShots([{ startSec: 0, endSec: 2 }], ['台词'], [1.7], ['画面'], 'scene-detect')
    expect(shots[0]).toMatchObject({ index: 1, motion: 1, caption: '台词', boundary: 'scene-detect' })
  })
})

describe('retarget: length fitting', () => {
  it('keeps short lines and trims long ones to the length budget', () => {
    expect(fitLine('短句。', 5)).toBe('短句。')
    const long = '这是一句非常长的台词，'.repeat(5)
    const fitted = fitLine(long, 2)
    expect(fitted.length).toBeLessThanOrEqual(Math.round(2 * CHARS_PER_SECOND))
    // 标点接近预算末尾时在标点处断开。
    const withStop = fitLine('第一句话比较长一些。接着再来很多很多字', 3)
    expect(withStop).toBe('第一句话比较长一些。')
  })
  it('computes a bounded speech rate and rejects extreme overflow', () => {
    expect(speechRateFor(2, 4)).toBe(1)
    expect(speechRateFor(2.2, 2)).toBeCloseTo(1.1)
    expect(speechRateFor(4, 2)).toBeNull()
  })

  it('reserves a little headroom per shot', () => {
    expect(speakableSeconds({ startSec: 1, endSec: 3 })).toBeCloseTo(1.8)
    expect(speakableSeconds({ startSec: 1, endSec: 1.1 })).toBe(0.5)
  })
})

describe('retarget: timeline items', () => {
  it('splits subtitles into balanced lines', () => {
    const items = subtitleItems('k', 1, 2, 4, '一二三四五六七八九十一二三四五六七八九十')
    expect(items.length).toBe(2)
    expect(items[0]).toMatchObject({ kind: 'subtitle', startSec: 2, durationSec: 2 })
    expect(items[1]?.startSec).toBe(4)
  })

  it('emits video items only for generated clips', () => {
    const entries = [
      { shotIndex: 1, startSec: 0, durationSec: 2, camera: '', subject: '', action: '', dialogue: '', prompt: '', anchorAssetIds: [] },
      { shotIndex: 2, startSec: 2, durationSec: 3, camera: '', subject: '', action: '', dialogue: '', prompt: '', anchorAssetIds: [] },
    ]
    const items = videoItems(entries, new Map([[2, 'clips/2.mp4']]))
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'video', shotIndex: 2, startSec: 2 })
  })

  it('computes the timeline duration from item ends', () => {
    expect(timelineDuration([
      { id: 'a', kind: 'video', startSec: 0, durationSec: 2, file: '' },
      { id: 'b', kind: 'speech', startSec: 1.5, durationSec: 3, file: '' },
    ])).toBe(4.5)
  })
})
