/**
 * Dependency-free, DOM-free tone adjustments for the image editor: exposure,
 * shadow and highlight recovery, vibrance, unsharp masking, and a local-average
 * denoise. Nothing here decodes an image or touches a canvas, so a layer
 * adjustment can preview a result and discard it.
 *
 * The three whole-buffer passes (`applyExposure`, `applyShadowsHighlights`,
 * `applyVibrance`) write their buffer in place and return nothing; the two
 * neighbourhood passes (`applyUnsharpMask`, `applyDenoise`) build a new buffer
 * and never write the source.
 */

/** Red/green/blue/alpha byte layout of every buffer read here. */
const RGBA_STRIDE = 4
/** Highest byte level. */
const MAX_LEVEL = 255
/** Upper bound of the signed percentage sliders. */
const MAX_PERCENT = 100
/** Exposure stops outside this range cannot be represented in bytes anyway. */
const MAX_EXPOSURE = 10
/** Byte levels moved at full shadow or highlight strength. */
const TONE_RANGE = 128
/** Unsharp-mask amount at or above this value triples the detail difference. */
const MAX_SHARPEN_AMOUNT = 300
/** Largest blur radius accepted by the unsharp mask, in pixels. */
const MAX_BLUR_RADIUS = 64
/** Byte-level luminance difference a denoise neighbour may have and still join the average. */
const DENOISE_EDGE_LIMIT = 48
/** Rec. 709 luma weights; alpha carries no tone. */
const LUMA_RED = 0.2126
const LUMA_GREEN = 0.7152
const LUMA_BLUE = 0.0722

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

/** Round into 0..255. */
function clampLevel(value: number): number {
  return Math.min(MAX_LEVEL, Math.max(0, Math.round(value)))
}

/** Clamp a slider value into -100..100, with `fallback` for non-finite input. */
function clampPercent(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(MAX_PERCENT, Math.max(-MAX_PERCENT, value))
}

/** Normalized 0..1 Rec. 709 luminance of one 0..255 RGB triple. */
function luminance(red: number, green: number, blue: number): number {
  return (LUMA_RED * red + LUMA_GREEN * green + LUMA_BLUE * blue) / MAX_LEVEL
}

/**
 * Multiply every pixel's red, green, and blue by a linear exposure gain.
 *
 * The gain is `2 ** exposure`, so `exposure` is in stops: +1 doubles the
 * lightness and -1 halves it. `exposure` is clamped to -10..10, and a
 * non-finite value does nothing. Each channel is scaled and rounded into
 * 0..255; alpha and any trailing bytes of an incomplete pixel are untouched.
 *
 * @param data - RGBA bytes; it is written in place.
 * @param exposure - exposure offset in stops.
 */
export function applyExposure(data: Uint8ClampedArray, exposure: number): void {
  if (!Number.isFinite(exposure)) return
  const stops = Math.min(MAX_EXPOSURE, Math.max(-MAX_EXPOSURE, exposure))
  const gain = 2 ** stops
  for (let offset = 0; offset + RGBA_STRIDE <= data.length; offset += RGBA_STRIDE) {
    for (let channel = 0; channel < 3; channel += 1) {
      data[offset + channel] = clampLevel((data[offset + channel] ?? 0) * gain)
    }
  }
}

/**
 * Lift shadows or recover highlights, weighted by each pixel's luminance.
 *
 * `shadows` and `highlights` are clamped to -100..100 and a non-finite value
 * does nothing. With `l` the 0..1 luminance of a pixel, the pixel's levels move
 * by
 *
 * `TONE_RANGE * (shadows / 100 * (1 - l) ** 2 - highlights / 100 * l ** 2)`
 *
 * so a positive `shadows` brightens dark pixels only (a white pixel sits at
 * weight 0), while a positive `highlights` pulls bright pixels down and negative
 * values push them up. Midtones keep at least half their weight, and the shifted
 * channels are clamped to 0..255. Alpha is untouched.
 *
 * @param data - RGBA bytes; it is written in place.
 * @param shadows - shadow lift in -100..100.
 * @param highlights - highlight recovery in -100..100.
 */
export function applyShadowsHighlights(data: Uint8ClampedArray, shadows: number, highlights: number): void {
  const shadowAmount = clampPercent(shadows) / MAX_PERCENT
  const highlightAmount = clampPercent(highlights) / MAX_PERCENT
  if (shadowAmount === 0 && highlightAmount === 0) return
  for (let offset = 0; offset + RGBA_STRIDE <= data.length; offset += RGBA_STRIDE) {
    const red = data[offset] ?? 0
    const green = data[offset + 1] ?? 0
    const blue = data[offset + 2] ?? 0
    const luma = luminance(red, green, blue)
    const dark = (1 - luma) * (1 - luma)
    const bright = luma * luma
    const delta = TONE_RANGE * (shadowAmount * dark - highlightAmount * bright)
    data[offset] = clampLevel(red + delta)
    data[offset + 1] = clampLevel(green + delta)
    data[offset + 2] = clampLevel(blue + delta)
  }
}

