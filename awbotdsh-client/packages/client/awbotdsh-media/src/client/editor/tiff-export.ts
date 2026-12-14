/**
 * Dependency-free TIFF writer for the image editor's File menu.
 *
 * {@link encodeTiff} emits the smallest useful TIFF that desktop tools accept:
 * little-endian, baseline 6.0, one uncompressed strip, 8 bits per sample. That
 * is enough for print hand-off and archival, which is all the "Export TIFF"
 * command promises; every optional feature (tiles, LZW, planar layout, ICC)
 * stays out so the byte layout remains something a reader can verify by hand.
 */

/** Options for {@link encodeTiff}. */
export interface TiffOptions {
  /** Resolution written to both axes, in dots per inch. Defaults to 72. */
  dpi?: number
  /**
   * Whether to write an alpha channel. When omitted, an `ImageData` always
   * keeps alpha, and a raw four-byte-per-pixel buffer is written as RGBA only
   * when some alpha byte is not fully opaque; a three-byte buffer is RGB.
   * Forcing `false` on four-byte input drops the alpha sample instead of
   * failing, which is how an opaque export is made from a canvas.
   */
  alpha?: boolean
  /** ASCII `ImageDescription` tag. Omitted when empty or whitespace only. */
  description?: string
}

/** Byte layout constants shared by the writer and {@link readTiffHeader}. */
const TAG_IMAGE_WIDTH = 256
const TAG_IMAGE_LENGTH = 257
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

const TYPE_ASCII = 2
const TYPE_SHORT = 3
const TYPE_LONG = 4
const TYPE_RATIONAL = 5

/** Bytes in a TIFF header: byte order, magic, and first-IFD offset. */
const HEADER_BYTES = 8
/** Bytes per IFD entry. */
const ENTRY_BYTES = 12
/** Resolution unit 2 means "inch". */
const RESOLUTION_UNIT_INCH = 2
/** Photometric interpretation 2 is RGB. */
const PHOTOMETRIC_RGB = 2
/** ExtraSamples 2 means unassociated (straight) alpha. */
const EXTRA_SAMPLE_UNASSOCIATED_ALPHA = 2
/** Default resolution when the caller supplies none. */
const DEFAULT_DPI = 72
/** Largest dimension a baseline TIFF can describe portably. */
const MAX_DIMENSION = 65535
/** Writer identity recorded in the Software tag. */
const SOFTWARE = 'awbotdsh-media'

/**
 * Bytes one strip of `width * height` 8-bit pixels occupies.
 *
 * @param width - Strip width in pixels.
 * @param height - Strip height in pixels.
 * @param alpha - `true` for four samples per pixel, `false` for three.
 * @returns The uncompressed byte count.
 */
export function tiffPixelBytes(width: number, height: number, alpha: boolean): number {
  return width * height * (alpha ? 4 : 3)
}

function checkDimension(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new RangeError(`TIFF ${name} must be an integer, received ${String(value)}`)
  }
  if (value < 1 || value > MAX_DIMENSION) {
    throw new RangeError(`TIFF ${name} must be between 1 and ${MAX_DIMENSION}, received ${value}`)
  }
  return value
}

function checkDpi(value: number | undefined): number {
  if (value === undefined) return DEFAULT_DPI
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`TIFF dpi must be a positive finite number, received ${String(value)}`)
  }
  return Math.min(100000, value)
}

function le16(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff])
}

function le32(value: number): Uint8Array {
  return new Uint8Array([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ])
}

function le16List(values: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 2)
  values.forEach((value, index) =>{  bytes.set(le16(value), index * 2) })
  return bytes
}

/** A RATIONAL is a pair of LONGs: numerator and denominator, both little-endian. */
function rational(value: number): Uint8Array {
  const bytes = new Uint8Array(8)
  bytes.set(le32(Math.round(value)), 0)
  bytes.set(le32(1), 4)
  return bytes
}

/** ASCII values are NUL-terminated; the terminator counts in the tag count. */
function ascii(value: string): Uint8Array {
  const encoded = new TextEncoder().encode(value)
  const bytes = new Uint8Array(encoded.length + 1)
  bytes.set(encoded, 0)
  return bytes
}

interface TiffEntry {
  tag: number
  type: number
  count: number
  /** Value bytes, left-justified in the four-byte field when shorter. */
  value: Uint8Array
}

/**
 * Decides the alpha channel when the caller gives no explicit answer.
 *
 * `ImageData` is always RGBA, so it keeps alpha. A raw buffer is treated as
 * RGBA only when its length fits four bytes per pixel and at least one alpha
 * byte is not `0xff`; a fully opaque RGBA buffer is written as RGB, which is
 * lossless and smaller. The rule is deterministic: the same buffer and size
 * always produce the same answer.
 */
