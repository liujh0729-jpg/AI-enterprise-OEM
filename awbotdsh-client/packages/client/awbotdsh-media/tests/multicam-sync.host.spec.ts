import { describe, expect, it } from 'vitest'
import { estimateOffset, syncAngles, timelineStarts, type Envelope } from '../src/studio/multicam/sync.ts'

/** 生成一段可辨识的包络：正弦 + 两个强脉冲。 */
function envelope(offset = 0, length = 200, rate = 20): Envelope {
  const samples = Array.from({ length }, (_value, index) => {
    const position = index - offset
    const tone = Math.sin(position / 7)
    const pulse = position === 40 || position === 130 ? 4 : 0
    return Math.max(0, tone + pulse + 1.5)
  })
  return { rate, samples }
}

describe('multicam audio sync', () => {
  it('finds a known offset', () => {
    const reference = envelope(0)
    const shifted = envelope(15)
    const result = estimateOffset(reference, shifted)
    expect(result.aligned).toBe(true)
    expect(Math.abs(result.offsetSec)).toBeCloseTo(15 / 20, 1)
    expect(result.confidence).toBeGreaterThan(0.5)
  })

  it('reports zero offset for an identical clip', () => {
    const result = estimateOffset(envelope(0), envelope(0))
    expect(result.aligned).toBe(true)
    expect(result.offsetSec).toBeCloseTo(0)
  })

  it('refuses mismatched rates and low confidence', () => {
    expect(estimateOffset(envelope(0), { rate: 10, samples: [1, 2, 3] }).aligned).toBe(false)
    const noise: Envelope = { rate: 20, samples: Array.from({ length: 200 }, (_value, index) => (index * 7919) % 13) }
    const result = estimateOffset(envelope(0), noise, { minConfidence: 0.95 })
    expect(result.aligned).toBe(false)
    expect(result.offsetSec).toBe(0)
  })

  it('syncs multiple angles against the first', () => {
    const results = syncAngles([envelope(0), envelope(10), envelope(30)])
    expect(results[0]).toEqual({ aligned: true, offsetSec: 0, confidence: 1 })
    expect(results).toHaveLength(3)
  })

  it('shifts starts so the earliest offset is zero', () => {
    expect(timelineStarts([0, -1.5, 2])).toEqual([1.5, 0, 3.5])
  })
})
