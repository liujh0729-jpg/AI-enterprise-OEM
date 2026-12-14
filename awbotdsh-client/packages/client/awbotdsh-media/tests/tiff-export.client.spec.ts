import { describe, expect, it } from 'vitest'
import { encodeTiff, readTiffHeader, tiffPixelBytes } from '../src/client/editor/tiff-export.ts'

interface RawEntry {
  type: number
  count: number
  /** Absolute offset of the four-byte value/offset field. */
  field: number
}

const TAG_BITS_PER_SAMPLE = 258
const TAG_COMPRESSION = 259
const TAG_PHOTOMETRIC = 262
const TAG_IMAGE_DESCRIPTION = 270
const TAG_STRIP_OFFSETS = 273
const TAG_SAMPLES_PER_PIXEL = 277
const TAG_ROWS_PER_STRIP = 278
const TAG_STRIP_BYTE_COUNTS = 279
const TAG_X_RESOLUTION = 282
const TAG_Y_RESOLUTION = 283
const TAG_RESOLUTION_UNIT = 296
const TAG_SOFTWARE = 305
const TAG_EXTRA_SAMPLES = 338

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function ifdOffset(bytes: Uint8Array): number {
  return viewOf(bytes).getUint32(4, true)
}

function entriesOf(bytes: Uint8Array): Map<number, RawEntry> {
  const view = viewOf(bytes)
  const start = ifdOffset(bytes)
  const count = view.getUint16(start, true)
  const entries = new Map<number, RawEntry>()
  for (let index = 0; index < count; index += 1) {
    const at = start + 2 + index * 12
    entries.set(view.getUint16(at, true), {
      type: view.getUint16(at + 2, true),
      count: view.getUint32(at + 4, true),
      field: at + 8,
    })
  }
  return entries
}

function entry(bytes: Uint8Array, tag: number): RawEntry {
  const found = entriesOf(bytes).get(tag)
  if (!found) throw new Error(`missing tag ${tag}`)
  return found
}

/** SHORT value list, inline (count <= 2) or out-of-line. */
function shorts(bytes: Uint8Array, tag: number): number[] {
  const found = entry(bytes, tag)
  const view = viewOf(bytes)
  const at = found.count * 2 <= 4 ? found.field : view.getUint32(found.field, true)
  return Array.from({ length: found.count }, (_, index) => view.getUint16(at + index * 2, true))
}

function long(bytes: Uint8Array, tag: number): number {
  return viewOf(bytes).getUint32(entry(bytes, tag).field, true)
}

function rational(bytes: Uint8Array, tag: number): { numerator: number; denominator: number } {
  const at = viewOf(bytes).getUint32(entry(bytes, tag).field, true)
  const view = viewOf(bytes)
  return { numerator: view.getUint32(at, true), denominator: view.getUint32(at + 4, true) }
}

function ascii(bytes: Uint8Array, tag: number): string {
  const found = entry(bytes, tag)
  const view = viewOf(bytes)
  const at = found.count <= 4 ? found.field : view.getUint32(found.field, true)
  return new TextDecoder('latin1').decode(bytes.subarray(at, at + found.count))
}

function strip(bytes: Uint8Array): Uint8Array {
  const start = long(bytes, TAG_STRIP_OFFSETS)
  return bytes.subarray(start, start + long(bytes, TAG_STRIP_BYTE_COUNTS))
}

/** 2x2 RGBA: opaque red, half-transparent green, opaque blue, transparent dark. */
const RGBA_2X2 = new Uint8ClampedArray([
  255, 0, 0, 255,
  0, 255, 0, 128,
  0, 0, 255, 255,
  10, 20, 30, 0,
])

const RGB_2X2 = new Uint8ClampedArray([
  255, 0, 0,
  0, 255, 0,
  0, 0, 255,
  10, 20, 30,
])

function imageDataLike(data: Uint8ClampedArray, width: number, height: number): ImageData {
  return { data, width, height, colorSpace: 'srgb' } as unknown as ImageData
}

describe('tiffPixelBytes', () => {
  it('counts three or four bytes per pixel', () => {
    expect(tiffPixelBytes(4, 3, false)).toBe(36)
    expect(tiffPixelBytes(4, 3, true)).toBe(48)
  })
})

