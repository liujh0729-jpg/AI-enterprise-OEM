import { describe, expect, it } from 'vitest'
import {
  dilateMask,
  featherHoleMask,
  inpaintMask,
  maskedPixelCount,
} from '../src/client/editor/inpaint.ts'

function bytes(values: Uint8Array | Uint8ClampedArray): number[] {
  return Array.from(values)
}

function uniformImage(width: number, height: number, level: number, alpha = 255): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let index = 0; index < pixels.length; index += 4) {
    pixels[index] = level
    pixels[index + 1] = level
    pixels[index + 2] = level
    pixels[index + 3] = alpha
  }
  return pixels
}

function rgbaAt(pixels: Uint8ClampedArray, width: number, x: number, y: number): number[] {
  const offset = (y * width + x) * 4
  return [pixels[offset] ?? -1, pixels[offset + 1] ?? -1, pixels[offset + 2] ?? -1, pixels[offset + 3] ?? -1]
}

function emptyMask(width: number, height: number): Uint8Array {
  return new Uint8Array(width * height)
}

/** Solid rect of ones inside an otherwise empty mask. */
function rectMask(width: number, height: number, x0: number, y0: number, x1: number, y1: number): Uint8Array {
  const mask = emptyMask(width, height)
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) mask[y * width + x] = 1
  }
  return mask
}

describe('maskedPixelCount', () => {
  it('counts every non-zero byte and ignores zero bytes', () => {
    expect(maskedPixelCount(new Uint8Array(0))).toBe(0)
    expect(maskedPixelCount(new Uint8Array([0, 0, 0, 0]))).toBe(0)
    expect(maskedPixelCount(new Uint8Array([1, 0, 7, 0, 255]))).toBe(3)
    expect(maskedPixelCount(rectMask(4, 3, 1, 1, 3, 2))).toBe(2)
  })
})

