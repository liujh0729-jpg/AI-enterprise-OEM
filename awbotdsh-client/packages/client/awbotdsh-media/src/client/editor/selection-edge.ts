/**
 * Dependency-free raster-selection edge refinement over an alpha `MaskImage`:
 * expand, contract, shift, feather, contrast, density, invert, and coverage.
 * Nothing here reads the DOM or a canvas, so the "select and mask" controls can
 * run in tests, workers, and export code.
 *
 * Morphology is separable: each axis dilates or erodes by an offset set whose
 * span composes with the previous stage, so a radius of `r` costs
 * O(width * height * log r) rather than O(width * height * r). The doubling
 * stages stay contiguous because a stage of span `s` may follow a stage of
 * span `k` whenever `s <= 2k + 1`; the final stage is shortened to land exactly
 * on `r`. Feathering is one separable box pass per axis with edge replication,
 * so a uniform mask feathers to itself instead of darkening at the border.
 */

import type { MaskImage } from './selection-mask.ts'

/** Highest alpha level, and the full-coverage density percentage. */
const MAX_ALPHA = 255
/** Upper bound of every percentage argument. */
const MAX_PERCENT = 100
/** Alpha the contrast pivot sits on: 50% coverage. */
const PIVOT_ALPHA = 128

/**
 * Options for {@link refineMask}. Omitted members mean "no effect": feather 0,
 * contrast 0, shift 0, and density 100 (full coverage).
 */
export interface RefineMaskOptions {
  /** Positive blur radius in pixels. Negative and non-finite values mean 0. */
  feather?: number
  /** -100..100 contrast around the 50% alpha pivot; clamped. */
  contrast?: number
  /** Edge shift in pixels: positive expands, negative contracts. */
  shift?: number
  /** 0..100 final alpha scale; 0 clears the selection, 100 keeps it. */
  density?: number
}

/** Non-negative whole pixel counts; `NaN` and infinities become 0. */
function sizeOf(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

/** A percentage clamped into 0..100; non-finite values use `fallback`. */
function clampPercent(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(MAX_PERCENT, Math.max(0, value))
}

/** A signed percentage clamped into -100..100; non-finite values use 0. */
function clampSignedPercent(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(MAX_PERCENT, Math.max(-MAX_PERCENT, value))
}

/** A pixel radius clamped to whole non-negative steps. */
function clampRadius(value: number): number {
  return sizeOf(value)
}

/** A float rounded and clamped into one alpha byte. */
function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(MAX_ALPHA, Math.max(0, Math.round(value)))
}

/**
 * Copies `mask` into a fresh `width * height` alpha plane, treating the stated
 * dimensions as authoritative: a short buffer pads with 0, a long one truncates.
 */
function normalize(mask: MaskImage): MaskImage {
  const width = sizeOf(mask.width)
  const height = sizeOf(mask.height)
  const alpha = new Uint8Array(width * height)
  const count = Math.min(alpha.length, mask.alpha.length)
  for (let index = 0; index < count; index += 1) alpha[index] = mask.alpha[index] ?? 0
  return { width, height, alpha }
}

/**
 * One morphological stage over a single axis: dilates (max) or erodes (min)
 * with the offset set `{0, -step, +step}`. Outside the mask counts as 0, so
 * erosion pulls the border inward and dilation never wraps around it.
 */
function morphStep(
  source: Uint8Array,
  width: number,
  height: number,
  step: number,
  horizontal: boolean,
  dilate: boolean,
): Uint8Array {
  const result = new Uint8Array(source.length)
  const lines = horizontal ? height : width
  const length = horizontal ? width : height
  const stride = horizontal ? 1 : width
  for (let line = 0; line < lines; line += 1) {
    const start = horizontal ? line * width : line
    for (let offset = 0; offset < length; offset += 1) {
      const index = start + offset * stride
      let value = source[index] ?? 0
      if (!dilate && (offset < step || offset + step >= length)) value = 0
      if (offset >= step) {
        const left = source[index - step * stride] ?? 0
        value = dilate ? Math.max(value, left) : Math.min(value, left)
      }
      if (offset + step < length) {
        const right = source[index + step * stride] ?? 0
        value = dilate ? Math.max(value, right) : Math.min(value, right)
      }
      result[index] = value
    }
  }
  return result
}

/** Composes doubling stages until the accumulated radius reaches `radius`. */
function morph(mask: MaskImage, radius: number, dilate: boolean): MaskImage {
  const current = normalize(mask)
  const target = clampRadius(radius)
  if (target === 0 || current.width === 0 || current.height === 0) return current
  let alpha = current.alpha
  let reached = 0
  let span = 1
  while (reached < target) {
    const step = Math.min(span, target - reached)
    const horizontal = morphStep(alpha, current.width, current.height, step, true, dilate)
    alpha = morphStep(horizontal, current.width, current.height, step, false, dilate)
    reached += step
    span = Math.min(span * 2, reached * 2 + 1)
  }
  return { width: current.width, height: current.height, alpha }
}

