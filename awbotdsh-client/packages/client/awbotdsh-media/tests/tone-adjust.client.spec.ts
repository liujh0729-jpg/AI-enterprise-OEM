import { describe, expect, it } from 'vitest'
import {
  applyDenoise,
  applyExposure,
  applyShadowsHighlights,
  applyUnsharpMask,
  applyVibrance,
} from '../src/client/editor/tone-adjust.ts'

type Rgba = readonly [red: number, green: number, blue: number, alpha: number]

function flat(width: number, height: number, color: Rgba): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels[offset] = color[0]
    pixels[offset + 1] = color[1]
    pixels[offset + 2] = color[2]
    pixels[offset + 3] = color[3]
  }
  return pixels
}

function write(pixels: Uint8ClampedArray, width: number, x: number, y: number, color: Rgba): void {
  const offset = (y * width + x) * 4
  pixels[offset] = color[0]
  pixels[offset + 1] = color[1]
  pixels[offset + 2] = color[2]
  pixels[offset + 3] = color[3]
}

function bytes(pixels: Uint8ClampedArray): number[] {
  return Array.from(pixels)
}

function alphas(pixels: Uint8ClampedArray): number[] {
  const values: number[] = []
  for (let index = 3; index < pixels.length; index += 4) values.push(pixels[index] ?? -1)
  return values
}

function grayRow(levels: readonly number[], alpha = 255): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(levels.length * 4)
  levels.forEach((level, index) =>{  write(pixels, levels.length, index, 0, [level, level, level, alpha]) })
  return pixels
}

describe('applyExposure', () => {
  it('doubles and halves the levels by one stop', () => {
    const up = Uint8ClampedArray.from([100, 50, 25, 255])
    applyExposure(up, 1)
    expect(bytes(up)).toEqual([200, 100, 50, 255])

    const down = Uint8ClampedArray.from([120, 60, 10, 9])
    applyExposure(down, -1)
    expect(bytes(down)).toEqual([60, 30, 5, 9])
  })

  it('writes the buffer in place and reports nothing', () => {
    const data = Uint8ClampedArray.from([10, 20, 30, 40])
    const before = bytes(data)
    // oxlint-disable-next-line typescript/no-confusing-void-expression -- 断言写入型 API 就地修改后不返回值
    expect(applyExposure(data, 1)).toBeUndefined()
    expect(bytes(data)).not.toEqual(before)
  })

  it('clamps the result into the byte range', () => {
    const bright = Uint8ClampedArray.from([255, 200, 0, 255])
    applyExposure(bright, 10)
    expect(bytes(bright)).toEqual([255, 255, 0, 255])

    const dark = Uint8ClampedArray.from([255, 200, 1, 255])
    applyExposure(dark, -10)
    expect(bytes(dark)).toEqual([0, 0, 0, 255])
  })

  it('treats zero and non-finite exposure as no change', () => {
    for (const exposure of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
      const data = Uint8ClampedArray.from([10, 20, 30, 40])
      applyExposure(data, exposure)
      expect(bytes(data)).toEqual([10, 20, 30, 40])
    }
  })

  it('leaves alpha and trailing bytes of an incomplete pixel alone', () => {
    const data = Uint8ClampedArray.from([10, 20, 30, 40, 99])
    applyExposure(data, 1)
    expect(bytes(data)).toEqual([20, 40, 60, 40, 99])
  })
})