describe('inpaintMask', () => {
  it('fills a hole in a uniform image with the surrounding colour', () => {
    const source = uniformImage(7, 7, 50, 200)
    const mask = rectMask(7, 7, 2, 2, 5, 5)
    const out = inpaintMask(source, 7, 7, mask)
    expect(out).toBeInstanceOf(Uint8ClampedArray)
    expect(out).not.toBe(source)
    for (let y = 2; y < 5; y += 1) {
      for (let x = 2; x < 5; x += 1) expect(rgbaAt(out, 7, x, y)).toEqual([50, 50, 50, 200])
    }
  })

  it('blends the two colours that meet across a one-column hole', () => {
    const width = 5
    const height = 5
    const source = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4
        const red = x < 2
        source[offset] = red ? 255 : 0
        source[offset + 1] = 0
        source[offset + 2] = red ? 0 : 255
        source[offset + 3] = 255
      }
    }
    const mask = rectMask(width, height, 2, 0, 3, height)
    const out = inpaintMask(source, width, height, mask)
    // Every hole pixel averages an equal share of red and blue: a blend, not a copy.
    expect(rgbaAt(out, width, 2, 2)).toEqual([128, 0, 128, 255])
    expect(rgbaAt(out, width, 2, 0)).toEqual([128, 0, 128, 255])
    expect(rgbaAt(out, width, 2, 4)).toEqual([128, 0, 128, 255])
  })

  it('leaves an interior hole pixel as a blend of red and blue surroundings', () => {
    const width = 7
    const height = 7
    const source = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4
        const red = x < 3
        source[offset] = red ? 255 : 0
        source[offset + 2] = red ? 0 : 255
        source[offset + 3] = 255
      }
    }
    const mask = rectMask(width, height, 2, 2, 5, 5)
    const out = inpaintMask(source, width, height, mask)
    const [r, g, b, a] = rgbaAt(out, width, 3, 3)
    expect(a).toBe(255)
    expect(g).toBe(0)
    expect(r).toBeGreaterThan(0)
    expect(r).toBeLessThan(255)
    expect(b).toBeGreaterThan(0)
    expect(b).toBeLessThan(255)
    expect(Math.abs((r ?? 0) + (b ?? 0) - 255)).toBeLessThanOrEqual(1)
  })

  it('preserves every pixel outside the hole exactly', () => {
    const width = 6
    const height = 5
    const source = uniformImage(width, height, 30, 90)
    // A second tone so an accidental diffusion write outside the hole is visible.
    for (let x = 0; x < width; x += 1) {
      const offset = x * 4
      source[offset] = 222
      source[offset + 1] = 11
      source[offset + 2] = 140
    }
    const mask = rectMask(width, height, 2, 1, 4, 3)
    const out = inpaintMask(source, width, height, mask)
    for (let index = 0; index < width * height; index += 1) {
      if ((mask[index] ?? 0) !== 0) continue
      expect(rgbaAt(out, width, index % width, (index - (index % width)) / width))
        .toEqual(rgbaAt(source, width, index % width, (index - (index % width)) / width))
    }
  })

  it('does not mutate the source buffer or the mask', () => {
    const width = 5
    const height = 5
    const source = uniformImage(width, height, 120, 255)
    const mask = rectMask(width, height, 1, 1, 4, 4)
    const sourceBefore = bytes(source)
    const maskBefore = bytes(mask)
    inpaintMask(source, width, height, mask)
    expect(bytes(source)).toEqual(sourceBefore)
    expect(bytes(mask)).toEqual(maskBefore)
  })

  it('returns an unchanged copy for an empty mask or invalid dimensions', () => {
    const source = uniformImage(3, 2, 77, 44)
    const before = bytes(source)
    const cases: Array<[number, number, Uint8Array]> = [
      [3, 2, emptyMask(3, 2)],
      [0, 2, rectMask(3, 2, 0, 0, 3, 2)],
      [3, 0, rectMask(3, 2, 0, 0, 3, 2)],
      [-3, 2, rectMask(3, 2, 0, 0, 3, 2)],
      [1.5, 2, rectMask(3, 2, 0, 0, 3, 2)],
      [3, 2, new Uint8Array([1, 1])],
    ]
    for (const [width, height, mask] of cases) {
      const out = inpaintMask(source, width, height, mask)
      expect(out).not.toBe(source)
      expect(bytes(out)).toEqual(before)
    }
    expect(bytes(source)).toEqual(before)
  })

  it('fills an all-masked grid with transparent black', () => {
    const width = 2
    const height = 2
    const source = uniformImage(width, height, 200, 255)
    const out = inpaintMask(source, width, height, new Uint8Array([1, 1, 1, 1]))
    expect(bytes(out)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  })

  it('handles a 1x1 image in both the empty and the all-masked case', () => {
    const source = Uint8ClampedArray.from([12, 34, 56, 78])
    const kept = inpaintMask(source, 1, 1, new Uint8Array([0]))
    expect(bytes(kept)).toEqual([12, 34, 56, 78])
    expect(kept).not.toBe(source)

    const filled = inpaintMask(source, 1, 1, new Uint8Array([1]))
    expect(bytes(filled)).toEqual([0, 0, 0, 0])
    expect(bytes(source)).toEqual([12, 34, 56, 78])
  })

  it('clamps iterations to at least 1 and falls back to the default for non-finite counts', () => {
    const width = 5
    const height = 5
    const source = uniformImage(width, height, 90, 255)
    const mask = rectMask(width, height, 1, 1, 4, 4)
    const one = inpaintMask(source, width, height, mask, { iterations: 1 })
    expect(bytes(inpaintMask(source, width, height, mask, { iterations: 0 }))).toEqual(bytes(one))
    expect(bytes(inpaintMask(source, width, height, mask, { iterations: -8 }))).toEqual(bytes(one))
    expect(bytes(inpaintMask(source, width, height, mask, { iterations: Number.NaN })))
      .toEqual(bytes(inpaintMask(source, width, height, mask)))
    expect(bytes(inpaintMask(source, width, height, mask, { iterations: Number.POSITIVE_INFINITY })))
      .toEqual(bytes(inpaintMask(source, width, height, mask)))
  })

  it('still fills a hole deeper than the iteration budget', () => {
    const width = 9
    const height = 9
    const source = uniformImage(width, height, 60, 255)
    const mask = rectMask(width, height, 2, 2, 7, 7)
    expect(maskedPixelCount(mask)).toBe(25)
    const out = inpaintMask(source, width, height, mask, { iterations: 1 })
    for (let index = 0; index < width * height; index += 1) {
      if ((mask[index] ?? 0) === 0) continue
      const x = index % width
      expect(rgbaAt(out, width, x, (index - x) / width)).toEqual([60, 60, 60, 255])
    }
  })

  it('is deterministic across identical inputs and repeats', () => {
    const width = 6
    const height = 6
    const build = (): Uint8ClampedArray => {
      const pixels = new Uint8ClampedArray(width * height * 4)
      for (let index = 0; index < width * height; index += 1) {
        const offset = index * 4
        pixels[offset] = (index * 37) % 256
        pixels[offset + 1] = (index * 11) % 256
        pixels[offset + 2] = (index * 5) % 256
        pixels[offset + 3] = 255
      }
      return pixels
    }
    const mask = rectMask(width, height, 1, 1, 5, 4)
    const first = inpaintMask(build(), width, height, mask)
    const repeat = inpaintMask(build(), width, height, mask)
    expect(bytes(first)).toEqual(bytes(repeat))
    expect(bytes(inpaintMask(first, width, height, mask))).toEqual(bytes(first))
  })
})

