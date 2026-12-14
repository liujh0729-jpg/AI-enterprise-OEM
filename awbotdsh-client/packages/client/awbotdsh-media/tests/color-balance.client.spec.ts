import { describe, expect, it } from 'vitest'
import {
  applyColorBalance,
  type ColorBalanceSettings,
  type TonalShift,
} from '../src/client/editor/color-balance.ts'

const ZERO: TonalShift = { r: 0, g: 0, b: 0 }

function settings(overrides: Partial<ColorBalanceSettings> = {}): ColorBalanceSettings {
  return {
    shadows: ZERO,
    midtones: ZERO,
    highlights: ZERO,
    preserveLuminosity: false,
    ...overrides,
  }
}

function gray(level: number, alpha = 255): Uint8ClampedArray {
  return Uint8ClampedArray.from([level, level, level, alpha])
}

function bytes(pixels: Uint8ClampedArray): number[] {
  return Array.from(pixels)
}

/** ITU-R BT.709 luminance of the pixel at `offset` in 0..255 units. */
function luma(pixels: Uint8ClampedArray, offset = 0): number {
  return 0.2126 * (pixels[offset] ?? 0)
    + 0.7152 * (pixels[offset + 1] ?? 0)
    + 0.0722 * (pixels[offset + 2] ?? 0)
}

/** Red byte of a neutral-gray pixel after shifting. */
function shiftedRed(level: number, overrides: Partial<ColorBalanceSettings>): number {
  const out = applyColorBalance(gray(level), 1, 1, settings(overrides))
  return out[0] ?? -1
}

