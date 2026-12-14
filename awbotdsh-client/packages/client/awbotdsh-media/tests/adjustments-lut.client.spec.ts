import { describe, expect, it } from 'vitest'
import {
  applyLut,
  applyRgbLuts,
  buildCurveLut,
  buildLevelsLut,
  type CurvePoint,
  type LevelsSettings,
} from '../src/client/editor/adjustments-lut.ts'

const IDENTITY_LEVELS: LevelsSettings = { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 }

const INVERT = Uint8Array.from({ length: 256 }, (_, index) => 255 - index)

const LEVELS_0_255 = Array.from({ length: 256 }, (_, index) => index)

function values(lut: Uint8Array): number[] {
  return Array.from(lut)
}

function isNonDecreasing(lut: Uint8Array): boolean {
  const steps = values(lut)
  return steps.every((value, index) => index === 0 || value >= (steps[index - 1] ?? 0))
}

function isNonIncreasing(lut: Uint8Array): boolean {
  const steps = values(lut)
  return steps.every((value, index) => index === 0 || value <= (steps[index - 1] ?? 0))
}

describe('buildLevelsLut', () => {
  it('maps every input level to itself for identity settings', () => {
    const lut = buildLevelsLut(IDENTITY_LEVELS)
    expect(lut).toHaveLength(256)
    expect(values(lut)).toEqual(LEVELS_0_255)
  })

  it('clips inputs outside the black and white points', () => {
    const lut = buildLevelsLut({ inBlack: 50, inWhite: 200, gamma: 1, outBlack: 0, outWhite: 255 })
    expect(lut[0]).toBe(0)
    expect(lut[49]).toBe(0)
    expect(lut[50]).toBe(0)
    expect(lut[125]).toBe(128)
    expect(lut[200]).toBe(255)
    expect(lut[255]).toBe(255)
    expect(isNonDecreasing(lut)).toBe(true)
  })

  it('shapes midtones with gamma while pinning both endpoints', () => {
    const linear = buildLevelsLut({ inBlack: 50, inWhite: 200, gamma: 1, outBlack: 0, outWhite: 255 })
    const brightened = buildLevelsLut({ inBlack: 50, inWhite: 200, gamma: 2, outBlack: 0, outWhite: 255 })
    const darkened = buildLevelsLut({ inBlack: 50, inWhite: 200, gamma: 0.5, outBlack: 0, outWhite: 255 })
    expect(brightened[50]).toBe(0)
    expect(brightened[200]).toBe(255)
    expect(brightened[125]).toBe(180)
    expect(darkened[125]).toBe(64)
    expect(isNonDecreasing(brightened)).toBe(true)
    expect(isNonDecreasing(darkened)).toBe(true)
    expect(values(brightened)[125]).toBeGreaterThan(values(linear)[125] ?? 0)
    expect(values(darkened)[125]).toBeLessThan(values(linear)[125] ?? 0)
  })

  it('falls back to a linear curve for an invalid gamma', () => {
    const expected = values(buildLevelsLut({ inBlack: 20, inWhite: 220, gamma: 1, outBlack: 10, outWhite: 200 }))
    for (const gamma of [0, -1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const lut = buildLevelsLut({ inBlack: 20, inWhite: 220, gamma, outBlack: 10, outWhite: 200 })
      expect(values(lut)).toEqual(expected)
    }
  })

  it('inverts the output when the output points are reversed', () => {
    const lut = buildLevelsLut({ inBlack: 0, inWhite: 255, gamma: 1, outBlack: 255, outWhite: 0 })
    expect(lut[0]).toBe(255)
    expect(lut[128]).toBe(127)
    expect(lut[255]).toBe(0)
    expect(isNonIncreasing(lut)).toBe(true)
  })

  it('swaps reversed input points and widens a zero-width range', () => {
    const forward = values(buildLevelsLut({ inBlack: 50, inWhite: 200, gamma: 1, outBlack: 0, outWhite: 255 }))
    const reversed = values(buildLevelsLut({ inBlack: 200, inWhite: 50, gamma: 1, outBlack: 0, outWhite: 255 }))
    expect(reversed).toEqual(forward)

    const widened = buildLevelsLut({ inBlack: 128, inWhite: 128, gamma: 1, outBlack: 0, outWhite: 255 })
    expect(widened[128]).toBe(0)
    expect(widened[129]).toBe(255)
    expect(isNonDecreasing(widened)).toBe(true)
    expect(values(widened)).toEqual(values(buildLevelsLut({ inBlack: 128, inWhite: 129, gamma: 1, outBlack: 0, outWhite: 255 })))

    const topEdge = buildLevelsLut({ inBlack: 255, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 })
    expect(topEdge[254]).toBe(0)
    expect(topEdge[255]).toBe(255)
    expect(isNonDecreasing(topEdge)).toBe(true)
  })

  it('clamps levels outside 0..255', () => {
    expect(values(buildLevelsLut({ inBlack: -40, inWhite: 300, gamma: 1, outBlack: -10, outWhite: 400 })))
      .toEqual(LEVELS_0_255)
  })
})

describe('buildCurveLut', () => {
  it('returns the identity curve when no points are given', () => {
    expect(values(buildCurveLut([]))).toEqual(LEVELS_0_255)
  })

  it('maps a linear ramp to identity', () => {
    expect(values(buildCurveLut([{ x: 0, y: 0 }, { x: 255, y: 255 }]))).toEqual(LEVELS_0_255)
  })

  it('interpolates linearly between curve points', () => {
    const points: CurvePoint[] = [{ x: 0, y: 0 }, { x: 128, y: 192 }, { x: 255, y: 255 }]
    const lut = buildCurveLut(points)
    expect(lut[0]).toBe(0)
    expect(lut[64]).toBe(96)
    expect(lut[128]).toBe(192)
    expect(lut[192]).toBe(224)
    expect(lut[255]).toBe(255)
    expect(isNonDecreasing(lut)).toBe(true)
    expect(points).toHaveLength(3)
  })

  it('sorts unsorted points and extends the missing endpoints with identity', () => {
    const lut = buildCurveLut([{ x: 200, y: 100 }, { x: 50, y: 20 }])
    expect(lut[0]).toBe(0)
    expect(lut[50]).toBe(20)
    expect(lut[200]).toBe(100)
    expect(lut[255]).toBe(255)
    expect(isNonDecreasing(lut)).toBe(true)
  })

  it('keeps the last point of duplicate x values', () => {
    const lut = buildCurveLut([{ x: 100, y: 10 }, { x: 100, y: 200 }])
    expect(lut[0]).toBe(0)
    expect(lut[50]).toBe(100)
    expect(lut[100]).toBe(200)
    expect(lut[255]).toBe(255)
  })

  it('collapses a single point to a flat curve', () => {
    const lut = buildCurveLut([{ x: 100, y: 40 }])
    expect(values(lut)).toEqual(Array.from({ length: 256 }, () => 40))
    expect(values(buildCurveLut([{ x: 300, y: 300 }]))).toEqual(Array.from({ length: 256 }, () => 255))
  })

  it('clamps control points into the byte range', () => {
    const lut = buildCurveLut([{ x: -50, y: 40 }, { x: 400, y: 200 }])
    expect(lut[0]).toBe(40)
    expect(lut[255]).toBe(200)
    expect(isNonDecreasing(lut)).toBe(true)
  })
})

describe('applyLut', () => {
  it('maps only the requested channel', () => {
    const pixels = Uint8ClampedArray.from([10, 20, 30, 40, 50, 60, 70, 80])
    const out = applyLut(pixels, INVERT, 1)
    expect(Array.from(out)).toEqual([10, 235, 30, 40, 50, 195, 70, 80])
    expect(Array.from(pixels)).toEqual([10, 20, 30, 40, 50, 60, 70, 80])
  })

  it('maps every byte of a single-channel buffer with stride 1', () => {
    const out = applyLut(Uint8ClampedArray.from([0, 64, 128, 255]), INVERT, 0, 1)
    expect(Array.from(out)).toEqual([255, 191, 127, 0])
  })

  it('returns an unchanged copy for an invalid table or stride', () => {
    const pixels = Uint8ClampedArray.from([1, 2, 3, 4])
    for (const lut of [new Uint8Array(255), new Uint8Array(257)]) {
      const out = applyLut(pixels, lut)
      expect(Array.from(out)).toEqual([1, 2, 3, 4])
      expect(out).not.toBe(pixels)
    }
    for (const stride of [0, -4, 1.5, Number.NaN]) {
      expect(Array.from(applyLut(pixels, INVERT, 0, stride))).toEqual([1, 2, 3, 4])
    }
  })
})

describe('applyRgbLuts', () => {
  it('maps all three channels and preserves alpha', () => {
    const pixels = Uint8ClampedArray.from([10, 20, 30, 40, 200, 0, 255, 7])
    const out = applyRgbLuts(pixels, { r: INVERT, g: INVERT, b: INVERT })
    expect(Array.from(out)).toEqual([245, 235, 225, 40, 55, 255, 0, 7])
    expect(Array.from(pixels)).toEqual([10, 20, 30, 40, 200, 0, 255, 7])
  })

  it('applies a different table per channel', () => {
    const pixels = Uint8ClampedArray.from([10, 20, 30, 128])
    const identity = buildCurveLut([])
    const flat = buildLevelsLut({ inBlack: 0, inWhite: 255, gamma: 1, outBlack: 99, outWhite: 99 })
    const out = applyRgbLuts(pixels, { r: INVERT, g: identity, b: flat })
    expect(Array.from(out)).toEqual([245, 20, 99, 128])
  })

  it('leaves bytes of an incomplete trailing pixel untouched', () => {
    const pixels = Uint8ClampedArray.from([1, 2, 3, 4, 5, 6])
    const out = applyRgbLuts(pixels, { r: INVERT, g: INVERT, b: INVERT })
    expect(Array.from(out)).toEqual([254, 253, 252, 4, 5, 6])
  })

  it('returns an unchanged copy when a table is the wrong length', () => {
    const pixels = Uint8ClampedArray.from([1, 2, 3, 4])
    const out = applyRgbLuts(pixels, { r: INVERT, g: INVERT, b: new Uint8Array(255) })
    expect(Array.from(out)).toEqual([1, 2, 3, 4])
    expect(out).not.toBe(pixels)
  })
})
