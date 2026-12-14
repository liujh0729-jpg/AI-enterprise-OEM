/**
 * Dependency-free, DOM-free colour balance for the image editor: one per-pixel
 * shift split across shadows, midtones, and highlights. Nothing here decodes an
 * image or touches a canvas, so a layer adjustment can preview a result and
 * discard it.
 */

/** One tonal range's per-channel shift in -100..100; one unit is 1.275 levels. */
export interface TonalShift {
  r: number
  g: number
  b: number
}

/** The three tonal ranges of one colour-balance adjustment. */
export interface ColorBalanceSettings {
  shadows: TonalShift
  midtones: TonalShift
  highlights: TonalShift
  /** Scale the shifted RGB back toward the pixel's original luminance. */
  preserveLuminosity: boolean
}

/** Red/green/blue/alpha byte layout of the accepted buffer. */
const RGBA_STRIDE = 4
/** Highest byte level. */
const MAX_LEVEL = 255
/** ITU-R BT.709 luminance coefficients, weighted over 0..255 byte levels. */
const LUMA_RED = 0.2126
const LUMA_GREEN = 0.7152
const LUMA_BLUE = 0.0722
/** Luminance separating shadows from highlights; midtones peak here. */
const TONE_PIVOT = 0.5
/** Bound of one shift setting and of the summed shift. */
const MAX_SHIFT = 100
/** Byte levels per shift unit, so +100 is about +127. */
const LEVELS_PER_SHIFT = 1.275

/**
 * Whether `width` and `height` address at least `width * height` whole RGBA
 * pixels inside `pixels`. Non-integer, zero, and negative dimensions fail, as
 * does a buffer shorter than the stated grid; longer buffers are accepted and
 * their extra bytes pass through untouched.
 */
function hasPixelGrid(pixels: Uint8ClampedArray, width: number, height: number): boolean {
  return Number.isInteger(width)
    && width > 0
    && Number.isInteger(height)
    && height > 0
    && pixels.length >= width * height * RGBA_STRIDE
}

/** Normalized 0..1 luminance of one 0..255 RGB triple. */
function luminance(red: number, green: number, blue: number): number {
  return (LUMA_RED * red + LUMA_GREEN * green + LUMA_BLUE * blue) / MAX_LEVEL
}

/** Round into 0..255. */
function clampLevel(value: number): number {
  return Math.min(MAX_LEVEL, Math.max(0, Math.round(value)))
}

/**
 * Blend the three tonal shifts for one channel.
 *
 * The result is `shadows * shadowShare + midtones * midtoneShare +
 * highlights * highlightShare`, bounded to -100..100. A non-finite sum (a
 * `NaN` or infinite setting) falls back to 0, so a broken control means "no
 * effect" rather than an arbitrary value.
 */
function summedShift(
  shadows: number,
  midtones: number,
  highlights: number,
  shadowShare: number,
  midtoneShare: number,
  highlightShare: number,
): number {
  const weighted = shadows * shadowShare + midtones * midtoneShare + highlights * highlightShare
  if (!Number.isFinite(weighted)) return 0
  return Math.min(MAX_SHIFT, Math.max(-MAX_SHIFT, weighted))
}

/** Whether every channel of every tonal range asks for no shift. */
function isNeutral(settings: ColorBalanceSettings): boolean {
  return [settings.shadows, settings.midtones, settings.highlights]
    .every(shift => shift.r === 0 && shift.g === 0 && shift.b === 0)
}

/**
 * Shift each pixel's red, green, and blue by its tonal position.
 *
 * Luminance is `l = (0.2126 R + 0.7152 G + 0.0722 B) / 255`. Tonal weights are
 * `shadows = max(0, 1 - l / 0.5)`, `highlights = max(0, (l - 0.5) / 0.5)`, and
 * `midtones = max(0, 1 - shadows - highlights)`, each divided by their sum so
 * they add up to 1. A channel's weighted shift (bounded to -100..100) becomes
 * byte levels at `shift * 1.275`; the shifted channel is clamped to 0..255, and
 * alpha stays untouched.
 *
 * With `preserveLuminosity`, the clamped shifted RGB is scaled by the common
 * factor `l / luma(shifted)` and clamped again, so only the colour moves while
 * brightness is held. A shifted luminance of 0 has no ratio to apply, so the
 * shifted channels are kept as they are.
 *
 * Neutral settings, invalid dimensions, and a buffer shorter than
 * `width * height * 4` all return an unchanged copy; trailing bytes of an
 * incomplete pixel are preserved. The argument buffer is never written.
 *
 * @param pixels - source RGBA bytes.
 * @param width - image width in pixels.
 * @param height - image height in pixels.
 * @param settings - the three tonal shifts and the luminosity choice.
 * @returns a new buffer of the same length holding the adjusted pixels.
 */
export function applyColorBalance(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  settings: ColorBalanceSettings,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels)
  if (!hasPixelGrid(pixels, width, height)) return out
  if (isNeutral(settings)) return out
  const pixelCount = width * height
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const offset = pixel * RGBA_STRIDE
    // `hasPixelGrid` 已确认栅格完整，越界只可能是空栅格，按 0 取值。
    const red = pixels[offset] ?? 0
    const green = pixels[offset + 1] ?? 0
    const blue = pixels[offset + 2] ?? 0
    const originalLuma = luminance(red, green, blue)
    const shadowWeight = Math.max(0, 1 - originalLuma / TONE_PIVOT)
    const highlightWeight = Math.max(0, (originalLuma - TONE_PIVOT) / TONE_PIVOT)
    const midtoneWeight = Math.max(0, 1 - shadowWeight - highlightWeight)
    const totalWeight = shadowWeight + midtoneWeight + highlightWeight
    const shadowShare = shadowWeight / totalWeight
    const midtoneShare = midtoneWeight / totalWeight
    const highlightShare = highlightWeight / totalWeight
    const nextRed = clampLevel(red + summedShift(
      settings.shadows.r, settings.midtones.r, settings.highlights.r,
      shadowShare, midtoneShare, highlightShare,
    ) * LEVELS_PER_SHIFT)
    const nextGreen = clampLevel(green + summedShift(
      settings.shadows.g, settings.midtones.g, settings.highlights.g,
      shadowShare, midtoneShare, highlightShare,
    ) * LEVELS_PER_SHIFT)
    const nextBlue = clampLevel(blue + summedShift(
      settings.shadows.b, settings.midtones.b, settings.highlights.b,
      shadowShare, midtoneShare, highlightShare,
    ) * LEVELS_PER_SHIFT)
    const shiftedLuma = luminance(nextRed, nextGreen, nextBlue)
    const factor = settings.preserveLuminosity && shiftedLuma > 0 ? originalLuma / shiftedLuma : 1
    out[offset] = clampLevel(nextRed * factor)
    out[offset + 1] = clampLevel(nextGreen * factor)
    out[offset + 2] = clampLevel(nextBlue * factor)
  }
  return out
}
