import { describe, expect, it } from 'vitest'
import {
  applyChannelVisibility,
  channelCoverage,
  channelHistogram,
  type ChannelVisibility,
} from '../src/client/editor/channel-view.ts'

const ALL_VISIBLE: ChannelVisibility = { r: true, g: true, b: true }

/** Rec. 709 luma of an RGB triple, rounded into a 0..255 bucket. */
function lumaBucket(r: number, g: number, b: number): number {
  return Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)
}

function bytes(pixels: Uint8ClampedArray): number[] {
  return Array.from(pixels)
}

/** A single RGBA pixel. */
function pixel(r: number, g: number, b: number, a = 255): Uint8ClampedArray {
  return Uint8ClampedArray.from([r, g, b, a])
}

/** Concatenate RGBA byte groups into one buffer. */
function image(...pixels: Uint8ClampedArray[]): Uint8ClampedArray {
  return Uint8ClampedArray.from(pixels.flatMap(bytes))
}

function rgbaAt(pixels: Uint8ClampedArray, index: number): number[] {
  const offset = index * 4
  return [
    pixels[offset] ?? -1,
    pixels[offset + 1] ?? -1,
    pixels[offset + 2] ?? -1,
    pixels[offset + 3] ?? -1,
  ]
}

/** Total pixels counted by a histogram, including the transparent ones it skips. */
function total(counts: Uint32Array): number {
  let sum = 0
  for (const count of counts) sum += count
  return sum
}

describe('applyChannelVisibility', () => {
  it('zeros each hidden channel and leaves the others untouched', () => {
    const source = image(pixel(10, 20, 30), pixel(200, 100, 50))
    expect(bytes(applyChannelVisibility(source, { ...ALL_VISIBLE, r: false })))
      .toEqual([0, 20, 30, 255, 0, 100, 50, 255])
    expect(bytes(applyChannelVisibility(source, { ...ALL_VISIBLE, g: false })))
      .toEqual([10, 0, 30, 255, 200, 0, 50, 255])
    expect(bytes(applyChannelVisibility(source, { ...ALL_VISIBLE, b: false })))
      .toEqual([10, 20, 0, 255, 200, 100, 0, 255])
  })

  it('zeros every color channel when nothing is visible', () => {
    const out = applyChannelVisibility(image(pixel(10, 20, 30), pixel(40, 50, 60)), { r: false, g: false, b: false })
    expect(bytes(out)).toEqual([0, 0, 0, 255, 0, 0, 0, 255])
  })

  it('returns an equal copy at a distinct reference when all channels are visible', () => {
    const source = image(pixel(12, 90, 200, 128), pixel(255, 0, 45, 7))
    const out = applyChannelVisibility(source, ALL_VISIBLE)
    expect(out).toBeInstanceOf(Uint8ClampedArray)
    expect(out).not.toBe(source)
    expect(bytes(out)).toEqual(bytes(source))
  })

  it('never mutates the source', () => {
    const source = image(pixel(10, 20, 30, 40))
    const before = bytes(source)
    applyChannelVisibility(source, { r: false, g: true, b: false })
    expect(bytes(source)).toEqual(before)
  })

  it('preserves alpha for every pixel, including transparent ones', () => {
    const source = image(pixel(9, 9, 9, 0), pixel(9, 9, 9, 128), pixel(9, 9, 9, 255))
    const out = applyChannelVisibility(source, { r: false, g: false, b: false })
    expect([out[0 + 3], out[4 + 3], out[8 + 3]]).toEqual([0, 128, 255])
  })

  it('keeps the length and trailing partial-pixel bytes of a ragged buffer', () => {
    const source = Uint8ClampedArray.from([10, 20, 30, 255, 7, 8])
    const out = applyChannelVisibility(source, { r: false, g: false, b: false })
    expect(out.length).toBe(source.length)
    expect(bytes(out)).toEqual([0, 0, 0, 255, 7, 8])
  })

  it('returns an empty buffer for a non-buffer source', () => {
    const out = applyChannelVisibility(undefined as unknown as Uint8ClampedArray, ALL_VISIBLE)
    expect(out.length).toBe(0)
  })
})

