/** 测量管线的纯函数：灰帧解析、帧差、边界检测、镜头表与统计。 */
import { describe, expect, it } from 'vitest'
import {
  GREY_HEIGHT, GREY_WIDTH,
  buildShots, detectBoundaries, escapeFilterOptionPath, frameChanges, frameMoments,
  median, near, parseSceneMetadata, percentile, splitGreyFrames,
} from '../src/reverse/measure.ts'

/** 一帧恒定灰度。 */
function flat (value: number): Uint8Array { return new Uint8Array(GREY_WIDTH * GREY_HEIGHT).fill(value) }

describe('measure helpers', () => {
  it('escapes filter-option paths, including the Windows drive colon', () => {
    expect(escapeFilterOptionPath('E:/tmp/a b.txt')).toBe("'E\\:/tmp/a b.txt'")
  })

  it('parses scene metadata from one line per frame and skips lines missing either number', () => {
    // ffmpeg 的 metadata=print 把时间与分数打在同一行：`frame:… pts:… pts_time:0.5 … lavfi.scene_score=0.42`。
    const text = [
      'frame:0    pts:0       pts_time:0    lavfi.scene_score=0.000000',
      'frame:1    pts:15      pts_time:0.5  lavfi.scene_score=0.42',
      'lavfi.scene_score=0.99',
      'garbage line',
    ].join('\n')
    expect(parseSceneMetadata(text)).toEqual([{ time: 0, score: 0 }, { time: 0.5, score: 0.42 }])
  })

  it('computes frame moments and mean absolute change', () => {
    expect(frameMoments(new Uint8Array([0, 2]))).toEqual({ mean: 1, std: 1 })
    const changes = frameChanges([flat(10), flat(30), flat(30)])
    expect(changes[0]).toBe(0)
    expect(changes[1]).toBe(20)
    expect(changes[2]).toBe(0)
  })

  it('splits raw grey bytes into whole frames and drops a partial tail', () => {
    const raw = new Uint8Array(GREY_WIDTH * GREY_HEIGHT * 2 + 5)
    expect(splitGreyFrames(raw)).toHaveLength(2)
  })

  it('finds a hard cut at a scene-score spike and builds the shot table', () => {
    const frames = Array.from({ length: 20 }, (_, index) => ({ time: index / 30, score: index === 10 ? 0.9 : 0.02, mean: 0, std: 0 }))
    const boundaries = detectBoundaries({ frames, changes: frames.map(() => 1), fps: 30, duration: 20 / 30 })
    expect(boundaries.map(b => Math.round(b.time * 30))).toContain(10)
    expect(boundaries.find(b => Math.round(b.time * 30) === 10)?.kind).toBe('cut')
    const shots = buildShots(boundaries, 20 / 30)
    expect(shots.length).toBeGreaterThanOrEqual(2)
    expect(shots[0]?.start).toBe(0)
    expect(shots[0]?.transition).toBe('start')
    expect(shots.at(-1)?.end).toBeCloseTo(20 / 30, 5)
  })

  it('returns no boundaries for an empty frame list', () => {
    expect(detectBoundaries({ frames: [], changes: [], fps: 30, duration: 1 })).toEqual([])
    expect(buildShots([], 5)).toEqual([{ index: 1, start: 0, end: 5, transition: 'start' }])
  })

  it('computes statistics on unsorted input', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(median([])).toBe(0)
    expect(percentile([1, 2, 3, 4], 50)).toBe(2)
    expect(near([1, 5, 9], 4.9, 0.2)).toBe(true)
    expect(near([1, 5, 9], 7, 0.2)).toBe(false)
  })
})