describe('dilateMask', () => {
  it('grows a single seed into a Euclidean disc and clips to the grid', () => {
    const mask = new Uint8Array(25)
    mask[12] = 1
    const radiusOne = dilateMask(mask, 5, 5, 1)
    expect(maskedPixelCount(radiusOne)).toBe(5)
    expect(radiusOne[12]).toBe(1)
    expect(radiusOne[11]).toBe(255)
    expect(radiusOne[7]).toBe(255)
    expect(radiusOne[6]).toBe(0)

    const radiusTwo = dilateMask(mask, 5, 5, 2)
    expect(maskedPixelCount(radiusTwo)).toBe(13)
    expect(radiusTwo[2]).toBe(255)
    expect(radiusTwo[1]).toBe(0)
    expect(radiusTwo[0]).toBe(0)

    const corner = new Uint8Array(9)
    corner[0] = 1
    expect(maskedPixelCount(dilateMask(corner, 3, 3, 5))).toBe(9)
  })

  it('returns an unchanged copy for radius 0, invalid dimensions, or a short mask', () => {
    const mask = rectMask(4, 3, 1, 1, 2, 2)
    const before = bytes(mask)
    const unchanged: Uint8Array[] = [
      dilateMask(mask, 4, 3, 0),
      dilateMask(mask, 4, 3, -2),
      dilateMask(mask, 4, 3, Number.NaN),
      dilateMask(mask, 0, 3, 2),
      dilateMask(mask, 4, 1.5, 2),
    ]
    for (const out of unchanged) {
      expect(out).not.toBe(mask)
      expect(bytes(out)).toEqual(before)
    }
    expect(bytes(mask)).toEqual(before)

    const short = new Uint8Array([1])
    expect(bytes(dilateMask(short, 4, 3, 2))).toEqual([1])
  })

  it('does not shrink existing non-zero values', () => {
    const mask = new Uint8Array(25)
    mask[12] = 200
    const out = dilateMask(mask, 5, 5, 2)
    expect(out[12]).toBe(200)
    expect(out[11]).toBe(255)
  })
})

describe('featherHoleMask', () => {
  it('is opaque inside the hole and ramps outward across the feather band', () => {
    const mask = new Uint8Array(49)
    mask[24] = 1
    const out = featherHoleMask(mask, 7, 7, 2)
    expect(out[24]).toBe(255)
    expect(out[23]).toBe(128)
    expect(out[17]).toBe(128)
    expect(out[16]).toBe(75)
    expect(out[0]).toBe(0)
    expect(out[6]).toBe(0)
    for (const value of out) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(255)
    }
  })

  it('keeps a hard edge and full opacity inside a multi-pixel hole for feather 0', () => {
    const mask = rectMask(5, 5, 1, 1, 4, 4)
    const out = featherHoleMask(mask, 5, 5, 0)
    for (let index = 0; index < 25; index += 1) {
      expect(out[index]).toBe((mask[index] ?? 0) !== 0 ? 255 : 0)
    }
    expect(bytes(featherHoleMask(mask, 5, 5, Number.NaN))).toEqual(bytes(out))
  })

  it('returns an all-zero plane for an empty mask or invalid dimensions', () => {
    expect(bytes(featherHoleMask(emptyMask(3, 3), 3, 3, 4))).toEqual(new Array(9).fill(0))
    expect(bytes(featherHoleMask(new Uint8Array([1, 1]), 3, 3, 2))).toEqual([0, 0])
    expect(bytes(featherHoleMask(new Uint8Array([1]), 0, 0, 2))).toEqual([0])
  })

  it('does not mutate the mask and is deterministic', () => {
    const mask = rectMask(8, 6, 2, 2, 6, 4)
    const before = bytes(mask)
    const first = featherHoleMask(mask, 8, 6, 3)
    const repeat = featherHoleMask(mask, 8, 6, 3)
    expect(bytes(first)).toEqual(bytes(repeat))
    expect(bytes(mask)).toEqual(before)
    expect(first).toHaveLength(mask.length)
  })
})