describe('applyShadowsHighlights', () => {
  it('lifts a black pixel and leaves white alone at full shadow strength', () => {
    const black = Uint8ClampedArray.from([0, 0, 0, 255])
    applyShadowsHighlights(black, 100, 0)
    expect(bytes(black)).toEqual([128, 128, 128, 255])

    const white = Uint8ClampedArray.from([255, 255, 255, 17])
    applyShadowsHighlights(white, 100, 0)
    expect(bytes(white)).toEqual([255, 255, 255, 17])
  })

  it('recovers white and leaves black alone at full highlight strength', () => {
    const white = Uint8ClampedArray.from([255, 255, 255, 255])
    applyShadowsHighlights(white, 0, 100)
    expect(bytes(white)).toEqual([127, 127, 127, 255])

    const black = Uint8ClampedArray.from([0, 0, 0, 3])
    applyShadowsHighlights(black, 0, 100)
    expect(bytes(black)).toEqual([0, 0, 0, 3])
  })

  it('moves dark pixels further than midtones and midtones further than highlights', () => {
    const dark = Uint8ClampedArray.from([0, 0, 0, 255])
    const middle = Uint8ClampedArray.from([128, 128, 128, 255])
    applyShadowsHighlights(dark, 100, 0)
    applyShadowsHighlights(middle, 100, 0)
    const darkDelta = (dark[0] ?? 0) - 0
    const middleDelta = (middle[0] ?? 0) - 128
    expect(darkDelta).toBe(128)
    expect(middleDelta).toBeGreaterThan(0)
    expect(darkDelta).toBeGreaterThan(middleDelta)
  })

  it('darkens shadows for a negative amount', () => {
    const data = Uint8ClampedArray.from([100, 100, 100, 255])
    applyShadowsHighlights(data, -100, 0)
    expect(data[0]).toBe(53)
    expect(data[0] ?? 0).toBeLessThan(100)
  })

  it('brightens highlights for a negative amount', () => {
    const data = Uint8ClampedArray.from([128, 128, 128, 255])
    applyShadowsHighlights(data, 0, -100)
    expect(data[0]).toBe(160)
  })

  it('clamps a slider beyond the documented range', () => {
    const lifted = Uint8ClampedArray.from([0, 0, 0, 255])
    applyShadowsHighlights(lifted, 500, 0)
    expect(lifted[0]).toBe(128)

    const recovered = Uint8ClampedArray.from([255, 255, 255, 255])
    applyShadowsHighlights(recovered, 0, -500)
    expect(recovered[0]).toBe(255)
  })

  it('changes nothing for neutral or non-finite amounts', () => {
    for (const [shadows, highlights] of [[0, 0], [Number.NaN, 0], [0, Number.NaN]] as Array<[number, number]>) {
      const data = Uint8ClampedArray.from([12, 90, 200, 128])
      applyShadowsHighlights(data, shadows, highlights)
      expect(bytes(data)).toEqual([12, 90, 200, 128])
    }
  })

  it('keeps a uniform image uniform and leaves the alpha byte alone', () => {
    const data = flat(4, 4, [90, 90, 90, 33])
    applyShadowsHighlights(data, 60, 40)
    expect(alphas(data)).toEqual(Array.from({ length: 16 }, () => 33))
    const first = data[0]
    for (let offset = 0; offset < data.length; offset += 4) expect(data[offset]).toBe(first)
    expect(first).not.toBe(90)
  })
})

