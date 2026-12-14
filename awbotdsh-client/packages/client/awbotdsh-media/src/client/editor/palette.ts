/**
 * Dependency-free dominant-color extraction for the image editor's palette
 * panel and color picker. Callers hand over an RGBA buffer or an ImageData and
 * receive a small palette ordered by coverage; this module never allocates a
 * canvas, reads a DOM node, or keeps state between calls.
 *
 * Malformed input — a missing buffer, a byte length short of the declared
 * dimensions, or non-integer dimensions — yields an empty palette instead of an
 * exception, so a caller can render an empty state without guarding first.
 */

/** One dominant color: its bytes, its `#rrggbb` form, and its sampled share. */
export interface PaletteColor {
  /** Lowercase `#rrggbb`, ready for CSS or a color input. */
  hex: string
  /** Red byte, 0..255. */
  r: number
  /** Green byte, 0..255. */
  g: number
  /** Blue byte, 0..255. */
  b: number
  /** Share (0..1) of the sampled opaque pixels; descending across a palette. */
  weight: number
}

/** Red/green/blue/alpha byte layout of every buffer read here. */
const RGBA_STRIDE = 4
/** Byte offsets of the color channels inside one RGBA pixel. */
const RED_OFFSET = 0
const GREEN_OFFSET = 1
const BLUE_OFFSET = 2
const ALPHA_OFFSET = 3
/** A fully transparent pixel carries no color and is skipped. */
const TRANSPARENT_ALPHA = 0
/** 4 bits per channel: 16 levels per channel, 4096 histogram bins. */
const LEVEL_SHIFT = 4
const BIN_BITS = 4
const BIN_COUNT = 1 << (BIN_BITS * 3)
/** Pixels measured at most; larger images are read on a square grid stride. */
const MAX_SAMPLES = 20000
/** RGB distance at or under which two quantized colors merge into one swatch. */
const MERGE_DISTANCE = 24
/** Palette size when the caller names none. */
const DEFAULT_COUNT = 6
const MIN_COUNT = 1
const MAX_COUNT = 16
/** `#rgb` shorthand or `#rrggbb`, with or without the leading hash. */
const HEX_PATTERN = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i

/** An RGB triple in bytes. */
interface Rgb {
  r: number
  g: number
  b: number
}

/** One quantized histogram bin: its coverage plus the byte sums it saw. */
interface ColorBucket {
  /** Bin index; breaks coverage ties in ascending order. */
  bin: number
  /** Sampled pixels inside the bin. */
  count: number
  /** Summed red bytes of those pixels. */
  red: number
  /** Summed green bytes of those pixels. */
  green: number
  /** Summed blue bytes of those pixels. */
  blue: number
}

/** The RGBA bytes of `source`, or null when it is not a readable pixel buffer. */
function readBytes(source: ImageData | Uint8ClampedArray | null | undefined): Uint8ClampedArray | null {
  if (source === null || source === undefined) return null
  if (source instanceof Uint8ClampedArray) return source
  const data = source.data
  return data instanceof Uint8ClampedArray ? data : null
}

/** Pixels per axis between samples: 1 until the image exceeds the budget. */
function sampleStride(width: number, height: number): number {
  const pixels = width * height
  if (pixels <= MAX_SAMPLES) return 1
  return Math.max(1, Math.ceil(Math.sqrt(pixels / MAX_SAMPLES)))
}

/** The requested palette size clamped to 1..16; a non-finite size uses the default. */
function clampCount(count: number): number {
  if (!Number.isFinite(count)) return DEFAULT_COUNT
  return Math.min(MAX_COUNT, Math.max(MIN_COUNT, Math.trunc(count)))
}

/** The average color of a bucket, rounded into byte levels. */
function bucketColor(bucket: ColorBucket): Rgb {
  return {
    r: Math.round(bucket.red / bucket.count),
    g: Math.round(bucket.green / bucket.count),
    b: Math.round(bucket.blue / bucket.count),
  }
}

function distanceSquared(left: Rgb, right: Rgb): number {
  const red = left.r - right.r
  const green = left.g - right.g
  const blue = left.b - right.b
  return red * red + green * green + blue * blue
}

function channelHex(value: number): string {
  return value.toString(16).padStart(2, '0')
}

function toHex(color: Rgb): string {
  return `#${channelHex(color.r)}${channelHex(color.g)}${channelHex(color.b)}`
}

function toPaletteColor(bucket: ColorBucket, sampled: number): PaletteColor {
  const color = bucketColor(bucket)
  return {
    hex: toHex(color),
    r: color.r,
    g: color.g,
    b: color.b,
    weight: bucket.count / sampled,
  }
}

/** Coverage first, then hex, so equal-weight palettes keep one order. */
function comparePaletteColors(left: PaletteColor, right: PaletteColor): number {
  if (left.weight !== right.weight) return right.weight - left.weight
  if (left.hex === right.hex) return 0
  return left.hex < right.hex ? -1 : 1
}

/**
 * Every non-empty 4-bit bin, in ascending bin order. Each bin holds the byte
 * sums of the pixels that landed in it, so its average is computed later.
 */
