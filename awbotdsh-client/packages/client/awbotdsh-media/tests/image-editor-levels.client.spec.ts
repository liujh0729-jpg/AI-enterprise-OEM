import { describe, expect, it } from 'vitest'
import { DEFAULT_ADJUSTMENTS, hasColorBalance, hasCurves, hasEffects, hasLevels } from '../src/client/editor/types.ts'

describe('hasLevels', () => {
  it('is false for default levels and undefined', () => {
    expect(hasLevels(undefined)).toBe(false)
    expect(hasLevels(DEFAULT_ADJUSTMENTS.levels)).toBe(false)
  })

  it('detects non-identity levels', () => {
    expect(hasLevels({ ...DEFAULT_ADJUSTMENTS.levels, gamma: 1.4 })).toBe(true)
    expect(hasLevels({ ...DEFAULT_ADJUSTMENTS.levels, inBlack: 12 })).toBe(true)
    expect(hasLevels({ ...DEFAULT_ADJUSTMENTS.levels, outWhite: 240 })).toBe(true)
  })
})

describe('hasCurves', () => {
  const empty = { rgb: [], r: [], g: [], b: [] }

  it('ignores empty and identity point sets', () => {
    expect(hasCurves(undefined)).toBe(false)
    expect(hasCurves(empty)).toBe(false)
    expect(hasCurves({ ...empty, rgb: [{ x: 0, y: 0 }, { x: 255, y: 255 }] })).toBe(false)
  })

  it('detects an off-diagonal control point in any channel', () => {
    expect(hasCurves({ ...empty, rgb: [{ x: 0, y: 0 }, { x: 128, y: 160 }, { x: 255, y: 255 }] })).toBe(true)
    expect(hasCurves({ ...empty, r: [{ x: 0, y: 0 }, { x: 200, y: 180 }, { x: 255, y: 255 }] })).toBe(true)
  })
})

describe('hasEffects', () => {
  it('is false for default adjustments', () => {
    expect(hasEffects(DEFAULT_ADJUSTMENTS)).toBe(false)
  })

  it('detects noise, vignette and scanlines', () => {
    expect(hasEffects({ ...DEFAULT_ADJUSTMENTS, noise: 10 })).toBe(true)
    expect(hasEffects({ ...DEFAULT_ADJUSTMENTS, vignette: 20 })).toBe(true)
    expect(hasEffects({ ...DEFAULT_ADJUSTMENTS, scanlines: { spacing: 4, opacity: 30 } })).toBe(true)
  })
})

describe('hasColorBalance', () => {
  it('is false for neutral settings', () => {
    expect(hasColorBalance(undefined)).toBe(false)
    expect(hasColorBalance(DEFAULT_ADJUSTMENTS.colorBalance)).toBe(false)
  })

  it('detects a tonal shift in any range', () => {
    expect(hasColorBalance({
      ...DEFAULT_ADJUSTMENTS.colorBalance,
      shadows: { r: 20, g: 0, b: -10 },
    })).toBe(true)
    expect(hasColorBalance({
      ...DEFAULT_ADJUSTMENTS.colorBalance,
      highlights: { r: 0, g: -5, b: 0 },
    })).toBe(true)
  })
})
