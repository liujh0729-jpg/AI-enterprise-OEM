/** 完成度统计：留白/平坦/用色/静止与声音频段都是纯数值，不掺判断。 */
import { describe, expect, it } from 'vitest'
import { aggregatePictureFinish, pictureStats, soundFinish, type RgbFrame } from '../src/reverse/finish.ts'

/** 一帧纯色 RGB。 */
function solid (width: number, height: number, rgb: [number, number, number]): RgbFrame {
  const data = new Uint8Array(width * height * 3)
  for (let i = 0; i < width * height; i += 1) data.set(rgb, i * 3)
  return { width, height, data }
}

describe('pictureStats', () => {
  it('counts a black frame as fully shaded with one colour', () => {
    const stats = pictureStats(solid(8, 8, [0, 0, 0]))
    expect(stats.shaded).toBe(1)
    expect(stats.colors).toBe(1)
    expect(stats.flat).toBeGreaterThan(0.8)
  })

  it('counts a colourful frame with many distinct colours', () => {
    const width = 16
    const height = 16
    const data = new Uint8Array(width * height * 3)
    for (let i = 0; i < width * height; i += 1) {
      data[i * 3] = (i * 13) % 256
      data[i * 3 + 1] = (i * 7) % 256
      data[i * 3 + 2] = (i * 3) % 256
    }
    const stats = pictureStats({ width, height, data })
    expect(stats.colors).toBeGreaterThan(20)
    expect(stats.shaded).toBeLessThan(1)
  })
})

describe('aggregatePictureFinish', () => {
  it('reports a still share when consecutive frames are identical', () => {
    const frame = solid(8, 8, [120, 60, 30])
    const finish = aggregatePictureFinish([frame, frame, frame])
    expect(finish.stillShare).toBe(1)
    expect(finish.colorCount).toBe(1)
  })

  it('has no still share with a single frame', () => {
    expect(aggregatePictureFinish([solid(4, 4, [10, 10, 10])]).stillShare).toBe(0)
  })

  it('returns zeros for no frames', () => {
    expect(aggregatePictureFinish([])).toEqual({ shadedShare: 0, flatShare: 0, colorCount: 0, stillShare: 0 })
  })
})

describe('soundFinish', () => {
  /** 一段正弦。 */
  function tone (frequency: number, rate = 48_000, seconds = 0.25): Float32Array {
    const out = new Float32Array(Math.round(rate * seconds))
    for (let i = 0; i < out.length; i += 1) out[i] = Math.sin((2 * Math.PI * frequency * i) / rate)
    return out
  }

  it('puts a low tone mostly in the low band and a high tone in the high band', () => {
    const low = soundFinish(tone(100)).bands
    const high = soundFinish(tone(6_000)).bands
    expect(low[0]).toBeGreaterThan(low[2])
    expect(high[2]).toBeGreaterThan(high[0])
  })

  it('reports mono width as null and a truly wide stereo signal as positive', () => {
    const left = tone(440)
    expect(soundFinish(left).sideToMidDb).toBeNull()
    // 左右完全反相：mid 为 0、side 最大，宽度应明显为正。
    const right = new Float32Array(left.length)
    for (let i = 0; i < left.length; i += 1) right[i] = -(left[i] ?? 0)
    const wide = soundFinish(left, right)
    expect(typeof wide.sideToMidDb).toBe('number')
    expect(wide.sideToMidDb).toBeGreaterThan(0)
  })

  it('reports a crest factor for a full-scale signal', () => {
    expect(soundFinish(tone(440)).crestDb).toBeGreaterThan(2)
  })
})
