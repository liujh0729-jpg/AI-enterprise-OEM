import { describe, expect, it } from 'vitest'
import {
  applyOrientationToCanvasSize,
  orientationTransform,
  readExif,
  type ExifOrientation,
} from '../src/client/editor/exif.ts'

/** One tag of a hand-built TIFF IFD. */
type RawEntry =
  | { tag: number; type: 2; text: string }
  | { tag: number; type: 3 | 4; values: number[] }
  | { tag: number; type: 5; values: Array<[number, number]> }

const TAG_IMAGE_WIDTH = 0x0100
const TAG_IMAGE_LENGTH = 0x0101
const TAG_MAKE = 0x010f
const TAG_MODEL = 0x0110
const TAG_ORIENTATION = 0x0112
const TAG_DATE_TIME = 0x0132
const TAG_EXIF_IFD = 0x8769
const TAG_EXPOSURE = 0x829a
const TAG_F_NUMBER = 0x829d
const TAG_ISO = 0x8827
const TAG_FOCAL_LENGTH = 0x920a

const encoder = new TextEncoder()

function payloadOf(entry: RawEntry, littleEndian: boolean): Uint8Array {
  if (entry.type === 2) return encoder.encode(`${entry.text}\0`)
  if (entry.type === 5) {
    const bytes = new Uint8Array(entry.values.length * 8)
    const view = new DataView(bytes.buffer)
    entry.values.forEach(([numerator, denominator], index) => {
      view.setUint32(index * 8, numerator, littleEndian)
      view.setUint32(index * 8 + 4, denominator, littleEndian)
    })
    return bytes
  }
  const width = entry.type === 3 ? 2 : 4
  const bytes = new Uint8Array(entry.values.length * width)
  const view = new DataView(bytes.buffer)
  entry.values.forEach((value, index) => {
    if (width === 2) view.setUint16(index * 2, value, littleEndian)
    else view.setUint32(index * 4, value, littleEndian)
  })
  return bytes
}

function countOf(entry: RawEntry): number {
  return entry.type === 2 ? encoder.encode(entry.text).length + 1 : entry.values.length
}

/** Bytes an IFD occupies: count word, 12 bytes per entry, next-IFD word. */
function ifdSize(count: number): number {
  return 2 + count * 12 + 4
}

/** Bytes stored after the IFDs for values that do not fit in four bytes. */
function tailSize(entries: RawEntry[], littleEndian: boolean): number {
  return entries.reduce((sum, entry) => {
    const length = payloadOf(entry, littleEndian).length
    return length > 4 ? sum + length : sum
  }, 0)
}

function writeIfd(
  bytes: Uint8Array,
  at: number,
  entries: RawEntry[],
  cursor: { value: number },
  littleEndian: boolean,
): void {
  const view = new DataView(bytes.buffer)
  view.setUint16(at, entries.length, littleEndian)
  entries.forEach((entry, index) => {
    const field = at + 2 + index * 12
    view.setUint16(field, entry.tag, littleEndian)
    view.setUint16(field + 2, entry.type, littleEndian)
    view.setUint32(field + 4, countOf(entry), littleEndian)
    const payload = payloadOf(entry, littleEndian)
    if (payload.length <= 4) {
      bytes.set(payload, field + 8)
      return
    }
    view.setUint32(field + 8, cursor.value, littleEndian)
    bytes.set(payload, cursor.value)
    cursor.value += payload.length
  })
  view.setUint32(at + 2 + entries.length * 12, 0, littleEndian)
}

/**
 * Build a TIFF stream with the given IFD0 tags and an optional Exif sub-IFD.
 *
 * Returns the encoded bytes plus the offsets the assertions need.
 */
function buildTiff(
  littleEndian: boolean,
  ifd0: RawEntry[],
  exif?: RawEntry[],
): { bytes: Uint8Array; ifd0End: number; dataStart: number } {
  const exifOffset = 8 + ifdSize(ifd0.length + (exif ? 1 : 0))
  const ifd0Entries: RawEntry[] = exif
    ? [...ifd0, { tag: TAG_EXIF_IFD, type: 4, values: [exifOffset] }]
    : ifd0
  const ifd0End = 8 + ifdSize(ifd0Entries.length)
  const dataStart = ifd0End + (exif ? ifdSize(exif.length) : 0)
  const total = dataStart + tailSize(ifd0Entries, littleEndian) + tailSize(exif ?? [], littleEndian)
  const bytes = new Uint8Array(total)
  const view = new DataView(bytes.buffer)

  bytes[0] = littleEndian ? 0x49 : 0x4d
  bytes[1] = littleEndian ? 0x49 : 0x4d
  if (littleEndian) {
    view.setUint16(2, 0x2a, true)
    view.setUint32(4, 8, true)
  } else {
    view.setUint16(2, 0x2a, false)
    view.setUint32(4, 8, false)
  }

  const cursor = { value: dataStart }
  writeIfd(bytes, 8, ifd0Entries, cursor, littleEndian)
  if (exif) writeIfd(bytes, exifOffset, exif, cursor, littleEndian)
  return { bytes, ifd0End, dataStart }
}