describe('channelHistogram', () => {
  it('returns 256 buckets and one count per opaque pixel', () => {
    const counts = channelHistogram(image(pixel(0, 0, 0), pixel(255, 255, 255)), 'r')
    expect(counts).toBeInstanceOf(Uint32Array)
    expect(counts.length).toBe(256)
    expect(counts[0]).toBe(1)
    expect(counts[255]).toBe(1)
    expect(total(counts)).toBe(2)
  })

  it('counts each color channel at its own level', () => {
    const source = image(pixel(10, 20, 30), pixel(10, 200, 30), pixel(120, 20, 30))
    expect(channelHistogram(source, 'r')[10]).toBe(2)
    expect(channelHistogram(source, 'r')[120]).toBe(1)
    expect(channelHistogram(source, 'g')[20]).toBe(2)
    expect(channelHistogram(source, 'g')[200]).toBe(1)
    expect(channelHistogram(source, 'b')[30]).toBe(3)
  })

  it('buckets luma by the Rec. 709 weights', () => {
    const black = channelHistogram(pixel(0, 0, 0), 'luma')
    const white = channelHistogram(pixel(255, 255, 255), 'luma')
    expect(black[0]).toBe(1)
    expect(white[255]).toBe(1)
    expect(channelHistogram(pixel(255, 0, 0), 'luma')[lumaBucket(255, 0, 0)]).toBe(1)
    expect(channelHistogram(pixel(0, 255, 0), 'luma')[lumaBucket(0, 255, 0)]).toBe(1)
    expect(channelHistogram(pixel(0, 0, 255), 'luma')[lumaBucket(0, 0, 255)]).toBe(1)
  })

  it('weights green above red above blue', () => {
    const red = channelHistogram(pixel(255, 0, 0), 'luma').indexOf(1)
    const green = channelHistogram(pixel(0, 255, 0), 'luma').indexOf(1)
    const blue = channelHistogram(pixel(0, 0, 255), 'luma').indexOf(1)
    expect(green).toBeGreaterThan(red)
    expect(red).toBeGreaterThan(blue)
  })

  it('ignores fully transparent pixels but keeps partial alpha', () => {
    const source = image(pixel(200, 0, 0, 0), pixel(200, 0, 0, 1), pixel(200, 0, 0, 0))
    const counts = channelHistogram(source, 'r')
    expect(total(counts)).toBe(1)
    expect(counts[200]).toBe(1)
  })

  it('returns zeroed buckets for empty and short buffers', () => {
    for (const source of [
      new Uint8ClampedArray(0),
      Uint8ClampedArray.from([1]),
      Uint8ClampedArray.from([1, 2]),
      Uint8ClampedArray.from([1, 2, 3]),
    ]) {
      const counts = channelHistogram(source, 'luma')
      expect(counts.length).toBe(256)
      expect(total(counts)).toBe(0)
    }
  })

  it('does not throw for a non-buffer source', () => {
    const counts = channelHistogram(null as unknown as Uint8ClampedArray, 'b')
    expect(counts.length).toBe(256)
    expect(total(counts)).toBe(0)
  })

  it('reads only whole pixels from a ragged buffer', () => {
    const counts = channelHistogram(Uint8ClampedArray.from([9, 9, 9, 255, 250, 250]), 'r')
    expect(counts[9]).toBe(1)
    expect(counts[250]).toBe(0)
    expect(total(counts)).toBe(1)
  })
})

describe('channelCoverage', () => {
  it('reports the fraction of opaque pixels above the default threshold', () => {
    const source = image(pixel(0, 0, 0), pixel(10, 0, 0), pixel(0, 0, 0), pixel(255, 0, 0))
    expect(channelCoverage(source, 'r')).toBe(0.5)
  })

  it('counts only pixels strictly above the threshold', () => {
    const source = image(pixel(99, 100, 101), pixel(100, 100, 100))
    expect(channelCoverage(source, 'r', 99)).toBe(0.5)
    expect(channelCoverage(source, 'r', 100)).toBe(0)
    expect(channelCoverage(source, 'g', 100)).toBe(0)
    expect(channelCoverage(source, 'b', 100)).toBe(0.5)
  })

  it('measures luma against the threshold', () => {
    const source = image(pixel(0, 0, 0), pixel(255, 255, 255))
    expect(channelCoverage(source, 'luma', 254)).toBe(0.5)
    expect(channelCoverage(source, 'luma', lumaBucket(255, 255, 255))).toBe(0)
  })

  it('excludes transparent pixels from both counts', () => {
    const source = image(pixel(255, 0, 0, 0), pixel(255, 0, 0, 255), pixel(0, 0, 0, 255))
    expect(channelCoverage(source, 'r', 200)).toBe(0.5)
  })

  it('returns 0 rather than NaN when nothing is measurable', () => {
    expect(channelCoverage(new Uint8ClampedArray(0), 'r')).toBe(0)
    expect(channelCoverage(image(pixel(255, 255, 255, 0)), 'r')).toBe(0)
    expect(channelCoverage(null as unknown as Uint8ClampedArray, 'luma')).toBe(0)
    expect(channelCoverage(Uint8ClampedArray.from([7, 8]), 'g')).toBe(0)
  })

  it('stays within 0..1 and treats a non-finite threshold as 0', () => {
    const source = image(pixel(0, 0, 0), pixel(255, 255, 255))
    expect(channelCoverage(source, 'r', Number.NaN)).toBe(0.5)
    expect(channelCoverage(source, 'r', 1000)).toBe(0)
    const all = channelCoverage(source, 'r', -1)
    expect(all).toBe(1)
    expect(channelCoverage(source, 'luma')).toBeGreaterThanOrEqual(0)
    expect(channelCoverage(source, 'luma')).toBeLessThanOrEqual(1)
  })
})

describe('channel isolation feeding measurement', () => {
  it('measures a zeroed channel as fully uncovered', () => {
    const source = image(pixel(200, 120, 40), pixel(30, 60, 90))
    const isolated = applyChannelVisibility(source, { ...ALL_VISIBLE, g: false })
    expect(rgbaAt(isolated, 0)).toEqual([200, 0, 40, 255])
    expect(total(channelHistogram(isolated, 'g'))).toBe(2)
    expect(channelHistogram(isolated, 'g')[0]).toBe(2)
    expect(channelCoverage(isolated, 'g')).toBe(0)
    expect(channelCoverage(isolated, 'r')).toBe(1)
  })
})