describe('applyColorBalance', () => {
  it('returns an equal copy at a distinct reference for neutral settings', () => {
    const input = Uint8ClampedArray.from([12, 90, 200, 128, 255, 0, 45, 7])
    for (const preserveLuminosity of [false, true]) {
      const out = applyColorBalance(input, 2, 1, settings({ preserveLuminosity }))
      expect(out).toBeInstanceOf(Uint8ClampedArray)
      expect(out).not.toBe(input)
      expect(bytes(out)).toEqual(bytes(input))
    }
  })

  it('weights a shadow shift toward dark pixels', () => {
    const dark = shiftedRed(32, { shadows: { r: 40, g: 0, b: 0 } })
    const middle = shiftedRed(96, { shadows: { r: 40, g: 0, b: 0 } })
    const bright = shiftedRed(224, { shadows: { r: 40, g: 0, b: 0 } })
    expect(dark).toBe(70)
    expect(middle).toBe(109)
    expect(bright).toBe(224)
    expect(dark - 32).toBeGreaterThan(middle - 96)
    expect(middle - 96).toBeGreaterThan(bright - 224)
  })

  it('weights a midtone shift toward the middle of the range', () => {
    const dark = shiftedRed(32, { midtones: { r: 40, g: 0, b: 0 } })
    const middle = shiftedRed(128, { midtones: { r: 40, g: 0, b: 0 } })
    const bright = shiftedRed(224, { midtones: { r: 40, g: 0, b: 0 } })
    expect(dark).toBe(45)
    expect(middle).toBe(179)
    expect(bright).toBe(236)
    expect(middle - 128).toBeGreaterThan(dark - 32)
    expect(middle - 128).toBeGreaterThan(bright - 224)
  })

  it('weights a highlight shift toward bright pixels', () => {
    const dark = shiftedRed(32, { highlights: { r: 40, g: 0, b: 0 } })
    const middle = shiftedRed(128, { highlights: { r: 40, g: 0, b: 0 } })
    const bright = shiftedRed(224, { highlights: { r: 40, g: 0, b: 0 } })
    expect(dark).toBe(32)
    expect(middle).toBe(128)
    expect(bright).toBe(255)
    expect(bright - 224).toBeGreaterThan(middle - 128)
    expect(middle - 128).toBeGreaterThanOrEqual(dark - 32)
  })

  it('moves only the shifted channel when luminosity is not preserved', () => {
    const input = Uint8ClampedArray.from([100, 150, 200, 33])
    const out = applyColorBalance(input, 1, 1, settings({
      shadows: { r: 30, g: 0, b: 0 },
      midtones: { r: 30, g: 0, b: 0 },
      highlights: { r: 30, g: 0, b: 0 },
    }))
    expect(out[0]).toBe(138)
    expect(out[1]).toBe(150)
    expect(out[2]).toBe(200)
    expect(out[3]).toBe(33)
  })

  it('holds luminance near the original only when preserving luminosity', () => {
    const input = Uint8ClampedArray.from([40, 90, 160, 255])
    const shiftAll = { shadows: { r: 60, g: 60, b: 60 }, midtones: { r: 60, g: 60, b: 60 }, highlights: { r: 60, g: 60, b: 60 } }
    const plain = applyColorBalance(input, 1, 1, settings(shiftAll))
    const preserved = applyColorBalance(input, 1, 1, settings({ ...shiftAll, preserveLuminosity: true }))
    const originalLuma = luma(input)
    expect(luma(plain) - originalLuma).toBeGreaterThan(70)
    expect(Math.abs(luma(preserved) - originalLuma)).toBeLessThan(1)
    expect(Math.abs(luma(preserved) - originalLuma)).toBeLessThan(Math.abs(luma(plain) - originalLuma))
    expect(bytes(preserved)).toEqual([61, 87, 124, 255])
  })

  it('clamps shifted channels into 0..255', () => {
    const darkest = applyColorBalance(gray(0), 1, 1, settings({ shadows: { r: -100, g: 0, b: 0 } }))
    const brightest = applyColorBalance(gray(255), 1, 1, settings({ highlights: { r: 100, g: 0, b: 0 } }))
    expect(darkest[0]).toBe(0)
    expect(brightest[0]).toBe(255)
  })

  it('clamps a preserving scale that overshoots the byte range', () => {
    const out = applyColorBalance(gray(250), 1, 1, settings({
      highlights: { r: -100, g: 0, b: 0 },
      preserveLuminosity: true,
    }))
    expect(out[0]).toBe(143)
    expect(out[1]).toBe(255)
    expect(out[2]).toBe(255)
  })

  it('keeps the shifted values when the shifted luminance is zero', () => {
    const out = applyColorBalance(gray(0, 9), 1, 1, settings({
      shadows: { r: -100, g: -100, b: -100 },
      preserveLuminosity: true,
    }))
    expect(bytes(out)).toEqual([0, 0, 0, 9])
  })

  it('preserves alpha and trailing bytes of an incomplete pixel', () => {
    const input = Uint8ClampedArray.from([10, 20, 30, 77, 200, 201, 202])
    const out = applyColorBalance(input, 1, 1, settings({ midtones: { r: 50, g: 0, b: 0 } }))
    expect(out).toHaveLength(7)
    expect(out[3]).toBe(77)
    expect(out[4]).toBe(200)
    expect(out[5]).toBe(201)
    expect(out[6]).toBe(202)
    expect(out[0]).not.toBe(10)
  })

  it('treats a non-finite shift as no shift', () => {
    for (const broken of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const out = applyColorBalance(gray(120), 1, 1, settings({
        shadows: { r: broken, g: 0, b: 0 },
        preserveLuminosity: false,
      }))
      expect(out[0]).toBe(120)
    }
  })

  it('clamps a settings value beyond the documented range', () => {
    const over = applyColorBalance(gray(0), 1, 1, settings({ shadows: { r: 500, g: 0, b: 0 } }))
    const under = applyColorBalance(gray(0), 1, 1, settings({ shadows: { r: -500, g: 0, b: 0 } }))
    expect(over[0]).toBe(127)
    expect(under[0]).toBe(0)
  })

  it('returns an unchanged copy for invalid dimensions', () => {
    const input = Uint8ClampedArray.from({ length: 16 }, (_, index) => index)
    const cases: [number, number][] = [
      [0, 2],
      [2, 0],
      [-2, 2],
      [2, -2],
      [1.5, 2],
      [2, 1.5],
      [8, 8],
    ]
    for (const [width, height] of cases) {
      const out = applyColorBalance(input, width, height, settings({ midtones: { r: 90, g: 90, b: 90 } }))
      expect(out).not.toBe(input)
      expect(bytes(out)).toEqual(bytes(input))
    }
  })

  it('never mutates the input buffer', () => {
    const input = Uint8ClampedArray.from([5, 40, 200, 255, 250, 3, 3, 12])
    const before = bytes(input)
    applyColorBalance(input, 2, 1, settings({
      shadows: { r: -80, g: 40, b: 10 },
      midtones: { r: 20, g: -30, b: 60 },
      highlights: { r: 100, g: -100, b: 0 },
      preserveLuminosity: true,
    }))
    expect(bytes(input)).toEqual(before)
  })
})
