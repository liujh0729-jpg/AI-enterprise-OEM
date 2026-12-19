/** 声音测量的纯函数：日志解析、样本解码、能量包络与切点卡拍率。 */
import { describe, expect, it } from 'vitest'
import { cutAlignment, decodeF32, energyEnvelope, parseEbur128, parseSilences } from '../src/reverse/audio.ts'

describe('parseEbur128', () => {
  it('keeps the last summary line values', () => {
    const log = [
      '    I:         -23.0 LUFS       LRA:         7.2 LU',
      '    Peak:       -3.1 dBFS',
      '    I:         -14.5 LUFS       LRA:         9.1 LU',
      '    Peak:       -1.2 dBFS',
    ].join('\n')
    expect(parseEbur128(log)).toEqual({ lufs: -14.5, rangeLu: 9.1, truePeakDbfs: -1.2 })
  })

  it('answers null when the log has no values', () => {
    expect(parseEbur128('')).toEqual({ lufs: null, rangeLu: null, truePeakDbfs: null })
  })
})

describe('parseSilences', () => {
  it('pairs starts with ends and drops inverted pairs', () => {
    const log = 'silence_start: 1.0\nsilence_end: 2.5\nsilence_start: 4\nsilence_end: 3'
    expect(parseSilences(log)).toEqual([[1, 2.5]])
  })
})

describe('decodeF32', () => {
  it('averages interleaved channels and ignores a partial tail', () => {
    const values = new Float32Array([0.4, -0.2, 1, 0, 9])
    const bytes = new Uint8Array(values.buffer)
    const decoded = [...decodeF32(bytes, 2)]
    expect(decoded).toHaveLength(2)
    expect(decoded[0]).toBeCloseTo(0.1, 5)
    expect(decoded[1]).toBeCloseTo(0.5, 5)
  })
})

describe('energyEnvelope', () => {
  it('gives full-scale sine a peak near 0 dBFS and near-silence a very low value', () => {
    const loud = new Float32Array(200).map((_, index) => Math.sin(index))
    const quiet = new Float32Array(200).fill(1e-6)
    const loudEnvelope = energyEnvelope(loud, 100)
    const quietEnvelope = energyEnvelope(quiet, 100)
    expect(loudEnvelope[0]).toBeGreaterThan(-4)
    expect(quietEnvelope[0]).toBeLessThan(-100)
    expect(energyEnvelope(new Float32Array(50), 100)).toEqual([])
  })
})

describe('cutAlignment', () => {
  it('counts hits within the radius and reports a chance baseline', () => {
    const result = cutAlignment([1, 5], [1.05, 3, 5.05], 10)
    expect(result.hits).toBe(2)
    expect(result.total).toBe(3)
    expect(result.radiusS).toBe(0.125)
    expect(result.chance).toBeGreaterThan(0)
    expect(result.chance).toBeLessThan(1)
  })

  it('has zero chance coverage for an empty duration', () => {
    expect(cutAlignment([], [], 0).chance).toBe(0)
  })
})
