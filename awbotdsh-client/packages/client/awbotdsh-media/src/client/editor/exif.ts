/**
 * Dependency-free EXIF reader for imported JPEG and TIFF files.
 *
 * The editor uses it to pre-rotate a loaded bitmap according to its capture
 * orientation and to surface camera metadata in the image information panel.
 * Every read is bounds-checked and malformed input yields `null` instead of an
 * exception, so a broken header never blocks opening a file.
 *
 * Only the tags the editor shows are decoded: orientation, pixel size, camera
 * make/model, capture time, and the four common exposure values.
 */

/** EXIF orientation value, 1..8, as defined by the TIFF Orientation tag. */
export type ExifOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8

/**
 * Metadata decoded from an image's EXIF block.
 *
 * `width` and `height` are the stored pixel dimensions, before the rotation
 * implied by `orientation` is applied; use {@link applyOrientationToCanvasSize}
 * for the displayed size.
 */
export interface ExifInfo {
  /** Display orientation, normalized to 1 (upright) when absent or invalid. */
  orientation: ExifOrientation
  /** Stored image width in pixels, when the TIFF `ImageWidth` tag is present. */
  width?: number
  /** Stored image height in pixels, when the TIFF `ImageLength` tag is present. */
  height?: number
  /** Camera manufacturer, e.g. `Canon`. */
  make?: string
  /** Camera model, e.g. `EOS R5`. */
  model?: string
  /** Capture timestamp in the file's own format, `YYYY:MM:DD HH:MM:SS`. */
  dateTime?: string
  /** Exposure time in seconds. */
  exposureTime?: number
  /** Lens aperture as an f-number, e.g. `2.8`. */
  fNumber?: number
  /** ISO sensitivity, e.g. `400`. */
  iso?: number
  /** Focal length in millimetres. */
  focalLength?: number
}

/** Byte-order marker read from the TIFF header. */
interface ByteOrder {
  littleEndian: boolean
}

/** One IFD entry, holding raw type/count plus where its value lives. */
interface IfdEntry {
  type: number
  count: number
  /** Absolute offset of the 4-byte value field inside the IFD entry. */
  fieldOffset: number
  /** Raw 4-byte value field, used as an offset when the value does not fit. */
  valueField: number
}

const TAG_IMAGE_WIDTH = 0x0100
const TAG_IMAGE_LENGTH = 0x0101
const TAG_MAKE = 0x010f
const TAG_MODEL = 0x0110
const TAG_ORIENTATION = 0x0112
const TAG_DATE_TIME = 0x0132
const TAG_EXIF_IFD = 0x8769

const TAG_EXPOSURE_TIME = 0x829a
const TAG_F_NUMBER = 0x829d
const TAG_ISO = 0x8827
const TAG_FOCAL_LENGTH = 0x920a

const TYPE_BYTE = 1
const TYPE_ASCII = 2
const TYPE_SHORT = 3
const TYPE_LONG = 4
const TYPE_RATIONAL = 5
const TYPE_SBYTE = 6
const TYPE_UNDEFINED = 7
const TYPE_SLONG = 9
const TYPE_SRATIONAL = 10

/** Bytes occupied by one value of each supported TIFF type. */
const TYPE_SIZES: Readonly<Record<number, number>> = {
  [TYPE_BYTE]: 1,
  [TYPE_ASCII]: 1,
  [TYPE_SHORT]: 2,
  [TYPE_LONG]: 4,
  [TYPE_RATIONAL]: 8,
  [TYPE_SBYTE]: 1,
  [TYPE_UNDEFINED]: 1,
  [TYPE_SLONG]: 4,
  [TYPE_SRATIONAL]: 8,
}

/** Longest metadata string accepted, in bytes; longer values are truncated. */
const MAX_STRING_BYTES = 256

/** Guards against hostile headers that point an IFD at itself. */
const MAX_IFD_ENTRIES = 512

/** Little-endian TIFF magic (`II`), big-endian magic is `MM`. */
function readByteOrder(bytes: Uint8Array, offset: number): ByteOrder | null {
  const b0 = bytes[offset]
  const b1 = bytes[offset + 1]
  const b2 = bytes[offset + 2]
  const b3 = bytes[offset + 3]
  if (b0 === undefined || b1 === undefined || b2 === undefined || b3 === undefined) return null
  if (b0 === 0x49 && b1 === 0x49 && b2 === 0x2a && b3 === 0x00) return { littleEndian: true }
  if (b0 === 0x4d && b1 === 0x4d && b2 === 0x00 && b3 === 0x2a) return { littleEndian: false }
  return null
}