/** Wrap a TIFF payload in a JPEG stream with a JFIF APP0 before the Exif APP1. */
function buildJpeg(tiff: Uint8Array, { withExif = true } = {}): Uint8Array {
  const app0Length = 2 + 14
  const chunks: Uint8Array[] = [new Uint8Array([0xff, 0xd8])]
  const app0 = new Uint8Array(2 + app0Length)
  app0.set([0xff, 0xe0, 0x00, app0Length])
  app0.set(encoder.encode('JFIF\0'), 4)
  chunks.push(app0)
  if (withExif) {
    const app1Length = 2 + 6 + tiff.length
    const app1 = new Uint8Array(2 + app1Length)
    app1.set([0xff, 0xe1, (app1Length >> 8) & 0xff, app1Length & 0xff])
    app1.set(encoder.encode('Exif\0\0'), 4)
    app1.set(tiff, 10)
    chunks.push(app1)
  }
  chunks.push(new Uint8Array([0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]))
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const CAMERA_IFD0: RawEntry[] = [
  { tag: TAG_ORIENTATION, type: 3, values: [6] },
  { tag: TAG_IMAGE_WIDTH, type: 4, values: [4000] },
  { tag: TAG_IMAGE_LENGTH, type: 4, values: [3000] },
  { tag: TAG_MAKE, type: 2, text: 'Canon' },
  { tag: TAG_MODEL, type: 2, text: 'EOS R5' },
  { tag: TAG_DATE_TIME, type: 2, text: '2024:05:17 09:30:00' },
]

const CAMERA_EXIF: RawEntry[] = [
  { tag: TAG_EXPOSURE, type: 5, values: [[1, 250]] },
  { tag: TAG_F_NUMBER, type: 5, values: [[28, 10]] },
  { tag: TAG_ISO, type: 3, values: [400] },
  { tag: TAG_FOCAL_LENGTH, type: 5, values: [[85, 1]] },
]

describe('readExif on bare TIFF streams', () => {
  it('decodes a little-endian IFD0', () => {
    const info = readExif(buildTiff(true, CAMERA_IFD0).bytes)
    expect(info).toEqual({
      orientation: 6,
      width: 4000,
      height: 3000,
      make: 'Canon',
      model: 'EOS R5',
      dateTime: '2024:05:17 09:30:00',
    })
  })

  it('decodes a big-endian IFD0 with the same values', () => {
    const info = readExif(buildTiff(false, CAMERA_IFD0).bytes)
    expect(info).not.toBeNull()
    expect(info?.orientation).toBe(6)
    expect(info?.width).toBe(4000)
    expect(info?.height).toBe(3000)
    expect(info?.make).toBe('Canon')
    expect(info?.model).toBe('EOS R5')
  })

  it('reads EXIF exposure values from the sub-IFD in both byte orders', () => {
    for (const littleEndian of [true, false]) {
      const info = readExif(buildTiff(littleEndian, CAMERA_IFD0, CAMERA_EXIF).bytes)
      expect(info?.exposureTime).toBeCloseTo(1 / 250, 10)
      expect(info?.fNumber).toBeCloseTo(2.8, 10)
      expect(info?.iso).toBe(400)
      expect(info?.focalLength).toBe(85)
    }
  })

  it('accepts LONG-encoded ISO and ASCII SHORT values inside an Exif sub-IFD', () => {
    const info = readExif(
      buildTiff(true, [{ tag: TAG_ORIENTATION, type: 3, values: [3] }], [
        { tag: TAG_ISO, type: 4, values: [6400] },
      ]).bytes,
    )
    expect(info?.iso).toBe(6400)
    expect(info?.orientation).toBe(3)
  })
})

describe('readExif on JPEG streams', () => {
  it('walks past APP0 to the Exif APP1 segment', () => {
    const info = readExif(buildJpeg(buildTiff(false, CAMERA_IFD0).bytes))
    expect(info?.orientation).toBe(6)
    expect(info?.make).toBe('Canon')
  })

  it('returns null for a JPEG without an Exif APP1 segment', () => {
    const tiff = buildTiff(true, CAMERA_IFD0).bytes
    expect(readExif(buildJpeg(tiff, { withExif: false }))).toBeNull()
  })

  it('returns null when the APP1 length word overruns the file', () => {
    const tiff = buildTiff(true, CAMERA_IFD0).bytes
    const jpeg = buildJpeg(tiff)
    const app1 = jpeg.findIndex((byte, index) => byte === 0xff && jpeg[index + 1] === 0xe1)
    expect(app1).toBeGreaterThan(0)
    jpeg[app1 + 2] = 0xff
    jpeg[app1 + 3] = 0xff
    expect(readExif(jpeg)).toBeNull()
  })
})

describe('readExif defaults and tolerance', () => {
  it('leaves optional fields absent when the tags are missing', () => {
    const info = readExif(buildTiff(true, [{ tag: TAG_ORIENTATION, type: 3, values: [1] }]).bytes)
    expect(info).toEqual({ orientation: 1 })
    expect(info !== null && 'make' in info).toBe(false)
    expect(info !== null && 'exposureTime' in info).toBe(false)
  })

  it('defaults orientation to 1 when the tag is absent or out of range', () => {
    expect(readExif(buildTiff(true, [{ tag: TAG_IMAGE_WIDTH, type: 4, values: [10] }]).bytes))
      .toEqual({ orientation: 1, width: 10 })
    expect(readExif(buildTiff(true, [{ tag: TAG_ORIENTATION, type: 3, values: [9] }]).bytes))
      .toEqual({ orientation: 1 })
    expect(readExif(buildTiff(true, [{ tag: TAG_ORIENTATION, type: 3, values: [0] }]).bytes))
      .toEqual({ orientation: 1 })
  })

  it('drops a rational whose denominator is zero', () => {
    const info = readExif(
      buildTiff(true, [{ tag: TAG_ORIENTATION, type: 3, values: [1] }], [
        { tag: TAG_F_NUMBER, type: 5, values: [[0, 0]] },
        { tag: TAG_FOCAL_LENGTH, type: 5, values: [[50, 1]] },
      ]).bytes,
    )
    expect(info !== null && 'fNumber' in info).toBe(false)
    expect(info?.focalLength).toBe(50)
  })

  it('returns null for empty, non-EXIF, and unknown input', () => {
    expect(readExif(new Uint8Array(0))).toBeNull()
    expect(readExif(new Uint8Array([0x49, 0x49, 0x2a]))).toBeNull()
    expect(readExif(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])))
      .toBeNull()
    expect(readExif(new Uint8Array([0x4d, 0x4d, 0x00, 0x2a, 0xff, 0xff, 0xff, 0xff, 0x00, 0x00])))
      .toBeNull()
    expect(readExif(new Uint8Array(64).fill(0x41))).toBeNull()
  })

  it('keeps IFD0 values but drops ones pointing past a truncated buffer', () => {
    const built = buildTiff(true, [
      { tag: TAG_ORIENTATION, type: 3, values: [6] },
      { tag: TAG_MAKE, type: 2, text: 'Nikon Corporation' },
    ])
    const info = readExif(built.bytes.slice(0, built.ifd0End))
    expect(info?.orientation).toBe(6)
    expect(info !== null && 'make' in info).toBe(false)
  })

  it('returns null when the buffer ends inside the first IFD', () => {
    const { bytes } = buildTiff(true, CAMERA_IFD0, CAMERA_EXIF)
    expect(readExif(bytes.slice(0, 13))).toBeNull()
  })
})