function detectsAlpha(image: ImageData | Uint8ClampedArray, width: number, height: number): boolean {
  if ('data' in image) return true
  if (image.length !== tiffPixelBytes(width, height, true)) return false
  for (let index = 3; index < image.length; index += 4) {
    if ((image[index] ?? 0) !== 0xff) return true
  }
  return false
}

function sourceBytes(image: ImageData | Uint8ClampedArray): Uint8ClampedArray | Uint8Array {
  return 'data' in image ? image.data : image
}

/**
 * Encodes pixels as a little-endian baseline TIFF.
 *
 * The output is one uncompressed strip of 8-bit samples with
 * `PhotometricInterpretation = 2` (RGB), an optional fourth sample flagged by
 * `ExtraSamples = 2` (unassociated alpha), and resolution expressed as whole
 * inches. Layout is fixed: header, IFD, out-of-line values (bits per sample,
 * x/y resolution, description, software), then the strip.
 *
 * @param image - Pixels, either an `ImageData` or the raw RGBA/RGB bytes.
 * @param width - Image width in pixels, `1..65535`.
 * @param height - Image height in pixels, `1..65535`.
 * @param options - Alpha, resolution, and description overrides.
 * @returns The encoded TIFF bytes.
 * @throws RangeError when a dimension or the resolution is not usable.
 * @throws Error when the source length fits neither `width * height * 3` nor
 *   `width * height * 4`, or alpha is requested from an RGB source.
 */
export function encodeTiff(
  image: ImageData | Uint8ClampedArray,
  width: number,
  height: number,
  options: TiffOptions = {},
): Uint8Array {
  const w = checkDimension(width, 'width')
  const h = checkDimension(height, 'height')
  const dpi = checkDpi(options.dpi)
  const alpha = options.alpha ?? detectsAlpha(image, w, h)
  const samples = alpha ? 4 : 3
  const data = sourceBytes(image)
  const rgbaLength = tiffPixelBytes(w, h, true)
  const rgbLength = tiffPixelBytes(w, h, false)
  const fourChannels = data.length === rgbaLength
  if (!fourChannels && data.length !== rgbLength) {
    throw new Error(
      `TIFF source length ${data.length} does not match ${w}x${h} (${rgbLength} RGB or ${rgbaLength} RGBA bytes)`,
    )
  }
  if (alpha && !fourChannels) {
    throw new Error(
      `TIFF alpha was requested but the source has ${data.length} bytes; ${w}x${h} RGBA needs ${rgbaLength}`,
    )
  }

  const entries: TiffEntry[] = [
    { tag: TAG_IMAGE_WIDTH, type: TYPE_LONG, count: 1, value: le32(w) },
    { tag: TAG_IMAGE_LENGTH, type: TYPE_LONG, count: 1, value: le32(h) },
    {
      tag: TAG_BITS_PER_SAMPLE,
      type: TYPE_SHORT,
      count: samples,
      value: le16List(new Array<number>(samples).fill(8)),
    },
    { tag: TAG_COMPRESSION, type: TYPE_SHORT, count: 1, value: le16(1) },
    { tag: TAG_PHOTOMETRIC, type: TYPE_SHORT, count: 1, value: le16(PHOTOMETRIC_RGB) },
  ]
  const description = options.description?.trim()
  if (description) {
    entries.push({ tag: TAG_IMAGE_DESCRIPTION, type: TYPE_ASCII, count: description.length + 1, value: ascii(description) })
  }
  entries.push(
    { tag: TAG_STRIP_OFFSETS, type: TYPE_LONG, count: 1, value: le32(0) },
    { tag: TAG_SAMPLES_PER_PIXEL, type: TYPE_SHORT, count: 1, value: le16(samples) },
    { tag: TAG_ROWS_PER_STRIP, type: TYPE_LONG, count: 1, value: le32(h) },
    { tag: TAG_STRIP_BYTE_COUNTS, type: TYPE_LONG, count: 1, value: le32(tiffPixelBytes(w, h, alpha)) },
    { tag: TAG_X_RESOLUTION, type: TYPE_RATIONAL, count: 1, value: rational(dpi) },
    { tag: TAG_Y_RESOLUTION, type: TYPE_RATIONAL, count: 1, value: rational(dpi) },
    { tag: TAG_RESOLUTION_UNIT, type: TYPE_SHORT, count: 1, value: le16(RESOLUTION_UNIT_INCH) },
    { tag: TAG_SOFTWARE, type: TYPE_ASCII, count: SOFTWARE.length + 1, value: ascii(SOFTWARE) },
  )
  if (alpha) {
    entries.push({
      tag: TAG_EXTRA_SAMPLES,
      type: TYPE_SHORT,
      count: 1,
      value: le16(EXTRA_SAMPLE_UNASSOCIATED_ALPHA),
    })
  }
  entries.sort((left, right) => left.tag - right.tag)

  const ifdBytes = 2 + entries.length * ENTRY_BYTES + 4
  let extraCursor = HEADER_BYTES + ifdBytes
  const extraChunks: Uint8Array[] = []
  const entryOffsets = new Map<number, number>()
  for (const entry of entries) {
    if (entry.value.length <= 4) continue
    entryOffsets.set(entry.tag, extraCursor)
    extraChunks.push(entry.value)
    extraCursor += entry.value.length
  }
  // Keep the strip on an even offset: some readers align reads to 16 bits.
  const extraLength = extraCursor - (HEADER_BYTES + ifdBytes)
  const stripOffset = HEADER_BYTES + ifdBytes + extraLength + (extraLength % 2)
  const stripEntry = entries.find(entry => entry.tag === TAG_STRIP_OFFSETS)
  if (stripEntry) stripEntry.value = le32(stripOffset)

  const total = stripOffset + tiffPixelBytes(w, h, alpha)
  const bytes = new Uint8Array(total)
  const view = new DataView(bytes.buffer)

  bytes[0] = 0x49
  bytes[1] = 0x49
  view.setUint16(2, 42, true)
  view.setUint32(4, HEADER_BYTES, true)

  view.setUint16(HEADER_BYTES, entries.length, true)
  let cursor = HEADER_BYTES + 2
  for (const entry of entries) {
    view.setUint16(cursor, entry.tag, true)
    view.setUint16(cursor + 2, entry.type, true)
    view.setUint32(cursor + 4, entry.count, true)
    const inline = entry.value.length <= 4
    const valueOffset = inline ? 0 : entryOffsets.get(entry.tag) ?? 0
    if (inline) {
      bytes.set(entry.value, cursor + 8)
    } else {
      view.setUint32(cursor + 8, valueOffset, true)
    }
    cursor += ENTRY_BYTES
  }
  view.setUint32(cursor, 0, true)

  let extraAt = HEADER_BYTES + ifdBytes
  for (const chunk of extraChunks) {
    bytes.set(chunk, extraAt)
    extraAt += chunk.length
  }

  if (alpha) {
    bytes.set(data, stripOffset)
  } else {
    let source = 0
    let target = stripOffset
    const pixels = w * h
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      bytes[target] = data[source] ?? 0
      bytes[target + 1] = data[source + 1] ?? 0
      bytes[target + 2] = data[source + 2] ?? 0
      source += data.length === pixels * 4 ? 4 : 3
      target += 3
    }
  }

  return bytes
}