describe('encodeTiff header and IFD', () => {
  it('writes a little-endian header with magic 42 and a first IFD at offset 8', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2)
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x49, 0x49, 0x2a, 0x00])
    expect(viewOf(bytes).getUint16(2, true)).toBe(42)
    expect(ifdOffset(bytes)).toBe(8)
  })

  it('sorts IFD tags ascending and terminates the directory with a zero next-IFD offset', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2, { description: 'note' })
    const tags = [...entriesOf(bytes).keys()]
    expect(tags).toEqual([...tags].sort((left, right) => left - right))
    expect(tags).toContain(256)
    expect(tags).toContain(257)
    const view = viewOf(bytes)
    const count = view.getUint16(8, true)
    expect(view.getUint32(8 + 2 + count * 12, true)).toBe(0)
  })

  it('records dimensions, compression, and photometric interpretation', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2)
    expect(long(bytes, 256)).toBe(2)
    expect(long(bytes, 257)).toBe(2)
    expect(shorts(bytes, TAG_COMPRESSION)).toEqual([1])
    expect(shorts(bytes, TAG_PHOTOMETRIC)).toEqual([2])
    expect(long(bytes, TAG_ROWS_PER_STRIP)).toBe(2)
  })

  it('describes one strip whose offsets and byte counts agree with the payload', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2)
    const start = long(bytes, TAG_STRIP_OFFSETS)
    expect(start).toBeGreaterThanOrEqual(8)
    expect(start % 2).toBe(0)
    expect(long(bytes, TAG_STRIP_BYTE_COUNTS)).toBe(16)
    expect(start + 16).toBe(bytes.length)
    expect(long(bytes, TAG_STRIP_BYTE_COUNTS)).toBe(tiffPixelBytes(2, 2, true))
  })
})

describe('encodeTiff samples and strips', () => {
  it('writes RGBA samples verbatim when alpha is requested', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2, { alpha: true })
    expect(shorts(bytes, TAG_SAMPLES_PER_PIXEL)).toEqual([4])
    expect(shorts(bytes, TAG_BITS_PER_SAMPLE)).toEqual([8, 8, 8, 8])
    expect(shorts(bytes, TAG_EXTRA_SAMPLES)).toEqual([2])
    expect(Array.from(strip(bytes))).toEqual(Array.from(RGBA_2X2))
  })

  it('drops the alpha sample when it is disabled, keeping RGB order', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2, { alpha: false })
    expect(shorts(bytes, TAG_SAMPLES_PER_PIXEL)).toEqual([3])
    expect(shorts(bytes, TAG_BITS_PER_SAMPLE)).toEqual([8, 8, 8])
    expect(entriesOf(bytes).has(TAG_EXTRA_SAMPLES)).toBe(false)
    expect(Array.from(strip(bytes))).toEqual(Array.from(RGB_2X2))
    expect(long(bytes, TAG_STRIP_BYTE_COUNTS)).toBe(12)
  })

  it('defaults ImageData to RGBA even when every pixel is opaque', () => {
    const opaque = new Uint8ClampedArray([1, 2, 3, 255])
    const bytes = encodeTiff(imageDataLike(opaque, 1, 1), 1, 1)
    expect(shorts(bytes, TAG_SAMPLES_PER_PIXEL)).toEqual([4])
    expect(Array.from(strip(bytes))).toEqual([1, 2, 3, 255])
  })

  it('defaults a raw four-byte buffer to RGB only when it is fully opaque', () => {
    const opaque = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255])
    const opaqueBytes = encodeTiff(opaque, 2, 1)
    expect(shorts(opaqueBytes, TAG_SAMPLES_PER_PIXEL)).toEqual([3])
    expect(Array.from(strip(opaqueBytes))).toEqual([1, 2, 3, 4, 5, 6])

    const translucent = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 7])
    expect(shorts(encodeTiff(translucent, 2, 1), TAG_SAMPLES_PER_PIXEL)).toEqual([4])
  })

  it('treats a three-byte buffer as RGB', () => {
    const bytes = encodeTiff(RGB_2X2, 2, 2)
    expect(shorts(bytes, TAG_SAMPLES_PER_PIXEL)).toEqual([3])
    expect(entriesOf(bytes).has(TAG_EXTRA_SAMPLES)).toBe(false)
    expect(Array.from(strip(bytes))).toEqual(Array.from(RGB_2X2))
  })
})

describe('encodeTiff metadata', () => {
  it('defaults resolution to 72 dpi in whole inches', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2)
    expect(rational(bytes, TAG_X_RESOLUTION)).toEqual({ numerator: 72, denominator: 1 })
    expect(rational(bytes, TAG_Y_RESOLUTION)).toEqual({ numerator: 72, denominator: 1 })
    expect(shorts(bytes, TAG_RESOLUTION_UNIT)).toEqual([2])
  })

  it('writes the requested dpi to both axes', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2, { dpi: 300 })
    expect(rational(bytes, TAG_X_RESOLUTION)).toEqual({ numerator: 300, denominator: 1 })
    expect(rational(bytes, TAG_Y_RESOLUTION)).toEqual({ numerator: 300, denominator: 1 })
  })

  it('writes a NUL-terminated description and the software identity', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2, { description: 'Export TIFF' })
    expect(entry(bytes, TAG_IMAGE_DESCRIPTION).type).toBe(2)
    expect(entry(bytes, TAG_IMAGE_DESCRIPTION).count).toBe(12)
    expect(ascii(bytes, TAG_IMAGE_DESCRIPTION)).toBe('Export TIFF\0')
    expect(ascii(bytes, TAG_SOFTWARE)).toBe('awbotdsh-media\0')
  })

  it('omits the description tag when the text is blank', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2, { description: '   ' })
    expect(entriesOf(bytes).has(TAG_IMAGE_DESCRIPTION)).toBe(false)
  })
})

