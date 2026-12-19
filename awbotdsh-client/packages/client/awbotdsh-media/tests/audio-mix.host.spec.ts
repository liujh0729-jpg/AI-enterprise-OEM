import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DUCKING, DEFAULT_LOUDNESS, detectBeats, duckingEnvelope, gainAt, loudnormFilter, parseLoudnormOutput,
} from '../src/studio/audio/mix.ts'

describe('ducking envelope', () => {
  it('returns unity without dialogue or when disabled', () => {
    expect(duckingEnvelope([])).toEqual([{ timeSec: 0, gain: 1 }])
    expect(duckingEnvelope([{ startSec: 1, endSec: 2 }], { ...DEFAULT_DUCKING, enabled: false })).toEqual([{ timeSec: 0, gain: 1 }])
  })

  it('dips before speech, holds, and recovers after release', () => {
    const points = duckingEnvelope([{ startSec: 2, endSec: 3 }], { enabled: true, amountDb: 12, attackMs: 300, releaseMs: 500 })
    // 1.7s 开始下降，2s 到谷底，3s 保持，3.5s 恢复。
    expect(points.map(point => point.timeSec)).toEqual([1.7, 2, 3, 3.5])
    const floor = 10 ** (-12 / 20)
    expect(points[1]?.gain).toBeCloseTo(floor)
    expect(gainAt(points, 0)).toBe(1)
    expect(gainAt(points, 2.5)).toBeCloseTo(floor)
    expect(gainAt(points, 3.25)).toBeGreaterThan(floor)
    expect(gainAt(points, 4)).toBe(1)
  })

  it('merges overlapping dialogue spans', () => {
    const config = { ...DEFAULT_DUCKING, attackMs: 0, releaseMs: 0 }
    const points = duckingEnvelope([{ startSec: 1, endSec: 2 }, { startSec: 1.5, endSec: 3 }], config)
    expect(points).toEqual([
      { timeSec: 1, gain: 1 },
      { timeSec: 1, gain: 10 ** (-12 / 20) },
      { timeSec: 3, gain: 10 ** (-12 / 20) },
      { timeSec: 3, gain: 1 },
    ])
  })

  it('rejects a negative depth', () => {
    expect(() => duckingEnvelope([{ startSec: 0, endSec: 1 }], { ...DEFAULT_DUCKING, amountDb: -3 })).toThrow(/非负数/)
  })
})

describe('beat detection', () => {
  it('finds peaks at a steady tempo', () => {
    // 0.5 秒一拍的脉冲包络（120 BPM），每样本 0.05 秒。
    const envelope = Array.from({ length: 80 }, (_value, index) => (index % 10 === 0 ? 1 : 0.1))
    const result = detectBeats(envelope, 0.05)
    expect(result.beats.length).toBeGreaterThanOrEqual(6)
    expect(result.bpm).toBeCloseTo(120, 0)
  })

  it('handles empty input', () => {
    expect(detectBeats([], 0.05)).toEqual({ beats: [], bpm: 0 })
  })
})

describe('loudness normalization', () => {
  it('builds the measure and the normalize pass', () => {
    expect(loudnormFilter(DEFAULT_LOUDNESS)).toBe('loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json')
    const second = loudnormFilter(DEFAULT_LOUDNESS, {
      input_i: -22.345, input_tp: -2.341, input_lra: 6.19, input_thresh: -32.1, target_offset: 0.012,
    })
    expect(second).toContain('measured_I=-22.3')
    expect(second).toContain('linear=true')
    expect(second).not.toContain('print_format=json')
  })

  it('parses the first-pass JSON from stderr', () => {
    const stderr = '[loudnorm @ 0x1] { "input_i" : "-22.34", "input_tp" : "-2.34", "input_lra" : "6.19",'
      + ' "input_thresh" : "-32.10", "output_i" : "-16.01", "target_offset" : "0.02" }'
    expect(parseLoudnormOutput(stderr)).toEqual({
      input_i: -22.34, input_tp: -2.34, input_lra: 6.19, input_thresh: -32.1, target_offset: 0.02,
    })
    expect(parseLoudnormOutput('no json here')).toBeNull()
  })
})