/** Bounds-checked cursor over the TIFF payload. */
class TiffReader {
  private readonly view: DataView

  constructor(
    private readonly bytes: Uint8Array,
    readonly start: number,
    readonly littleEndian: boolean,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  /** Read a byte at an absolute TIFF-relative offset (already rebased). */
  u8(offset: number): number | undefined {
    if (offset < 0 || offset + 1 > this.bytes.byteLength) return undefined
    return this.view.getUint8(offset)
  }

  /** Read an unsigned 16-bit integer, or `undefined` when out of bounds. */
  u16(offset: number): number | undefined {
    if (offset < 0 || offset + 2 > this.bytes.byteLength) return undefined
    return this.view.getUint16(offset, this.littleEndian)
  }

  /** Read an unsigned 32-bit integer, or `undefined` when out of bounds. */
  u32(offset: number): number | undefined {
    if (offset < 0 || offset + 4 > this.bytes.byteLength) return undefined
    return this.view.getUint32(offset, this.littleEndian)
  }

  /** Read a signed 32-bit integer, or `undefined` when out of bounds. */
  s32(offset: number): number | undefined {
    if (offset < 0 || offset + 4 > this.bytes.byteLength) return undefined
    return this.view.getInt32(offset, this.littleEndian)
  }

  /** Byte length of the whole input buffer. */
  get length(): number {
    return this.bytes.byteLength
  }
}

/**
 * Collect the entries of the IFD that starts at `ifdOffset` (TIFF-relative).
 *
 * Entries are keyed by tag; the first occurrence of a tag wins.
 */
function readIfd(reader: TiffReader, ifdOffset: number): Map<number, IfdEntry> {
  const entries = new Map<number, IfdEntry>()
  const count = reader.u16(reader.start + ifdOffset)
  if (count === undefined) return entries
  const total = Math.min(count, MAX_IFD_ENTRIES)
  for (let index = 0; index < total; index += 1) {
    const fieldOffset = reader.start + ifdOffset + 2 + index * 12
    const tag = reader.u16(fieldOffset)
    const type = reader.u16(fieldOffset + 2)
    const valueCount = reader.u32(fieldOffset + 4)
    const valueField = reader.u32(fieldOffset + 8)
    if (tag === undefined || type === undefined || valueCount === undefined || valueField === undefined) break
    if (!entries.has(tag)) entries.set(tag, { type, count: valueCount, fieldOffset, valueField })
  }
  return entries
}

/** Absolute byte offset of an entry's value bytes, or `undefined` if truncated. */
function valueOffset(reader: TiffReader, entry: IfdEntry): number | undefined {
  const size = TYPE_SIZES[entry.type]
  if (size === undefined || entry.count === 0) return undefined
  const bytesNeeded = size * entry.count
  // Values of four bytes or fewer sit inline in the entry's value field.
  const offset = bytesNeeded <= 4 ? entry.fieldOffset + 8 : reader.start + entry.valueField
  if (offset < 0 || offset >= reader.length) return undefined
  return offset
}

/** Decode an ASCII tag, stopping at the first NUL and trimming padding. */
function readAscii(reader: TiffReader, entry: IfdEntry): string | undefined {
  if (entry.type !== TYPE_ASCII) return undefined
  const offset = valueOffset(reader, entry)
  if (offset === undefined) return undefined
  const limit = Math.min(entry.count, MAX_STRING_BYTES)
  let text = ''
  for (let index = 0; index < limit; index += 1) {
    const byte = reader.u8(offset + index)
    if (byte === undefined || byte === 0) break
    text += String.fromCharCode(byte)
  }
  const trimmed = text.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * Decode a single numeric tag value.
 *
 * Rationals are divided and yield `undefined` when the denominator is zero;
 * `ISO` arrives as SHORT, LONG, or (in some writers) a rational, so every
 * scalar family is accepted.
 */
function readNumber(reader: TiffReader, entry: IfdEntry): number | undefined {
  if (entry.count === 0) return undefined
  switch (entry.type) {
    case TYPE_BYTE:
    case TYPE_UNDEFINED:
    case TYPE_SBYTE: {
      const offset = valueOffset(reader, entry)
      return offset === undefined ? undefined : reader.u8(offset)
    }
    case TYPE_SHORT: {
      const offset = valueOffset(reader, entry)
      return offset === undefined ? undefined : reader.u16(offset)
    }
    case TYPE_LONG: {
      const offset = valueOffset(reader, entry)
      return offset === undefined ? undefined : reader.u32(offset)
    }
    case TYPE_SLONG: {
      const offset = valueOffset(reader, entry)
      return offset === undefined ? undefined : reader.s32(offset)
    }
    case TYPE_RATIONAL: {
      const offset = valueOffset(reader, entry)
      if (offset === undefined) return undefined
      const numerator = reader.u32(offset)
      const denominator = reader.u32(offset + 4)
      if (numerator === undefined || denominator === undefined || denominator === 0) return undefined
      return numerator / denominator
    }
    case TYPE_SRATIONAL: {
      const offset = valueOffset(reader, entry)
      if (offset === undefined) return undefined
      const numerator = reader.s32(offset)
      const denominator = reader.s32(offset + 4)
      if (numerator === undefined || denominator === undefined || denominator === 0) return undefined
      return numerator / denominator
    }
    default:
      return undefined
  }
}

/** Normalize any number to a valid orientation, defaulting to 1. */
function normalizeOrientation(value: number | undefined): ExifOrientation {
  if (value === undefined || !Number.isInteger(value) || value < 1 || value > 8) return 1
  return value as ExifOrientation
}

/** Parse a TIFF payload located at `start` inside `bytes`. */
function parseTiff(bytes: Uint8Array, start: number): ExifInfo | null {
  const order = readByteOrder(bytes, start)
  if (order === null) return null
  const reader = new TiffReader(bytes, start, order.littleEndian)
  const ifd0Offset = reader.u32(start + 4)
  if (ifd0Offset === undefined) return null
  const ifd0 = readIfd(reader, ifd0Offset)
  if (ifd0.size === 0) return null

  const orientationEntry = ifd0.get(TAG_ORIENTATION)
  const info: ExifInfo = {
    orientation: normalizeOrientation(orientationEntry === undefined ? undefined : readNumber(reader, orientationEntry)),
  }

  const width = ifd0.get(TAG_IMAGE_WIDTH)
  if (width !== undefined) assignPositive(info, 'width', readNumber(reader, width))
  const height = ifd0.get(TAG_IMAGE_LENGTH)
  if (height !== undefined) assignPositive(info, 'height', readNumber(reader, height))

  const make = ifd0.get(TAG_MAKE)
  if (make !== undefined) assignText(info, 'make', readAscii(reader, make))
  const model = ifd0.get(TAG_MODEL)
  if (model !== undefined) assignText(info, 'model', readAscii(reader, model))
  const dateTime = ifd0.get(TAG_DATE_TIME)
  if (dateTime !== undefined) assignText(info, 'dateTime', readAscii(reader, dateTime))

  const exifPointer = ifd0.get(TAG_EXIF_IFD)
  const exifOffset = exifPointer === undefined ? undefined : readNumber(reader, exifPointer)
  if (exifOffset !== undefined && exifOffset > 0) {
    const exifIfd = readIfd(reader, exifOffset)
    const exposure = exifIfd.get(TAG_EXPOSURE_TIME)
    if (exposure !== undefined) assignPositive(info, 'exposureTime', readNumber(reader, exposure))
    const fNumber = exifIfd.get(TAG_F_NUMBER)
    if (fNumber !== undefined) assignPositive(info, 'fNumber', readNumber(reader, fNumber))
    const iso = exifIfd.get(TAG_ISO)
    if (iso !== undefined) assignPositive(info, 'iso', readNumber(reader, iso))
    const focalLength = exifIfd.get(TAG_FOCAL_LENGTH)
    if (focalLength !== undefined) assignPositive(info, 'focalLength', readNumber(reader, focalLength))
  }

  return info
}

/** Assign a finite positive number, leaving the field absent otherwise. */
function assignPositive(info: ExifInfo, key: 'width' | 'height' | 'exposureTime' | 'fNumber' | 'iso' | 'focalLength', value: number | undefined): void {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return
  info[key] = value
}

/** Assign a non-empty string, leaving the field absent otherwise. */
function assignText(info: ExifInfo, key: 'make' | 'model' | 'dateTime', value: string | undefined): void {
  if (value === undefined || value === '') return
  info[key] = value
}

/**
 * Locate the EXIF payload inside a JPEG stream.
 *
 * Walks the APPn segments from SOI and returns the TIFF start offset of the
 * first `Exif\0\0` APP1 block, stopping before the scan data.
 */
function findJpegExifStart(bytes: Uint8Array): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 2
  while (offset + 4 <= bytes.byteLength) {
    const marker = view.getUint8(offset)
    const code = view.getUint8(offset + 1)
    if (marker !== 0xff) return undefined
    // Standalone markers carry no length word.
    if (code === 0xd8 || code === 0xd9 || (code >= 0xd0 && code <= 0xd7) || code === 0x01) {
      offset += 2
      continue
    }
    // Start of scan: image data follows, so no further metadata.
    if (code === 0xda) return undefined
    const length = view.getUint16(offset + 2, false)
    if (length < 2) return undefined
    const payload = offset + 4
    const end = offset + 2 + length
    if (end > bytes.byteLength) return undefined
    if (code === 0xe1 && payload + 6 <= end) {
      const isExif =
        view.getUint8(payload) === 0x45 &&
        view.getUint8(payload + 1) === 0x78 &&
        view.getUint8(payload + 2) === 0x69 &&
        view.getUint8(payload + 3) === 0x66 &&
        view.getUint8(payload + 4) === 0x00 &&
        view.getUint8(payload + 5) === 0x00
      if (isExif) return payload + 6
    }
    offset = end
  }
  return undefined
}

/**
 * Read EXIF metadata from a JPEG or TIFF file.
 *
 * Accepts a full JPEG (APP1 `Exif\0\0` payload) or a bare TIFF stream in
 * either byte order. Returns `null` when the input carries no EXIF at all;
 * malformed or truncated metadata yields whatever was readable, with
 * `orientation` defaulting to 1.
 *
 * @param bytes - the encoded file; the buffer is not modified or retained.
 * @returns the decoded metadata, or `null` when there is no EXIF block.
 */
export function readExif(bytes: Uint8Array | null | undefined): ExifInfo | null {
  // `instanceof` would reject byte arrays arriving from another realm, so the
  // shape check stays structural.
  if (bytes === null || bytes === undefined || bytes.byteLength < 8) return null
  try {
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8
    if (isJpeg) {
      const tiffStart = findJpegExifStart(bytes)
      return tiffStart === undefined ? null : parseTiff(bytes, tiffStart)
    }
    // A bare TIFF stream is its own EXIF payload.
    return parseTiff(bytes, 0)
  } catch {
    // DataView reads are bounds-checked, so this only guards exotic inputs.
    return null
  }
}

/**
 * Resolve the displayed pixel size of an image with the given orientation.
 *
 * Orientations 5..8 rotate by a quarter turn, which exchanges the two axes.
 *
 * @param width - stored pixel width.
 * @param height - stored pixel height.
 * @param orientation - the EXIF orientation, 1..8.
 * @returns the size to present after orientation is applied.
 */
export function applyOrientationToCanvasSize(
  width: number,
  height: number,
  orientation: ExifOrientation,
): { width: number; height: number } {
  const swaps = orientation >= 5 && orientation <= 8
  return swaps ? { width: height, height: width } : { width, height }
}

/**
 * Describe the canvas transform that makes an orientation-encoded image
 * appear upright.
 *
 * The steps compose as flip, then rotate clockwise by `rotateDeg`. Canvas
 * callers apply them in the same order around the oriented bounding box.
 *
 * @param orientation - the EXIF orientation, 1..8.
 * @returns clockwise rotation in degrees and per-axis mirror flags.
 */
export function orientationTransform(
  orientation: ExifOrientation,
): { rotateDeg: number; flipX: boolean; flipY: boolean } {
  switch (orientation) {
    case 2:
      return { rotateDeg: 0, flipX: true, flipY: false }
    case 3:
      return { rotateDeg: 180, flipX: false, flipY: false }
    case 4:
      return { rotateDeg: 0, flipX: false, flipY: true }
    case 5:
      return { rotateDeg: 90, flipX: true, flipY: false }
    case 6:
      return { rotateDeg: 90, flipX: false, flipY: false }
    case 7:
      return { rotateDeg: 90, flipX: true, flipY: true }
    case 8:
      return { rotateDeg: 270, flipX: false, flipY: false }
    default:
      return { rotateDeg: 0, flipX: false, flipY: false }
  }
}