/**
 * Grows selected alpha outward by `radius` pixels, so edge coverage spreads
 * into empty neighbours and intermediate alpha rises to the local maximum.
 * The result is a fresh mask; negative or non-finite radii return a copy.
 */
export function expandMask(mask: MaskImage, radius: number): MaskImage {
  return morph(mask, radius, true)
}

/**
 * Shrinks selected alpha inward by `radius` pixels, so pixels within `radius`
 * of an unselected pixel (or of the mask border) are cleared. A radius at or
 * beyond the mask's short side empties it.
 */
export function contractMask(mask: MaskImage, radius: number): MaskImage {
  return morph(mask, radius, false)
}

/**
 * Moves the selection edge by `amount` pixels: positive expands, negative
 * contracts, and a magnitude below half a pixel leaves the mask as a copy.
 */
export function shiftMaskEdge(mask: MaskImage, amount: number): MaskImage {
  const shift = Number.isFinite(amount) ? Math.round(amount) : 0
  if (shift > 0) return expandMask(mask, shift)
  if (shift < 0) return contractMask(mask, -shift)
  return normalize(mask)
}

/**
 * One box pass along a single axis with edge replication, so the window of a
 * border pixel repeats its own value and uniform regions stay uniform.
 */
function blurPass(
  source: Float64Array,
  width: number,
  height: number,
  radius: number,
  horizontal: boolean,
): Float64Array {
  const result = new Float64Array(source.length)
  const lines = horizontal ? height : width
  const length = horizontal ? width : height
  const stride = horizontal ? 1 : width
  const window = radius * 2 + 1
  for (let line = 0; line < lines; line += 1) {
    const start = horizontal ? line * width : line
    let sum = 0
    for (let offset = -radius; offset <= radius; offset += 1) {
      const clamped = Math.min(length - 1, Math.max(0, offset))
      sum += source[start + clamped * stride] ?? 0
    }
    for (let offset = 0; offset < length; offset += 1) {
      result[start + offset * stride] = sum / window
      const leaving = start + Math.min(length - 1, Math.max(0, offset - radius)) * stride
      const entering = start + Math.min(length - 1, Math.max(0, offset + radius + 1)) * stride
      sum += (source[entering] ?? 0) - (source[leaving] ?? 0)
    }
  }
  return result
}

/**
 * Applies the "select and mask" refinement in a fixed order — edge shift,
 * feather blur, contrast around the 50% pivot, then density — and returns a new
 * mask. Every option is clamped, the source is never written, and an omitted
 * option means no effect.
 */
export function refineMask(mask: MaskImage, options: RefineMaskOptions = {}): MaskImage {
  const shift = Number.isFinite(options.shift) ? Math.round(options.shift as number) : 0
  const feather = clampRadius(options.feather ?? 0)
  const contrast = clampSignedPercent(options.contrast ?? 0)
  const density = clampPercent(options.density ?? MAX_PERCENT, MAX_PERCENT)

  let current = normalize(mask)
  if (shift > 0) current = expandMask(current, shift)
  else if (shift < 0) current = contractMask(current, -shift)

  let blurred: Float64Array | null = null
  if (feather > 0 && current.width > 0 && current.height > 0) {
    const source = new Float64Array(current.alpha.length)
    for (let index = 0; index < source.length; index += 1) source[index] = current.alpha[index] ?? 0
    const horizontal = blurPass(source, current.width, current.height, feather, true)
    blurred = blurPass(horizontal, current.width, current.height, feather, false)
  }

  const level = contrast * (MAX_ALPHA / MAX_PERCENT)
  const factor = (259 * (level + MAX_ALPHA)) / (255 * (259 - level))
  const scale = density / MAX_PERCENT
  const alpha = new Uint8Array(current.alpha.length)
  for (let index = 0; index < alpha.length; index += 1) {
    const base = blurred ? blurred[index] ?? 0 : current.alpha[index] ?? 0
    const contrasted = factor === 1 ? base : factor * (base - PIVOT_ALPHA) + PIVOT_ALPHA
    alpha[index] = clampByte(clampByte(contrasted) * scale)
  }
  return { width: current.width, height: current.height, alpha }
}

/**
 * Inverts the selection: every pixel becomes `255 - alpha`, so a fully selected
 * pixel becomes empty and a soft edge mirrors around 50%.
 */
export function invertSelectionMask(mask: MaskImage): MaskImage {
  const current = normalize(mask)
  for (let index = 0; index < current.alpha.length; index += 1) {
    current.alpha[index] = MAX_ALPHA - (current.alpha[index] ?? 0)
  }
  return current
}

/**
 * Selected alpha divided by total pixels, in 0..1: 0 for an empty or degenerate
 * mask, 1 for a fully selected one, and the mean coverage in between.
 */
export function maskCoverage(mask: MaskImage): number {
  const width = sizeOf(mask.width)
  const height = sizeOf(mask.height)
  const total = width * height
  if (total === 0) return 0
  const count = Math.min(total, mask.alpha.length)
  let sum = 0
  for (let index = 0; index < count; index += 1) sum += mask.alpha[index] ?? 0
  return sum / (MAX_ALPHA * total)
}