describe('applyOrientationToCanvasSize', () => {
  it('keeps the stored size for direct orientations', () => {
    for (const orientation of [1, 2, 3, 4] as ExifOrientation[]) {
      expect(applyOrientationToCanvasSize(4000, 3000, orientation)).toEqual({ width: 4000, height: 3000 })
    }
  })

  it('swaps the axes for the quarter-turn orientations', () => {
    for (const orientation of [5, 6, 7, 8] as ExifOrientation[]) {
      expect(applyOrientationToCanvasSize(4000, 3000, orientation)).toEqual({ width: 3000, height: 4000 })
    }
  })
})

describe('orientationTransform', () => {
  it('maps every EXIF orientation to one rotate/flip step', () => {
    const expected: Record<ExifOrientation, { rotateDeg: number; flipX: boolean; flipY: boolean }> = {
      1: { rotateDeg: 0, flipX: false, flipY: false },
      2: { rotateDeg: 0, flipX: true, flipY: false },
      3: { rotateDeg: 180, flipX: false, flipY: false },
      4: { rotateDeg: 0, flipX: false, flipY: true },
      5: { rotateDeg: 90, flipX: true, flipY: false },
      6: { rotateDeg: 90, flipX: false, flipY: false },
      7: { rotateDeg: 90, flipX: true, flipY: true },
      8: { rotateDeg: 270, flipX: false, flipY: false },
    }
    for (const orientation of Object.keys(expected).map(Number) as ExifOrientation[]) {
      expect(orientationTransform(orientation)).toEqual(expected[orientation])
    }
  })

  it('only rotates in quarter turns that keep the image inside its box', () => {
    for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8] as ExifOrientation[]) {
      const transform = orientationTransform(orientation)
      expect([0, 90, 180, 270]).toContain(transform.rotateDeg)
      const quarterTurn = transform.rotateDeg % 180 === 90
      const size = applyOrientationToCanvasSize(4000, 3000, orientation)
      expect(quarterTurn).toBe(size.width === 3000 && size.height === 4000)
    }
  })
})
