import { describe, expect, it } from 'vitest'
import type { LevelsSettings } from '../src/client/editor/adjustments-lut.ts'
import { suggestAutoLevels, suggestAutoWhiteBalance } from '../src/client/editor/auto-tone.ts'

const IDENTITY: LevelsSettings = { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 }
const NEUTRAL = { r: 1, g: 1, b: 1 }

type Rgb = readonly [red: number, green: number, blue: number]

const DARK: Rgb = [18, 18, 18]
const GRAY: Rgb = [128, 128, 128]
const WHITE: Rgb = [255, 255, 255]

/** One flat-colour RGBA buffer of `width * height` pixels. */
function flat(width: number, height: number, color: Rgb, alpha = 255): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4)
  for (let offset = 0; offset < out.length; offset += 4) {
    out[offset] = color[0]
    out[offset + 1] = color[1]
    out[offset + 2] = color[2]
    out[offset + 3] = alpha
  }
  return out
}

/** Overwrite the pixel at `x`, `y` of a `width`-column buffer. */
function write(pixels: Uint8ClampedArray, width: number, x: number, y: number, color: Rgb): void {
  const offset = (y * width + x) * 4
  pixels[offset] = color[0]
  pixels[offset + 1] = color[1]
  pixels[offset + 2] = color[2]
  pixels[offset + 3] = 255
}

/** A buffer built from `[count, color]` runs in row-major order. */
function stripes(width: number, height: number, runs: readonly (readonly [number, Rgb])[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4)
  let index = 0
  for (const [count, color] of runs) {
    for (let step = 0; step < count; step += 1) {
      write(out, width, index % width, Math.floor(index / width), color)
      index += 1
    }
  }
  expect(index).toBe(width * height)
  return out
}

