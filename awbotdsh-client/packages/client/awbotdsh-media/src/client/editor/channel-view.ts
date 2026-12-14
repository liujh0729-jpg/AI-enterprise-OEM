/**
 * Dependency-free, DOM-free RGB channel isolation and histograms for the image
 * editor's Channels panel. Callers composite a layer into an RGBA buffer, hand
 * the bytes here, and draw the returned buffer or counts themselves; this
 * module never allocates a canvas, reads a DOM node, or keeps state between
 * calls.
 *
 * Every function tolerates malformed input. A buffer that is not an RGBA byte
 * array, shorter than one pixel, or ends in a partial pixel never throws: the
 * readable prefix is what gets measured, and an unreadable buffer measures as
 * empty.
 */

/** Which color channels stay visible; alpha is never hidden. */
export interface ChannelVisibility {
  r: boolean
  g: boolean
  b: boolean
}

/** Red/green/blue/alpha byte layout of every buffer read here. */
const RGBA_STRIDE = 4
/** Byte offsets of the color channels inside one RGBA pixel. */
const RED_OFFSET = 0
const GREEN_OFFSET = 1
const BLUE_OFFSET = 2
const ALPHA_OFFSET = 3
/** One histogram bucket per byte level. */
const BIN_COUNT = 256
/** Highest byte level. */
const MAX_LEVEL = BIN_COUNT - 1
/** Fully transparent pixels carry no color, so they are measured as absent. */
const OPAQUE_ALPHA = 0
/** Rec. 709 luma weights; alpha carries no brightness. */
const LUMA_RED = 0.2126
const LUMA_GREEN = 0.7152
const LUMA_BLUE = 0.0722

/** A color measurement: one channel byte, or the Rec. 709 luma of a pixel. */
export type ChannelName = 'r' | 'g' | 'b' | 'luma'

/**
 * The source when it is a readable RGBA byte buffer, otherwise `null`. Callers
 * that pass a foreign value (a plain array, `undefined`) get an empty result
 * rather than a thrown `TypeError`.
 */
function readableBytes(source: Uint8ClampedArray): Uint8ClampedArray | null {
  return source instanceof Uint8ClampedArray ? source : null
}

/**
 * How many whole RGBA pixels the readable prefix of `bytes` holds. A trailing
 * 1-3 bytes cannot form a pixel and are never read as one.
 */
function pixelCount(bytes: Uint8ClampedArray): number {
  return Math.floor(bytes.length / RGBA_STRIDE)
}

/** Clamp a computed luma into the 0..255 byte range as a whole bucket index. */
function clampLevel(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(MAX_LEVEL, Math.max(0, Math.round(value)))
}

/** The measured level of the pixel starting at `offset`, in 0..255. */
function channelLevel(bytes: Uint8ClampedArray, offset: number, channel: ChannelName): number {
  const red = bytes[offset + RED_OFFSET] ?? 0
  const green = bytes[offset + GREEN_OFFSET] ?? 0
  const blue = bytes[offset + BLUE_OFFSET] ?? 0
  switch (channel) {
    case 'r':
      return red
    case 'g':
      return green
    case 'b':
      return blue
    default:
      return clampLevel(LUMA_RED * red + LUMA_GREEN * green + LUMA_BLUE * blue)
  }
}

/**
 * A new RGBA buffer with each hidden color channel forced to 0. Alpha, the
 * visible color bytes, and any trailing partial-pixel bytes are copied
 * unchanged, so the output always has the same length as `source`. The input is
 * never mutated, even when every channel is visible (that case is a plain
 * copy). A channel is hidden only by an explicit `false`, so a missing
 * `visibility` object leaves the image untouched. A source that is not an RGBA
 * byte buffer yields an empty buffer.
 */
export function applyChannelVisibility(
  source: Uint8ClampedArray,
  visibility: ChannelVisibility,
): Uint8ClampedArray {
  const bytes = readableBytes(source)
  if (!bytes) return new Uint8ClampedArray(0)
  const out = bytes.slice()
  if (!visibility) return out
  const hideRed = visibility.r === false
  const hideGreen = visibility.g === false
  const hideBlue = visibility.b === false
  if (!hideRed && !hideGreen && !hideBlue) return out
  const count = pixelCount(out)
  for (let pixel = 0; pixel < count; pixel += 1) {
    const offset = pixel * RGBA_STRIDE
    if (hideRed) out[offset + RED_OFFSET] = 0
    if (hideGreen) out[offset + GREEN_OFFSET] = 0
    if (hideBlue) out[offset + BLUE_OFFSET] = 0
  }
  return out
}

/**
 * A 256-bucket histogram of one channel or of Rec. 709 luma, counting only
 * pixels with a non-zero alpha. Luma is rounded to the nearest bucket after
 * weighting (0.2126 R + 0.7152 G + 0.0722 B). Transparent pixels, trailing
 * partial-pixel bytes, and an unreadable source contribute nothing, so the
 * result is always 256 buckets even for an empty buffer.
 */
export function channelHistogram(source: Uint8ClampedArray, channel: ChannelName): Uint32Array {
  const counts = new Uint32Array(BIN_COUNT)
  const bytes = readableBytes(source)
  if (!bytes) return counts
  const count = pixelCount(bytes)
  for (let pixel = 0; pixel < count; pixel += 1) {
    const offset = pixel * RGBA_STRIDE
    if ((bytes[offset + ALPHA_OFFSET] ?? OPAQUE_ALPHA) === OPAQUE_ALPHA) continue
    const level = channelLevel(bytes, offset, channel)
    counts[level] = (counts[level] ?? 0) + 1
  }
  return counts
}

/**
 * The fraction (0..1) of non-transparent pixels whose channel or luma strictly
 * exceeds `threshold`. A threshold that is not a finite number measures against
 * 0. A buffer with no non-transparent pixels covers nothing and returns 0
 * rather than `NaN`.
 */
export function channelCoverage(
  source: Uint8ClampedArray,
  channel: ChannelName,
  threshold = 0,
): number {
  const bytes = readableBytes(source)
  if (!bytes) return 0
  const cutoff = Number.isFinite(threshold) ? threshold : 0
  const count = pixelCount(bytes)
  let measured = 0
  let above = 0
  for (let pixel = 0; pixel < count; pixel += 1) {
    const offset = pixel * RGBA_STRIDE
    if ((bytes[offset + ALPHA_OFFSET] ?? OPAQUE_ALPHA) === OPAQUE_ALPHA) continue
    measured += 1
    if (channelLevel(bytes, offset, channel) > cutoff) above += 1
  }
  return measured === 0 ? 0 : above / measured
}
