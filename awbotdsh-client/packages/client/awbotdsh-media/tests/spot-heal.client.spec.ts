import { describe, expect, it } from 'vitest'
import { healPatch, sampleRingColor } from '../src/client/editor/spot-heal.ts'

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

function rgbaAt(pixels: Uint8ClampedArray, width: number, x: number, y: number): number[] {
  const offset = (y * width + x) * 4
  return [pixels[offset] ?? -1, pixels[offset + 1] ?? -1, pixels[offset + 2] ?? -1, pixels[offset + 3] ?? -1]
}

function bytes(pixels: Uint8ClampedArray): number[] {
  return Array.from(pixels)
}

const BACKDROP: Rgba = [200, 100, 50, 255]
const INK: Rgba = [0, 0, 0, 255]

describe('sampleRingColor', () => {
  it('averages the uniform ring around a point', () => {
    const pixels = flat(5, 5, [100, 150, 200, 255])
    expect(sampleRingColor(pixels, 5, 5, 2, 2, 1, 2)).toEqual({ r: 100, g: 150, b: 200, a: 255 })
  })

  it('takes the outer radius border and ignores the touched pixels', () => {
    const pixels = Uint8ClampedArray.from([10, 10, 10, 255, 250, 250, 250, 255, 250, 250, 250, 255, 40, 40, 40, 255])
    expect(sampleRingColor(pixels, 4, 1, 1.5, 0, 1, 1.5)).toEqual({ r: 25, g: 25, b: 25, a: 255 })
  })

  it('skips fully transparent pixels', () => {
    const pixels = flat(3, 3, [50, 60, 70, 255])
    write(pixels, 3, 1, 1, [50, 60, 70, 255])
    write(pixels, 3, 0, 1, [255, 0, 0, 0])
    expect(sampleRingColor(pixels, 3, 3, 1, 1, 1, 1)).toEqual({ r: 50, g: 60, b: 70, a: 255 })
  })

  it('averages alpha over the sampled pixels', () => {
    const pixels = flat(3, 1, [90, 90, 90, 100])
    write(pixels, 3, 2, 0, [90, 90, 90, 200])
    expect(sampleRingColor(pixels, 3, 1, 1, 0, 1, 1)).toEqual({ r: 90, g: 90, b: 90, a: 150 })
  })

  it('falls back to the centre pixel when the ring is empty', () => {
    const pixels = flat(3, 3, [0, 0, 0, 0])
    write(pixels, 3, 1, 1, [10, 20, 30, 255])
    expect(sampleRingColor(pixels, 3, 3, 1, 1, 1, 2)).toEqual({ r: 10, g: 20, b: 30, a: 255 })
  })

  it('returns transparent black when nothing is in bounds and nothing is sampled', () => {
    const pixels = flat(3, 3, [10, 20, 30, 255])
    expect(sampleRingColor(pixels, 3, 3, -5, -5, 0, 3)).toEqual({ r: 0, g: 0, b: 0, a: 0 })
    expect(sampleRingColor(pixels, 3, 3, Number.NaN, 1, 0, 3)).toEqual({ r: 0, g: 0, b: 0, a: 0 })
  })

  it('returns transparent black for an invalid grid', () => {
    const pixels = flat(2, 2, [10, 20, 30, 255])
    for (const [width, height, buffer] of [
      [0, 2, pixels],
      [2, 0, pixels],
      [1.5, 2, pixels],
      [4, 4, pixels],
    ] as Array<[number, number, Uint8ClampedArray]>) {
      expect(sampleRingColor(buffer, width, height, 0, 0, 0, 2)).toEqual({ r: 0, g: 0, b: 0, a: 0 })
    }
  })

  it('raises an outer radius below the inner radius and treats a non-finite radius as zero', () => {
    const pixels = flat(5, 5, [70, 80, 90, 255])
    expect(sampleRingColor(pixels, 5, 5, 2, 2, 5, 1)).toEqual({ r: 70, g: 80, b: 90, a: 255 })
    expect(sampleRingColor(pixels, 5, 5, 2, 2, Number.NaN, Number.POSITIVE_INFINITY)).toEqual({
      r: 70, g: 80, b: 90, a: 255,
    })
  })

  it('never writes the source buffer', () => {
    const pixels = flat(3, 3, [10, 20, 30, 255])
    const before = bytes(pixels)
    sampleRingColor(pixels, 3, 3, 1, 1, 1, 1)
    expect(bytes(pixels)).toEqual(before)
  })
})