describe('suggestAutoLevels', () => {
  it('returns identity levels for invalid dimensions or a short buffer', () => {
    const buffer = flat(2, 2, GRAY)
    expect(suggestAutoLevels(new Uint8ClampedArray(0), 0, 0)).toEqual(IDENTITY)
    expect(suggestAutoLevels(buffer, 0, 2)).toEqual(IDENTITY)
    expect(suggestAutoLevels(buffer, -2, 2)).toEqual(IDENTITY)
    expect(suggestAutoLevels(buffer, 2.5, 2)).toEqual(IDENTITY)
    expect(suggestAutoLevels(buffer, Number.NaN, 2)).toEqual(IDENTITY)
    expect(suggestAutoLevels(buffer, 3, 2)).toEqual(IDENTITY)
    expect(suggestAutoLevels(buffer, 2, 2)).not.toBe(suggestAutoLevels(buffer, 2, 2))
  })

  it('stretches a dark frame up to the brightest level present', () => {
    const pixels = flat(8, 8, DARK)
    write(pixels, 8, 7, 7, WHITE)
    const before = Array.from(pixels)
    expect(suggestAutoLevels(pixels, 8, 8)).toEqual({ inBlack: 18, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 })
    expect(Array.from(pixels)).toEqual(before)
  })

  it('drops a lone highlight once the clip percentage covers it', () => {
    const pixels = flat(8, 8, DARK)
    write(pixels, 8, 7, 7, WHITE)
    // 2% of 64 pixels clips exactly the white pixel, leaving one flat dark
    // level, so the surviving span is empty and the suggestion is identity.
    expect(suggestAutoLevels(pixels, 8, 8, 2)).toEqual(IDENTITY)
  })

  it('returns identity levels for a mid-gray frame', () => {
    expect(suggestAutoLevels(flat(4, 4, GRAY), 4, 4)).toEqual(IDENTITY)
  })

  it('returns identity levels for any uniform frame', () => {
    expect(suggestAutoLevels(flat(3, 5, [200, 200, 200]), 3, 5)).toEqual(IDENTITY)
    expect(suggestAutoLevels(flat(2, 2, [255, 0, 0]), 2, 2)).toEqual(IDENTITY)
  })

  it('narrows the stretch as clipPercent grows', () => {
    const pixels = stripes(100, 100, [[100, [10, 10, 10]], [4900, [100, 100, 100]], [4900, GRAY], [100, [240, 240, 240]]])
    const none = suggestAutoLevels(pixels, 100, 100, 0)
    const clipped = suggestAutoLevels(pixels, 100, 100, 1)
    expect(none.inBlack).toBe(10)
    expect(none.inWhite).toBe(240)
    expect(clipped.inBlack).toBe(100)
    expect(clipped.inWhite).toBe(128)
    expect(clipped.inBlack).toBeGreaterThan(none.inBlack)
    expect(clipped.inWhite).toBeLessThan(none.inWhite)
  })

  it('clamps clipPercent into 0..10', () => {
    const pixels = stripes(100, 100, [[100, [10, 10, 10]], [4900, [100, 100, 100]], [4900, GRAY], [100, [240, 240, 240]]])
    expect(suggestAutoLevels(pixels, 100, 100, -5)).toEqual(suggestAutoLevels(pixels, 100, 100, 0))
    expect(suggestAutoLevels(pixels, 100, 100, Number.NaN)).toEqual(suggestAutoLevels(pixels, 100, 100, 0))
    const wide = stripes(100, 100, [[2000, [10, 10, 10]], [6000, [100, 100, 100]], [2000, [240, 240, 240]]])
    // 20% of the frame sits at each end: clipping 40% per end would empty the
    // span, so the upper clamp keeps the 10% result.
    expect(suggestAutoLevels(wide, 100, 100, 40)).toEqual({ inBlack: 10, inWhite: 240, gamma: 1, outBlack: 0, outWhite: 255 })
  })

  it('ignores alpha', () => {
    const opaque = Uint8ClampedArray.from([18, 18, 18, 255, 128, 128, 128, 255, 240, 240, 240, 255, 240, 240, 240, 255])
    const translucent = Uint8ClampedArray.from([18, 18, 18, 0, 128, 128, 128, 255, 240, 240, 240, 8, 240, 240, 240, 255])
    expect(suggestAutoLevels(translucent, 4, 1)).toEqual(suggestAutoLevels(opaque, 4, 1))
    expect(suggestAutoLevels(opaque, 4, 1)).toEqual({ inBlack: 18, inWhite: 240, gamma: 1, outBlack: 0, outWhite: 255 })
  })
})

describe('suggestAutoWhiteBalance', () => {
  it('leaves a neutral gray frame uncorrected', () => {
    expect(suggestAutoWhiteBalance(flat(4, 4, GRAY), 4, 4)).toEqual(NEUTRAL)
  })

  it('compensates a warm cast with red below and blue above one', () => {
    const gains = suggestAutoWhiteBalance(flat(2, 2, [180, 120, 90]), 2, 2)
    expect(gains.g).toBe(1)
    expect(gains.r).toBeCloseTo(2 / 3, 10)
    expect(gains.b).toBeCloseTo(4 / 3, 10)
    expect(gains.r).toBeLessThan(1)
    expect(gains.b).toBeGreaterThan(1)
  })

  it('clamps gains into 0.5..2', () => {
    expect(suggestAutoWhiteBalance(flat(2, 2, [10, 100, 200]), 2, 2)).toEqual({ r: 2, g: 1, b: 0.5 })
  })

  it('returns 1/1/1 for invalid input or an empty channel', () => {
    const buffer = flat(2, 2, GRAY)
    expect(suggestAutoWhiteBalance(buffer, 0, 2)).toEqual(NEUTRAL)
    expect(suggestAutoWhiteBalance(buffer, 2.5, 2)).toEqual(NEUTRAL)
    expect(suggestAutoWhiteBalance(buffer, 2, 3)).toEqual(NEUTRAL)
    expect(suggestAutoWhiteBalance(flat(2, 2, [0, 0, 0]), 2, 2)).toEqual(NEUTRAL)
  })
})