describe('applyVibrance', () => {
  it('does not move grey pixels', () => {
    const data = Uint8ClampedArray.from([128, 128, 128, 255, 0, 0, 0, 255])
    const before = bytes(data)
    applyVibrance(data, 100)
    expect(bytes(data)).toEqual(before)
  })

  it('leaves a fully saturated pixel alone', () => {
    const data = Uint8ClampedArray.from([255, 0, 0, 255])
    applyVibrance(data, 100)
    expect(bytes(data)).toEqual([255, 0, 0, 255])
  })

  it('widens the chroma of a muted pixel', () => {
    const data = Uint8ClampedArray.from([140, 128, 128, 255])
    applyVibrance(data, 100)
    expect(bytes(data)).toEqual([145, 123, 123, 255])
    expect((data[0] ?? 0) - (data[1] ?? 0)).toBeGreaterThan(12)
  })

  it('narrows the chroma of a muted pixel for a negative amount', () => {
    const data = Uint8ClampedArray.from([140, 128, 128, 255])
    applyVibrance(data, -100)
    expect(bytes(data)).toEqual([135, 133, 133, 255])
    expect((data[0] ?? 0) - (data[1] ?? 0)).toBeLessThan(12)
  })

  it('changes nothing for zero or non-finite amounts', () => {
    for (const amount of [0, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const data = Uint8ClampedArray.from([140, 128, 128, 255])
      applyVibrance(data, amount)
      expect(bytes(data)).toEqual([140, 128, 128, 255])
    }
  })

  it('preserves alpha and trailing bytes while writing in place', () => {
    const data = Uint8ClampedArray.from([140, 128, 128, 66, 9, 9])
    applyVibrance(data, 80)
    expect(data).toHaveLength(6)
    expect(data[3]).toBe(66)
    expect([data[4], data[5]]).toEqual([9, 9])
    expect(data[0]).not.toBe(140)
  })
})

describe('applyUnsharpMask', () => {
  it('returns a distinct unchanged copy for a uniform image', () => {
    const pixels = flat(5, 5, [120, 130, 140, 255])
    const out = applyUnsharpMask(pixels, 5, 5, 1, 100, 0)
    expect(out).toBeInstanceOf(Uint8ClampedArray)
    expect(out).not.toBe(pixels)
    expect(bytes(out)).toEqual(bytes(pixels))
  })

  it('steepens both sides of an edge', () => {
    const pixels = grayRow([50, 50, 50, 200, 200])
    const out = applyUnsharpMask(pixels, 5, 1, 1, 100, 0)
    expect(bytes(out)).toEqual([
      50, 50, 50, 255,
      50, 50, 50, 255,
      0, 0, 0, 255,
      250, 250, 250, 255,
      200, 200, 200, 255,
    ])
  })

  it('skips detail under the threshold', () => {
    const pixels = grayRow([100, 110, 140, 150])
    expect(bytes(applyUnsharpMask(pixels, 4, 1, 1, 100, 10))).toEqual(bytes(pixels))
    expect(bytes(applyUnsharpMask(pixels, 4, 1, 1, 100, 0))).not.toEqual(bytes(pixels))
  })

  it('clamps the amount and treats zero or negative amounts as no change', () => {
    const pixels = grayRow([50, 50, 50, 200, 200])
    expect(bytes(applyUnsharpMask(pixels, 5, 1, 1, 300, 0))).toEqual(bytes(applyUnsharpMask(pixels, 5, 1, 1, 500, 0)))
    for (const amount of [0, -100, Number.NaN]) {
      const out = applyUnsharpMask(pixels, 5, 1, 1, amount, 0)
      expect(out).not.toBe(pixels)
      expect(bytes(out)).toEqual(bytes(pixels))
    }
  })

  it('clamps the radius to at least one pixel', () => {
    const pixels = grayRow([50, 50, 50, 200, 200])
    const one = applyUnsharpMask(pixels, 5, 1, 1, 100, 0)
    expect(bytes(applyUnsharpMask(pixels, 5, 1, 0, 100, 0))).toEqual(bytes(one))
    expect(bytes(applyUnsharpMask(pixels, 5, 1, -3, 100, 0))).toEqual(bytes(one))
    expect(bytes(applyUnsharpMask(pixels, 5, 1, Number.NaN, 100, 0))).toEqual(bytes(one))
  })

  it('blurs further with a larger radius', () => {
    const pixels = grayRow([100, 130, 160, 120, 180, 110, 140, 170])
    const narrow = applyUnsharpMask(pixels, 8, 1, 1, 100, 0)
    const wide = applyUnsharpMask(pixels, 8, 1, 3, 100, 0)
    expect(bytes(narrow)).not.toEqual(bytes(wide))
    expect(bytes(narrow)).not.toEqual(bytes(pixels))
    expect(bytes(wide)).not.toEqual(bytes(pixels))
  })

  it('preserves alpha, the source buffer, and trailing bytes', () => {
    const pixels = Uint8ClampedArray.from([50, 50, 50, 11, 200, 200, 200, 22, 200, 200, 200, 33])
    const before = bytes(pixels)
    const out = applyUnsharpMask(pixels, 3, 1, 1, 100, 0)
    expect(alphas(out)).toEqual([11, 22, 33])
    expect(bytes(pixels)).toEqual(before)

    const trailing = Uint8ClampedArray.from([0, 0, 0, 255, 9])
    expect(applyUnsharpMask(trailing, 1, 1, 1, 100, 0)).toHaveLength(5)
  })

  it('returns an unchanged copy for an invalid grid', () => {
    const pixels = grayRow([50, 200])
    for (const [width, height, buffer] of [
      [0, 1, pixels],
      [1, 0, pixels],
      [2.5, 1, pixels],
      [4, 1, pixels],
      [2, 1, Uint8ClampedArray.from([1, 2, 3])],
    ] as Array<[number, number, Uint8ClampedArray]>) {
      const out = applyUnsharpMask(buffer, width, height, 1, 100, 0)
      expect(out).not.toBe(buffer)
      expect(bytes(out)).toEqual(bytes(buffer))
    }
  })
})

describe('applyDenoise', () => {
  it('returns a distinct unchanged copy for a uniform image', () => {
    const pixels = flat(4, 4, [90, 120, 60, 255])
    const out = applyDenoise(pixels, 4, 4, 100)
    expect(out).not.toBe(pixels)
    expect(bytes(out)).toEqual(bytes(pixels))
  })

  it('averages a neighbour inside the edge limit', () => {
    const pixels = flat(3, 3, [100, 100, 100, 255])
    write(pixels, 3, 2, 2, [130, 130, 130, 255])
    const out = applyDenoise(pixels, 3, 3, 100)
    expect(out[(1 * 3 + 1) * 4]).toBe(103)
    expect(out[(2 * 3 + 2) * 4]).toBe(108)
  })

  it('keeps a hard edge intact', () => {
    const pixels = grayRow([0, 0, 255])
    expect(bytes(applyDenoise(pixels, 3, 1, 100))).toEqual(bytes(pixels))
  })

  it('scales the blend with the strength', () => {
    const pixels = flat(3, 3, [100, 100, 100, 255])
    write(pixels, 3, 2, 2, [130, 130, 130, 255])
    expect(bytes(applyDenoise(pixels, 3, 3, 50))).not.toEqual(bytes(applyDenoise(pixels, 3, 3, 100)))
    expect(bytes(applyDenoise(pixels, 3, 3, 500))).toEqual(bytes(applyDenoise(pixels, 3, 3, 100)))
  })

  it('changes nothing at zero or a non-finite strength', () => {
    const pixels = flat(2, 2, [10, 20, 30, 200])
    write(pixels, 2, 1, 1, [60, 70, 80, 200])
    for (const strength of [0, -20, Number.NaN]) {
      const out = applyDenoise(pixels, 2, 2, strength)
      expect(out).not.toBe(pixels)
      expect(bytes(out)).toEqual(bytes(pixels))
    }
  })

  it('leaves fully transparent pixels alone and never writes alpha', () => {
    const pixels = Uint8ClampedArray.from([100, 100, 100, 255, 0, 0, 0, 0, 120, 120, 120, 128])
    const before = bytes(pixels)
    const out = applyDenoise(pixels, 3, 1, 100)
    expect(out[3]).toBe(255)
    expect(out[7]).toBe(0)
    expect(out[11]).toBe(128)
    expect([out[4], out[5], out[6]]).toEqual([0, 0, 0])
    expect(bytes(pixels)).toEqual(before)
    expect(out).not.toBe(pixels)
  })

  it('returns an unchanged copy for an invalid grid', () => {
    const pixels = grayRow([10, 200])
    for (const [width, height, buffer] of [
      [0, 1, pixels],
      [1, 0, pixels],
      [-2, 1, pixels],
      [3, 1, pixels],
      [2, 1, Uint8ClampedArray.from([9, 9])],
    ] as Array<[number, number, Uint8ClampedArray]>) {
      const out = applyDenoise(buffer, width, height, 100)
      expect(out).not.toBe(buffer)
      expect(bytes(out)).toEqual(bytes(buffer))
    }
  })
})