describe('healPatch', () => {
  it('returns a new buffer and leaves a uniform image unchanged at full strength', () => {
    const pixels = flat(9, 9, [120, 130, 140, 255])
    const out = healPatch(pixels, 9, 9, 4, 4, 3, 1)
    expect(out).toBeInstanceOf(Uint8ClampedArray)
    expect(out).not.toBe(pixels)
    expect(bytes(out)).toEqual(bytes(pixels))
  })

  it('replaces the patch centre with the surrounding ring colour', () => {
    const pixels = flat(9, 9, BACKDROP)
    for (let y = 3; y <= 5; y += 1) {
      for (let x = 3; x <= 5; x += 1) write(pixels, 9, x, y, INK)
    }
    const before = bytes(pixels)
    const out = healPatch(pixels, 9, 9, 4, 4, 3, 1)
    expect(rgbaAt(out, 9, 4, 4)).toEqual([200, 100, 50, 255])
    expect(rgbaAt(out, 9, 5, 4)[0]).toBeGreaterThan(0)
    expect(bytes(pixels)).toEqual(before)
  })

  it('falls off smoothly from the centre to the patch rim', () => {
    const pixels = flat(11, 1, BACKDROP)
    for (const x of [4, 5, 6]) write(pixels, 11, x, 0, INK)
    const out = healPatch(pixels, 11, 1, 5, 0, 2, 1)
    expect(rgbaAt(out, 11, 5, 0)).toEqual([200, 100, 50, 255])
    expect(rgbaAt(out, 11, 4, 0)).toEqual([100, 50, 25, 255])
    expect(rgbaAt(out, 11, 6, 0)).toEqual([100, 50, 25, 255])
    expect(rgbaAt(out, 11, 3, 0)).toEqual([200, 100, 50, 255])
    expect(rgbaAt(out, 11, 7, 0)).toEqual([200, 100, 50, 255])
    expect(rgbaAt(out, 11, 0, 0)).toEqual([200, 100, 50, 255])
  })

  it('scales the blend down with strength', () => {
    const pixels = flat(11, 1, BACKDROP)
    for (const x of [4, 5, 6]) write(pixels, 11, x, 0, INK)
    const half = healPatch(pixels, 11, 1, 5, 0, 2, 0.5)
    const full = healPatch(pixels, 11, 1, 5, 0, 2, 1)
    expect(rgbaAt(half, 11, 5, 0)).toEqual([100, 50, 25, 255])
    expect(rgbaAt(full, 11, 5, 0)).toEqual([200, 100, 50, 255])
  })

  it('returns an unchanged copy for zero radius or zero strength', () => {
    const pixels = flat(5, 5, [30, 40, 50, 255])
    write(pixels, 5, 2, 2, INK)
    for (const out of [
      healPatch(pixels, 5, 5, 2, 2, 0, 1),
      healPatch(pixels, 5, 5, 2, 2, -4, 1),
      healPatch(pixels, 5, 5, 2, 2, 2, 0),
      healPatch(pixels, 5, 5, 2, 2, 2, Number.NaN),
      healPatch(pixels, 5, 5, 2, 2, Number.NaN, 1),
    ]) {
      expect(out).not.toBe(pixels)
      expect(bytes(out)).toEqual(bytes(pixels))
    }
  })

  it('clamps a strength above one instead of overshooting', () => {
    const pixels = flat(11, 1, BACKDROP)
    for (const x of [4, 5, 6]) write(pixels, 11, x, 0, INK)
    expect(bytes(healPatch(pixels, 11, 1, 5, 0, 2, 3))).toEqual(bytes(healPatch(pixels, 11, 1, 5, 0, 2, 1)))
  })

  it('heals nothing for a centre outside the image', () => {
    const pixels = flat(5, 5, [30, 40, 50, 255])
    write(pixels, 5, 4, 4, INK)
    const before = bytes(pixels)
    for (const [centerX, centerY] of [[5, 2], [-1, 2], [2, -0.5], [2, 5], [Number.NaN, 2]] as Array<[number, number]>) {
      const out = healPatch(pixels, 5, 5, centerX, centerY, 2, 1)
      expect(out).not.toBe(pixels)
      expect(bytes(out)).toEqual(before)
    }
  })

  it('keeps alpha and returns opaque pixels untouched on a fully transparent layer', () => {
    const pixels = flat(5, 5, [0, 0, 0, 0])
    write(pixels, 5, 2, 2, [0, 0, 0, 255])
    const out = healPatch(pixels, 5, 5, 2, 2, 2, 1)
    expect(bytes(out)).toEqual(bytes(pixels))

    const opaque = flat(5, 5, [10, 20, 30, 255])
    write(opaque, 5, 2, 2, [0, 0, 0, 255])
    const healed = healPatch(opaque, 5, 5, 2, 2, 2, 1)
    for (let index = 3; index < healed.length; index += 4) expect(healed[index]).toBe(255)
  })

  it('keeps every alpha byte while blending colour', () => {
    const pixels = flat(5, 5, [10, 20, 30, 200])
    write(pixels, 5, 2, 2, [0, 0, 0, 40])
    const before = bytes(pixels)
    const out = healPatch(pixels, 5, 5, 2, 2, 2, 1)
    expect(rgbaAt(out, 5, 2, 2)).toEqual([10, 20, 30, 40])
    expect(bytes(pixels)).toEqual(before)
  })

  it('handles an oversized radius and stays deterministic', () => {
    const pixels = flat(5, 5, BACKDROP)
    write(pixels, 5, 2, 2, INK)
    const first = healPatch(pixels, 5, 5, 2, 2, 500, 1)
    const repeat = healPatch(pixels, 5, 5, 2, 2, 500, 1)
    expect(bytes(first)).toEqual(bytes(repeat))
    expect(bytes(first)).not.toEqual(bytes(pixels))
    expect(rgbaAt(first, 5, 2, 2)).toEqual([0, 0, 0, 255])
    expect(rgbaAt(first, 5, 0, 0)[0]).toBeLessThanOrEqual(1)
    expect(rgbaAt(first, 5, 4, 4)[0]).toBeLessThanOrEqual(1)
    for (let index = 3; index < first.length; index += 4) expect(first[index]).toBe(255)
  })

  it('returns an unchanged copy for an invalid grid', () => {
    const pixels = flat(2, 2, [30, 40, 50, 255])
    for (const [width, height, buffer] of [
      [0, 2, pixels],
      [2, 0, pixels],
      [2, 3, pixels],
      [2, 2, Uint8ClampedArray.from([1, 2, 3])],
    ] as Array<[number, number, Uint8ClampedArray]>) {
      const out = healPatch(buffer, width, height, 0, 0, 1, 1)
      expect(out).not.toBe(buffer)
      expect(bytes(out)).toEqual(bytes(buffer))
    }
  })
})