function measure(bytes: Uint8ClampedArray, width: number, height: number): ColorBucket[] {
  const red = new Float64Array(BIN_COUNT)
  const green = new Float64Array(BIN_COUNT)
  const blue = new Float64Array(BIN_COUNT)
  const counts = new Uint32Array(BIN_COUNT)
  const stride = sampleStride(width, height)
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const offset = (y * width + x) * RGBA_STRIDE
      if ((bytes[offset + ALPHA_OFFSET] ?? TRANSPARENT_ALPHA) === TRANSPARENT_ALPHA) continue
      const r = bytes[offset + RED_OFFSET] ?? 0
      const g = bytes[offset + GREEN_OFFSET] ?? 0
      const b = bytes[offset + BLUE_OFFSET] ?? 0
      const bin = ((r >> LEVEL_SHIFT) << (BIN_BITS * 2)) | ((g >> LEVEL_SHIFT) << BIN_BITS) | (b >> LEVEL_SHIFT)
      counts[bin] = (counts[bin] ?? 0) + 1
      red[bin] = (red[bin] ?? 0) + r
      green[bin] = (green[bin] ?? 0) + g
      blue[bin] = (blue[bin] ?? 0) + b
    }
  }
  const buckets: ColorBucket[] = []
  for (let bin = 0; bin < BIN_COUNT; bin += 1) {
    const count = counts[bin] ?? 0
    if (count === 0) continue
    buckets.push({
      bin,
      count,
      red: red[bin] ?? 0,
      green: green[bin] ?? 0,
      blue: blue[bin] ?? 0,
    })
  }
  return buckets
}

/**
 * Fold buckets whose average colors sit within `MERGE_DISTANCE` of a kept
 * swatch into that swatch. Coverage order is fixed first (count descending,
 * then bin ascending), so which bucket absorbs which never depends on input
 * order beyond the histogram itself.
 */
function mergeNear(buckets: readonly ColorBucket[]): ColorBucket[] {
  const ordered = [...buckets].sort((left, right) => right.count - left.count || left.bin - right.bin)
  const kept: ColorBucket[] = []
  for (const bucket of ordered) {
    const color = bucketColor(bucket)
    const target = kept.find(candidate => distanceSquared(bucketColor(candidate), color) <= MERGE_DISTANCE * MERGE_DISTANCE)
    if (!target) {
      kept.push({ ...bucket })
      continue
    }
    target.count += bucket.count
    target.red += bucket.red
    target.green += bucket.green
    target.blue += bucket.blue
  }
  return kept
}

/** `#rgb` or `#rrggbb` parsed into bytes, or null when the string is not a color. */
function parseHexColor(hex: string): Rgb | null {
  if (typeof hex !== 'string') return null
  const match = HEX_PATTERN.exec(hex.trim())
  if (!match) return null
  const digits = match[1] ?? ''
  if (digits.length === 3) {
    const third = (start: number): string => digits.charAt(start) + digits.charAt(start)
    return {
      r: Number.parseInt(third(0), 16),
      g: Number.parseInt(third(1), 16),
      b: Number.parseInt(third(2), 16),
    }
  }
  return {
    r: Number.parseInt(digits.slice(0, 2), 16),
    g: Number.parseInt(digits.slice(2, 4), 16),
    b: Number.parseInt(digits.slice(4, 6), 16),
  }
}

/**
 * The dominant colors of an RGBA image, most-covered first.
 *
 * `source` is an `ImageData` or its byte buffer; `width` and `height` describe
 * the full image. Fully transparent pixels never contribute. Images above
 * roughly 20 000 pixels are read on a fixed square grid stride, so the result
 * depends only on the pixels themselves and repeated calls agree.
 *
 * Colors are quantized to 4 bits per channel, near shades are merged into one
 * swatch, and each returned weight is that swatch's share of the sampled opaque
 * pixels (0..1, descending). `count` defaults to 6 and is clamped to 1..16; a
 * palette can be shorter than requested when the image has fewer distinct
 * colors. Malformed input returns an empty palette.
 */
export function extractPalette(
  source: ImageData | Uint8ClampedArray,
  width: number,
  height: number,
  count = DEFAULT_COUNT,
): PaletteColor[] {
  const bytes = readBytes(source)
  if (!bytes) return []
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return []
  const needed = width * height * RGBA_STRIDE
  if (!Number.isSafeInteger(needed) || bytes.length < needed) return []
  const buckets = measure(bytes, width, height)
  let sampled = 0
  for (const bucket of buckets) sampled += bucket.count
  if (sampled === 0) return []
  return mergeNear(buckets)
    .map(bucket => toPaletteColor(bucket, sampled))
    .sort(comparePaletteColors)
    .slice(0, clampCount(count))
}

/** 运行时可能收到空值或混入空条目（JSON 数据、旧调用方），签名如实覆盖这些情况。 */
type PaletteInput = readonly (PaletteColor | null | undefined)[] | null | undefined

/**
 * The palette entry closest to `hex` in plain RGB space, or null when `hex` is
 * not a color or the palette has no usable entry. Equal distances keep the
 * earlier entry. Neither argument is modified.
 */
export function nearestPaletteColor(hex: string, palette: PaletteInput): PaletteColor | null {
  const target = parseHexColor(hex)
  if (!target) return null
  if (!palette) return null
  let best: PaletteColor | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const color of palette) {
    if (!color) continue
    const distance = distanceSquared(color, target)
    if (distance < bestDistance) {
      bestDistance = distance
      best = color
    }
  }
  return best
}

/** The palette as a comma-separated `#rrggbb` list for a CSS custom property. */
export function paletteCss(palette: PaletteInput): string {
  if (!palette) return ''
  return palette
    .filter((color): color is PaletteColor => color !== null && color !== undefined)
    .map(color => color.hex)
    .join(', ')
}