/**
 * Scale each pixel's chroma about its own mid-level, favouring muted colours.
 *
 * `amount` is clamped to -100..100 and a non-finite value does nothing. With
 * `max` and `min` the largest and smallest of a pixel's three channels, the
 * saturation is `(max - min) / max` (0 for black). The gain applied to the
 * distance from the mid-level `(max + min) / 2` is
 *
 * `1 + amount / 100 * (1 - saturation)`
 *
 * so fully saturated pixels never change, muted pixels move most, and a grey
 * pixel has no chroma to scale. Negative amounts pull muted colours toward grey.
 * The scaled channels are clamped to 0..255. Alpha is untouched.
 *
 * @param data - RGBA bytes; it is written in place.
 * @param amount - vibrance in -100..100.
 */
export function applyVibrance(data: Uint8ClampedArray, amount: number): void {
  const strength = clampPercent(amount) / MAX_PERCENT
  if (strength === 0) return
  for (let offset = 0; offset + RGBA_STRIDE <= data.length; offset += RGBA_STRIDE) {
    const red = data[offset] ?? 0
    const green = data[offset + 1] ?? 0
    const blue = data[offset + 2] ?? 0
    const highest = Math.max(red, green, blue)
    const lowest = Math.min(red, green, blue)
    if (highest === lowest) continue
    const saturation = highest > 0 ? (highest - lowest) / highest : 0
    const gain = 1 + strength * (1 - saturation)
    const middle = (highest + lowest) / 2
    data[offset] = clampLevel(middle + (red - middle) * gain)
    data[offset + 1] = clampLevel(middle + (green - middle) * gain)
    data[offset + 2] = clampLevel(middle + (blue - middle) * gain)
  }
}

/**
 * Box-average the red, green, and blue channels of one axis into `out`.
 *
 * The window is `radius` pixels to either side and is clipped to the line, so an
 * edge pixel averages only the neighbours that exist. `stride` is the distance
 * between destination pixels, `step` the distance between source pixels along
 * the line, and `lineStep` the distance between the first pixels of two lines,
 * which lets one routine blur rows (`width` lines of `height` length) and
 * columns (`height` lines of `width` length). Alpha is not written, so `out`
 * must already carry the source alpha.
 */
function boxBlurAxis(
  source: Uint8ClampedArray,
  out: Uint8ClampedArray,
  lineLength: number,
  lineCount: number,
  radius: number,
  stride: number,
  step: number,
  lineStep: number,
): void {
  for (let line = 0; line < lineCount; line += 1) {
    const lineStart = line * lineStep
    for (let index = 0; index < lineLength; index += 1) {
      const first = Math.max(0, index - radius)
      const last = Math.min(lineLength - 1, index + radius)
      const count = last - first + 1
      const target = lineStart + index * stride
      for (let channel = 0; channel < 3; channel += 1) {
        let sum = 0
        for (let cursor = first; cursor <= last; cursor += 1) {
          sum += source[lineStart + cursor * step + channel] ?? 0
        }
        out[target + channel] = sum / count
      }
    }
  }
}

/**
 * Sharpen with an unsharp mask built from a box blur.
 *
 * The blur is a separable box average with an integer `radius` clamped to
 * 1..64, applied once horizontally and once vertically, so it approximates a
 * Gaussian of that size. The detailed result is
 *
 * `source + (source - blur) * (amount / 100)`
 *
 * rounded and clamped into 0..255, where `amount` is clamped to 0..300. A
 * channel keeps its source value unless `|source - blur|` exceeds `threshold`,
 * which is clamped to 0..255, so flat areas stay flat while the texture above
 * the threshold gains contrast. Alpha is copied from the source unchanged.
 *
 * Invalid dimensions, a buffer shorter than `width * height * 4`, an amount of 0,
 * or a non-finite amount all return an unchanged copy; a non-finite radius falls
 * back to 1 and a non-finite threshold to 0. The argument buffer is never written.
 *
 * @param source - source RGBA bytes; it is never written.
 * @param width - pixel columns in `source`.
 * @param height - pixel rows in `source`.
 * @param radius - blur radius in pixels, clamped to 1..64.
 * @param amount - sharpening amount in 0..300.
 * @param threshold - smallest detail difference, in 0..255 levels, that is sharpened.
 * @returns a new buffer of the same length holding the sharpened pixels.
 */