/**
 * Reads the tags {@link encodeTiff} writes, for tests and UI diagnostics.
 *
 * Only the baseline layout is understood: little-endian byte order, magic 42,
 * and SHORT/LONG dimensions. Alpha is reported when the image declares four
 * samples per pixel or carries an `ExtraSamples` tag.
 *
 * @param bytes - TIFF bytes.
 * @returns Width, height, and whether the image has an alpha channel.
 * @throws Error when the input is not a little-endian baseline TIFF with
 *   readable dimensions.
 */
export function readTiffHeader(bytes: Uint8Array): { width: number; height: number; alpha: boolean } {
  if (bytes.length < HEADER_BYTES) {
    throw new Error('TIFF input is shorter than an 8-byte header')
  }
  if (bytes[0] !== 0x49 || bytes[1] !== 0x49) {
    throw new Error('TIFF byte order must be little-endian (II)')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint16(2, true)
  if (magic !== 42) throw new Error(`TIFF magic must be 42, received ${magic}`)
  const ifdOffset = view.getUint32(4, true)
  if (ifdOffset + 2 > bytes.length) throw new Error('TIFF IFD offset points past the end of the data')
  const count = view.getUint16(ifdOffset, true)
  if (ifdOffset + 2 + count * ENTRY_BYTES + 4 > bytes.length) {
    throw new Error(`TIFF IFD declares ${count} entries but the data ends first`)
  }

  let width = 0
  let height = 0
  let samplesPerPixel = 0
  let hasExtraSamples = false
  for (let index = 0; index < count; index += 1) {
    const at = ifdOffset + 2 + index * ENTRY_BYTES
    const tag = view.getUint16(at, true)
    const type = view.getUint16(at + 2, true)
    if (type !== TYPE_SHORT && type !== TYPE_LONG) continue
    const value = type === TYPE_SHORT ? view.getUint16(at + 8, true) : view.getUint32(at + 8, true)
    if (tag === TAG_IMAGE_WIDTH) width = value
    else if (tag === TAG_IMAGE_LENGTH) height = value
    else if (tag === TAG_SAMPLES_PER_PIXEL) samplesPerPixel = value
    else if (tag === TAG_EXTRA_SAMPLES) hasExtraSamples = true
  }
  if (width < 1 || height < 1) {
    throw new Error(`TIFF is missing usable dimensions (${width}x${height})`)
  }
  return { width, height, alpha: samplesPerPixel >= 4 || hasExtraSamples }
}