describe('readTiffHeader', () => {
  it('round-trips width, height, and alpha for both layouts', () => {
    expect(readTiffHeader(encodeTiff(RGBA_2X2, 2, 2, { alpha: true }))).toEqual({
      width: 2,
      height: 2,
      alpha: true,
    })
    const rgb = encodeTiff(RGB_2X2, 2, 2)
    expect(readTiffHeader(rgb)).toEqual({ width: 2, height: 2, alpha: false })
    const opaque = encodeTiff(imageDataLike(new Uint8ClampedArray([9, 8, 7, 255]), 1, 1), 1, 1)
    expect(readTiffHeader(opaque)).toEqual({ width: 1, height: 1, alpha: true })
  })

  it('reads larger dimensions back exactly', () => {
    const bytes = encodeTiff(new Uint8ClampedArray(320 * 240 * 4).fill(200), 320, 240)
    expect(readTiffHeader(bytes)).toEqual({ width: 320, height: 240, alpha: true })
  })

  it('rejects big-endian, bad magic, and truncated input', () => {
    const bytes = encodeTiff(RGBA_2X2, 2, 2)
    const bigEndian = bytes.slice()
    bigEndian[0] = 0x4d
    bigEndian[1] = 0x4d
    expect(() => readTiffHeader(bigEndian)).toThrow(/little-endian/)
    const badMagic = bytes.slice()
    badMagic[2] = 0
    badMagic[3] = 0
    expect(() => readTiffHeader(badMagic)).toThrow(/magic/)
    expect(() => readTiffHeader(bytes.subarray(0, 6))).toThrow(/header/)
    expect(() => readTiffHeader(bytes.subarray(0, 12))).toThrow(/past the end|ends first/)
  })
})

describe('encodeTiff input handling', () => {
  it('does not mutate the supplied pixels', () => {
    const source = new Uint8ClampedArray(RGBA_2X2)
    encodeTiff(source, 2, 2, { alpha: true, description: 'x' })
    expect(Array.from(source)).toEqual(Array.from(RGBA_2X2))

    const rgbSource = new Uint8ClampedArray(RGB_2X2)
    encodeTiff(rgbSource, 2, 2, { alpha: false })
    expect(Array.from(rgbSource)).toEqual(Array.from(RGB_2X2))

    const data = new Uint8ClampedArray([1, 2, 3, 4])
    const image = imageDataLike(data, 1, 1)
    encodeTiff(image, 1, 1)
    expect(Array.from(data)).toEqual([1, 2, 3, 4])
    expect(image.width).toBe(1)
    expect(image.height).toBe(1)
  })

  it('rejects dimensions outside the baseline range', () => {
    expect(() => encodeTiff(RGBA_2X2, 0, 2)).toThrow(RangeError)
    expect(() => encodeTiff(RGBA_2X2, 2, -1)).toThrow(RangeError)
    expect(() => encodeTiff(RGBA_2X2, 2.5, 2)).toThrow(/integer/)
    expect(() => encodeTiff(RGBA_2X2, 2, 65536)).toThrow(/between 1 and 65535/)
    expect(() => encodeTiff(RGBA_2X2, Number.NaN, 2)).toThrow(RangeError)
  })

  it('rejects a buffer whose length does not match the dimensions', () => {
    expect(() => encodeTiff(RGBA_2X2, 3, 3, { alpha: true })).toThrow(/does not match/)
    expect(() => encodeTiff(new Uint8ClampedArray(15), 2, 2, { alpha: false })).toThrow(/does not match/)
  })

  it('refuses alpha when the source carries only three channels', () => {
    expect(() => encodeTiff(RGB_2X2, 2, 2, { alpha: true })).toThrow(/alpha was requested/)
  })

  it('rejects a resolution that cannot be written', () => {
    expect(() => encodeTiff(RGBA_2X2, 2, 2, { dpi: 0 })).toThrow(/dpi/)
    expect(() => encodeTiff(RGBA_2X2, 2, 2, { dpi: Number.NaN })).toThrow(/dpi/)
    expect(() => encodeTiff(RGBA_2X2, 2, 2, { dpi: -72 })).toThrow(/dpi/)
  })
})