export function applyUnsharpMask(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  amount: number,
  threshold: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(source)
  if (!hasPixelGrid(source, width, height)) return out
  const strength = Number.isFinite(amount) ? Math.min(MAX_SHARPEN_AMOUNT, Math.max(0, amount)) : 0
  if (strength === 0) return out
  const blurRadius = Number.isFinite(radius) ? Math.min(MAX_BLUR_RADIUS, Math.max(1, Math.round(radius))) : 1
  const limit = Number.isFinite(threshold) ? Math.min(MAX_LEVEL, Math.max(0, threshold)) : 0

  const temporary = new Uint8ClampedArray(width * height * RGBA_STRIDE)
  boxBlurAxis(source, temporary, width, height, blurRadius, RGBA_STRIDE, RGBA_STRIDE, width * RGBA_STRIDE)
  const blurred = new Uint8ClampedArray(width * height * RGBA_STRIDE)
  boxBlurAxis(temporary, blurred, height, width, blurRadius, width * RGBA_STRIDE, width * RGBA_STRIDE, RGBA_STRIDE)

  const detailScale = strength / MAX_PERCENT
  for (let offset = 0; offset + RGBA_STRIDE <= width * height * RGBA_STRIDE; offset += RGBA_STRIDE) {
    for (let channel = 0; channel < 3; channel += 1) {
      const index = offset + channel
      const original = source[index] ?? 0
      const detail = original - (blurred[index] ?? 0)
      if (Math.abs(detail) <= limit) continue
      out[index] = clampLevel(original + detail * detailScale)
    }
  }
  return out
}

/**
 * Smooth local noise with an edge-limited 3x3 average.
 *
 * For every pixel the 3x3 neighbourhood is averaged over the pixels whose
 * luminance is within 48 levels of the centre pixel's, so a pixel one step away
 * from an edge averages only its own side of the edge and the edge survives.
 * Fully transparent pixels are never averaged, are skipped as neighbours, and
 * keep their bytes. The average is mixed in by `strength / 100`, where `strength`
 * is clamped to 0..100, so 100 replaces each pixel with its neighbourhood mean
 * and 0 changes nothing. Any residual of the strength share keeps its own value,
 * and alpha is never written.
 *
 * Invalid dimensions, a buffer shorter than `width * height * 4`, or a strength
 * of 0 return an unchanged copy. The argument buffer is never written.
 *
 * @param source - source RGBA bytes; it is never written.
 * @param width - pixel columns in `source`.
 * @param height - pixel rows in `source`.
 * @param strength - blend strength in 0..100.
 * @returns a new buffer of the same length holding the smoothed pixels.
 */
export function applyDenoise(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  strength: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(source)
  if (!hasPixelGrid(source, width, height)) return out
  const blend = Number.isFinite(strength) ? Math.min(MAX_PERCENT, Math.max(0, strength)) / MAX_PERCENT : 0
  if (blend === 0) return out

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * RGBA_STRIDE
      const alpha = source[offset + 3] ?? 0
      if (alpha <= 0) continue
      const red = source[offset] ?? 0
      const green = source[offset + 1] ?? 0
      const blue = source[offset + 2] ?? 0
      const centerLuma = luminance(red, green, blue) * MAX_LEVEL
      let redSum = 0
      let greenSum = 0
      let blueSum = 0
      let samples = 0
      const minY = Math.max(0, y - 1)
      const maxY = Math.min(height - 1, y + 1)
      const minX = Math.max(0, x - 1)
      const maxX = Math.min(width - 1, x + 1)
      for (let row = minY; row <= maxY; row += 1) {
        for (let column = minX; column <= maxX; column += 1) {
          const neighbour = (row * width + column) * RGBA_STRIDE
          if ((source[neighbour + 3] ?? 0) <= 0) continue
          const neighbourRed = source[neighbour] ?? 0
          const neighbourGreen = source[neighbour + 1] ?? 0
          const neighbourBlue = source[neighbour + 2] ?? 0
          if (Math.abs(luminance(neighbourRed, neighbourGreen, neighbourBlue) * MAX_LEVEL - centerLuma) > DENOISE_EDGE_LIMIT) {
            continue
          }
          redSum += neighbourRed
          greenSum += neighbourGreen
          blueSum += neighbourBlue
          samples += 1
        }
      }
      if (samples === 0) continue
      out[offset] = clampLevel(red + (redSum / samples - red) * blend)
      out[offset + 1] = clampLevel(green + (greenSum / samples - green) * blend)
      out[offset + 2] = clampLevel(blue + (blueSum / samples - blue) * blend)
    }
  }
  return out
}
