import { describe, expect, it } from 'vitest'
import { addNoise, addScanlines, applyVignette } from '../src/client/editor/pixel-filters.ts'

function bytes(pixels: Uint8ClampedArray): number[] {
  return Array.from(pixels)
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

function alphas(pixels: Uint8ClampedArray): number[] {
  const values: number[] = []
  for (let index = 3; index < pixels.length; index += 4) values.push(pixels[index] ?? -1)
  return values
}

describe('addNoise', () => {
  it('returns a distinct unchanged copy for amount 0', () => {
    const pixels = uniformImage(2, 2, 90, 210)
    const out = addNoise(pixels, 0, 7)
    expect(out).toBeInstanceOf(Uint8ClampedArray)
    expect(out).not.toBe(pixels)
    expect(bytes(out)).toEqual(bytes(pixels))
  })

  it('treats negative and non-finite amounts as no effect', () => {
    const pixels = uniformImage(2, 2, 90, 210)
    for (const amount of [-30, Number.NaN, Number.POSITIVE_INFINITY]) {
      const out = addNoise(pixels, amount, 3)
      expect(out).not.toBe(pixels)
      expect(bytes(out)).toEqual(bytes(pixels))
    }
  })

  it('is deterministic per seed and differs between seeds', () => {
    const pixels = uniformImage(4, 2, 128, 255)
    const first = addNoise(pixels, 60, 1234)
    const repeat = addNoise(pixels, 60, 1234)
    const other = addNoise(pixels, 60, 4321)
    expect(bytes(first)).toEqual(bytes(repeat))
    expect(bytes(first)).not.toEqual(bytes(other))
    expect(bytes(other)).not.toEqual(bytes(pixels))
  })

  it('preserves alpha and leaves incomplete trailing pixel bytes alone', () => {
    const pixels = uniformImage(4, 2, 128, 77)
    const out = addNoise(pixels, 50, 9)
    expect(alphas(out)).toEqual([77, 77, 77, 77, 77, 77, 77, 77])
    expect(bytes(out)).not.toEqual(bytes(pixels))

    const trailing = Uint8ClampedArray.from([0, 0, 0, 255, 10, 20, 30])
    const noisy = addNoise(trailing, 100, 5)
    expect(noisy).toHaveLength(7)
    expect(noisy[3]).toBe(255)
    expect([noisy[4], noisy[5], noisy[6]]).toEqual([10, 20, 30])
  })

  it('leaves the input buffer untouched', () => {
    const pixels = uniformImage(3, 3, 64, 128)
    const before = bytes(pixels)
    addNoise(pixels, 80, 11)
    expect(bytes(pixels)).toEqual(before)
  })
})

describe('applyVignette', () => {
  it('leaves the centre at its original value and darkens the corners', () => {
    const pixels = uniformImage(9, 9, 200, 255)
    const out = applyVignette(pixels, 9, 9, 100)
    expect(rgbaAt(out, 9, 4, 4)).toEqual([200, 200, 200, 255])
    const corner = rgbaAt(out, 9, 0, 0)
    expect(corner[0]).toBeLessThan(120)
    expect(corner[1]).toBeLessThan(120)
    expect(corner[2]).toBeLessThan(120)
    expect(corner[3]).toBe(255)
  })

  it('does not darken pixels inside the radius', () => {
    const pixels = uniformImage(9, 9, 200, 255)
    const out = applyVignette(pixels, 9, 9, 100, 0.75)
    expect(rgbaAt(out, 9, 4, 2)).toEqual([200, 200, 200, 255])
    expect(rgbaAt(out, 9, 2, 4)).toEqual([200, 200, 200, 255])
  })

  it('applies a smooth falloff between the radius and the corner', () => {
    const pixels = uniformImage(9, 9, 255, 255)
    const out = applyVignette(pixels, 9, 9, 100)
    const inner = out[(4 * 9 + 4) * 4] ?? 0
    const mid = rgbaAt(out, 9, 0, 1)[0]!
    const corner = out[0] ?? 0
    expect(inner).toBe(255)
    expect(mid).toBeLessThan(inner)
    expect(corner).toBeLessThan(mid)
    expect(corner).toBeGreaterThanOrEqual(0)
  })

  it('returns a distinct unchanged copy for amount 0 or a disabled radius', () => {
    const pixels = uniformImage(5, 5, 180, 40)
    for (const out of [applyVignette(pixels, 5, 5, 0), applyVignette(pixels, 5, 5, 100, 1)]) {
      expect(out).not.toBe(pixels)
      expect(bytes(out)).toEqual(bytes(pixels))
    }
  })

  it('defaults the radius to 0.75', () => {
    const pixels = uniformImage(7, 7, 200, 255)
    expect(bytes(applyVignette(pixels, 7, 7, 70))).toEqual(bytes(applyVignette(pixels, 7, 7, 70, 0.75)))
  })

  it('preserves alpha', () => {
    const pixels = uniformImage(6, 6, 200, 33)
    expect(alphas(applyVignette(pixels, 6, 6, 100))).toEqual(Array.from({ length: 36 }, () => 33))
  })

  it('leaves the input buffer untouched', () => {
    const pixels = uniformImage(5, 5, 150, 255)
    const before = bytes(pixels)
    applyVignette(pixels, 5, 5, 90)
    expect(bytes(pixels)).toEqual(before)
  })
})

describe('addScanlines', () => {
  it('darkens every nth row and leaves the other rows unchanged', () => {
    const pixels = uniformImage(3, 3, 200, 90)
    const out = addScanlines(pixels, 3, 3, 2, 50)
    expect(rgbaAt(out, 3, 0, 0)).toEqual([100, 100, 100, 90])
    expect(rgbaAt(out, 3, 1, 0)).toEqual([100, 100, 100, 90])
    expect(rgbaAt(out, 3, 2, 0)).toEqual([100, 100, 100, 90])
    expect(rgbaAt(out, 3, 0, 1)).toEqual([200, 200, 200, 90])
    expect(rgbaAt(out, 3, 1, 1)).toEqual([200, 200, 200, 90])
    expect(rgbaAt(out, 3, 2, 1)).toEqual([200, 200, 200, 90])
    expect(rgbaAt(out, 3, 0, 2)).toEqual([100, 100, 100, 90])
  })

  it('floors the spacing and clamps it to at least one row', () => {
    const pixels = uniformImage(2, 4, 200, 255)
    expect(bytes(addScanlines(pixels, 2, 4, 2.9, 50))).toEqual(bytes(addScanlines(pixels, 2, 4, 2, 50)))
    expect(bytes(addScanlines(pixels, 2, 4, 0, 50))).toEqual(bytes(addScanlines(pixels, 2, 4, 1, 50)))
    expect(bytes(addScanlines(pixels, 2, 4, Number.NaN, 50))).toEqual(bytes(addScanlines(pixels, 2, 4, 1, 50)))
  })

  it('returns a distinct unchanged copy for opacity 0 or a non-finite opacity', () => {
    const pixels = uniformImage(3, 3, 200, 10)
    for (const opacity of [0, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const out = addScanlines(pixels, 3, 3, 2, opacity)
      expect(out).not.toBe(pixels)
      expect(bytes(out)).toEqual(bytes(pixels))
    }
  })

  it('preserves alpha on both darkened and untouched rows', () => {
    const pixels = uniformImage(3, 3, 200, 66)
    expect(alphas(addScanlines(pixels, 3, 3, 2, 80))).toEqual(Array.from({ length: 9 }, () => 66))
  })

  it('leaves the input buffer untouched', () => {
    const pixels = uniformImage(3, 3, 200, 255)
    const before = bytes(pixels)
    addScanlines(pixels, 3, 3, 2, 90)
    expect(bytes(pixels)).toEqual(before)
  })
})

describe('invalid dimensions', () => {
  const pixels = uniformImage(2, 2, 120, 200)
  const invalidGrids: Array<[number, number, Uint8ClampedArray]> = [
    [0, 2, pixels],
    [2, 0, pixels],
    [-2, 2, pixels],
    [1.5, 2, pixels],
    [Number.NaN, 2, pixels],
    [3, 3, pixels],
    [2, 2, Uint8ClampedArray.from([1, 2, 3])],
  ]

  it('returns a distinct unchanged copy from every filter', () => {
    for (const [width, height, buffer] of invalidGrids) {
      const results = [
        applyVignette(buffer, width, height, 100),
        addScanlines(buffer, width, height, 2, 100),
      ]
      for (const out of results) {
        expect(out).not.toBe(buffer)
        expect(bytes(out)).toEqual(bytes(buffer))
      }
    }
  })

  it('keeps the input buffer untouched for rejected grids', () => {
    const before = bytes(pixels)
    applyVignette(pixels, 0, 0, 100)
    addScanlines(pixels, 3, 3, 1, 100)
    expect(bytes(pixels)).toEqual(before)
  })
})
