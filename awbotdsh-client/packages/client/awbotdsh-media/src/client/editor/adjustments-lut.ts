/**
 * Dependency-free Levels and Curves lookup tables for the image editor. A table
 * is a 256-entry byte map; applying one is a single buffer pass, so nothing here
 * decodes an image or touches a canvas, the DOM, or a framework.
 */

/** Tone settings of one Levels adjustment, in 0..255 byte levels. */
export interface LevelsSettings {
  /** Input level mapped to `outBlack`; clamped to 0..255. */
  inBlack: number
  /** Input level mapped to `outWhite`; clamped to 0..255. */
  inWhite: number
  /** Midtone exponent; non-finite values and values at or below 0 fall back to 1. */
  gamma: number
  /** Output level for `inBlack`; clamped to 0..255. */
  outBlack: number
  /** Output level for `inWhite`; clamped to 0..255. A lower value inverts the output. */
  outWhite: number
}

/** One control point of a tone curve, in input (`x`) and output (`y`) byte levels. */
export interface CurvePoint {
  x: number
  y: number
}

const LUT_SIZE = 256
const LAST_INDEX = LUT_SIZE - 1
/** Red/green/blue/alpha pixel layout used by `applyRgbLuts`. */
const RGBA_STRIDE = 4

/** Round a level into 0..255; `fallback` replaces NaN and infinities. */
function clampByte(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(LAST_INDEX, Math.max(0, Math.round(value)))
}

/**
 * Build the Levels table.
 *
 * Reversed input points (`inBlack > inWhite`) are swapped, and a zero-width
 * input range is widened by one level toward the interior, so the transfer
 * function always has a positive slope. A reversed output range
 * (`outBlack > outWhite`) inverts the result. `gamma` shapes the midtones as
 * `ratio ** (1 / gamma)`; an invalid gamma behaves as 1.
 *
 * @param settings - the Levels values; each level is clamped to 0..255.
 * @returns a 256-entry table mapping every input level to its output level.
 */
export function buildLevelsLut(settings: LevelsSettings): Uint8Array {
  let inBlack = clampByte(settings.inBlack, 0)
  let inWhite = clampByte(settings.inWhite, LAST_INDEX)
  if (inWhite < inBlack) {
    const swapped = inBlack
    inBlack = inWhite
    inWhite = swapped
  } else if (inWhite === inBlack) {
    if (inBlack === LAST_INDEX) inBlack = LAST_INDEX - 1
    else inWhite = inBlack + 1
  }
  const outBlack = clampByte(settings.outBlack, 0)
  const outWhite = clampByte(settings.outWhite, LAST_INDEX)
  const gamma = Number.isFinite(settings.gamma) && settings.gamma > 0 ? settings.gamma : 1
  const exponent = 1 / gamma
  const span = inWhite - inBlack
  const lut = new Uint8Array(LUT_SIZE)
  for (let index = 0; index < LUT_SIZE; index += 1) {
    const ratio = Math.min(1, Math.max(0, (index - inBlack) / span))
    lut[index] = clampByte(outBlack + ratio ** exponent * (outWhite - outBlack), 0)
  }
  return lut
}

/**
 * Build the Curves table by linear interpolation between control points.
 *
 * Points are clamped to 0..255 and sorted by `x`; of several points sharing an
 * `x`, the last one given wins. A curve without a point at `x` 0 or `x` 255 is
 * extended from the identity level at that end, so every table spans the full
 * input range. A single point has no slope, so it produces a flat curve at its
 * own level, including a point given at an endpoint. No points produce identity.
 *
 * @param points - the curve control points; the argument is not mutated.
 * @returns a 256-entry table mapping every input level to its output level.
 */
export function buildCurveLut(points: CurvePoint[]): Uint8Array {
  const lut = new Uint8Array(LUT_SIZE)
  if (points.length === 0) {
    for (let index = 0; index < LUT_SIZE; index += 1) lut[index] = index
    return lut
  }
  if (points.length === 1) {
    lut.fill(clampByte(points[0]?.y ?? 0, 0))
    return lut
  }
  const sorted = points
    .map(point => ({ x: clampByte(point.x, 0), y: clampByte(point.y, 0) }))
    .sort((left, right) => left.x - right.x)
  const anchors: CurvePoint[] = []
  for (const point of sorted) {
    const previous = anchors[anchors.length - 1]
    if (previous && previous.x === point.x) anchors[anchors.length - 1] = point
    else anchors.push(point)
  }
  const first = anchors[0] ?? { x: 0, y: 0 }
  const last = anchors[anchors.length - 1] ?? { x: LAST_INDEX, y: LAST_INDEX }
  if (first.x > 0) anchors.unshift({ x: 0, y: 0 })
  if (last.x < LAST_INDEX) anchors.push({ x: LAST_INDEX, y: LAST_INDEX })
  let previous: CurvePoint | undefined
  for (const anchor of anchors) {
    if (previous) {
      const span = anchor.x - previous.x
      // Both ends of a segment are written; a shared anchor yields the same
      // level from either side of it.
      for (let index = previous.x; index <= anchor.x; index += 1) {
        lut[index] = clampByte(previous.y + ((anchor.y - previous.y) * (index - previous.x)) / span, 0)
      }
    }
    previous = anchor
  }
  return lut
}

/**
 * Apply one table to a single channel of an interleaved pixel buffer.
 *
 * Bytes other than `channelOffset + i * stride` keep their value. A table that
 * is not 256 entries long, or a stride that is not a positive integer, leaves
 * the buffer unchanged.
 *
 * @param pixels - the source buffer; it is never written.
 * @param lut - the 256-entry table to apply.
 * @param channelOffset - index of the first byte to map.
 * @param stride - distance in bytes between mapped pixels.
 * @returns a new buffer holding the mapped channel and the untouched remainder.
 */
export function applyLut(pixels: Uint8ClampedArray, lut: Uint8Array, channelOffset = 0, stride = RGBA_STRIDE): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels)
  if (lut.length !== LUT_SIZE || !Number.isInteger(stride) || stride < 1) return out
  for (let index = channelOffset; index < out.length; index += stride) {
    const value = pixels[index] ?? 0
    out[index] = lut[value] ?? value
  }
  return out
}

/**
 * Apply one table per red, green, and blue channel of an RGBA buffer.
 *
 * Alpha and any trailing bytes of an incomplete pixel are preserved. A table
 * that is not 256 entries long leaves the buffer unchanged.
 *
 * @param pixels - the source RGBA buffer; it is never written.
 * @param luts - the 256-entry tables for the red, green, and blue channels.
 * @returns a new RGBA buffer with each colour channel mapped.
 */
export function applyRgbLuts(
  pixels: Uint8ClampedArray,
  luts: { r: Uint8Array; g: Uint8Array; b: Uint8Array },
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels)
  const { r, g, b } = luts
  if (r.length !== LUT_SIZE || g.length !== LUT_SIZE || b.length !== LUT_SIZE) return out
  for (let index = 0; index + 2 < out.length; index += RGBA_STRIDE) {
    const red = pixels[index] ?? 0
    const green = pixels[index + 1] ?? 0
    const blue = pixels[index + 2] ?? 0
    out[index] = r[red] ?? red
    out[index + 1] = g[green] ?? green
    out[index + 2] = b[blue] ?? blue
  }
  return out
}
