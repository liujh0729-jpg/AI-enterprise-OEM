/**
 * Dependency-free, DOM-free RGBA pixel filters for the image editor: seeded
 * film grain, vignette falloff, and scanline darkening. Every filter returns a
 * new buffer, so a layer adjustment can preview a result and discard it without
 * keeping a pristine copy of the source. Nothing here decodes an image, reads
 * dimensions from the canvas, or touches the DOM.
 */

/** Red/green/blue/alpha byte layout used by every filter in this module. */
const RGBA_STRIDE = 4
/** Highest byte level and the upper bound of every percentage argument. */
const MAX_LEVEL = 255
const MAX_PERCENT = 100

/**
 * Clamp a percentage into 0..100. `NaN` and infinities are not percentages, so
 * they produce `fallback`, which makes a broken control fall back to "no
 * effect" instead of an arbitrary strength.
 */
function clampPercent(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(MAX_PERCENT, Math.max(0, value))
}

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

/**
 * Mulberry32 seeded PRNG.
 *
 * @param seed - any number; it is truncated to a 32-bit state, and `NaN` or an
 *   infinity seeds state 0.
 * @returns a generator producing the next float in `[0, 1)`.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000
  }
}

/**
 * Add deterministic signed noise to the red, green, and blue channels.
 *
 * The amplitude is `round(amount / 100 * 255)`, and each channel receives one
 * integer offset drawn uniformly from `-amplitude..amplitude`, so a fixed
 * `(pixels, amount, seed, length)` always yields the same buffer. Alpha bytes
 * and any trailing bytes of an incomplete pixel keep their value. `amount` is
 * clamped to 0..100, and a value at or below 0 (including `NaN`) returns an
 * unchanged copy.
 *
 * @param pixels - the source RGBA buffer; it is never written.
 * @param amount - noise strength in 0..100.
 * @param seed - PRNG seed; the same seed reproduces the same noise.
 * @returns a new buffer of the same length holding the noisy pixels.
 */
export function addNoise(pixels: Uint8ClampedArray, amount: number, seed: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels)
  const percent = clampPercent(amount)
  if (percent === 0) return out
  const amplitude = Math.round((percent / MAX_PERCENT) * MAX_LEVEL)
  const random = mulberry32(seed)
  for (let index = 0; index + RGBA_STRIDE <= out.length; index += RGBA_STRIDE) {
    for (let channel = 0; channel < 3; channel += 1) {
      const offset = index + channel
      const delta = Math.floor(random() * (amplitude * 2 + 1)) - amplitude
      // The clamped write keeps the sum inside the byte range.
      out[offset] = (pixels[offset] ?? 0) + delta
    }
  }
  return out
}

/**
 * Darken a buffer toward its edges with a smooth radial falloff.
 *
 * Distance is normalized per axis so the centre is 0 and each corner is 1, and
 * nothing inside `radius` changes. Beyond the radius the strength follows a
 * smoothstep ramp, reaching `amount` of the way to black at a corner. Alpha is
 * never written by this filter.
 *
 * `amount` is clamped to 0..100 and `radius` to 0..1; a non-finite radius falls
 * back to 0.75, and a radius of 1 disables the effect because no pixel lies
 * outside it. An amount of 0, a non-finite amount, invalid dimensions, or a
 * buffer shorter than `width * height * 4` returns an unchanged copy.
 *
 * @param pixels - the source RGBA buffer; it is never written.
 * @param width - image width in pixels.
 * @param height - image height in pixels.
 * @param amount - darkening strength in 0..100.
 * @param radius - normalized radius left untouched, defaulting to 0.75.
 * @returns a new buffer of the same length holding the shaded pixels.
 */
export function applyVignette(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
  radius = 0.75,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels)
  if (!hasPixelGrid(pixels, width, height)) return out
  const strength = clampPercent(amount) / MAX_PERCENT
  if (strength === 0) return out
  const innerRadius = Number.isFinite(radius) ? Math.min(1, Math.max(0, radius)) : 0.75
  if (innerRadius >= 1) return out
  const edge = 1 - innerRadius
  for (let y = 0; y < height; y += 1) {
    const normalizedY = ((y + 0.5) / height) * 2 - 1
    for (let x = 0; x < width; x += 1) {
      const normalizedX = ((x + 0.5) / width) * 2 - 1
      const distance = Math.hypot(normalizedX, normalizedY) / Math.SQRT2
      const falloff = Math.min(1, Math.max(0, (distance - innerRadius) / edge))
      if (falloff === 0) continue
      const factor = 1 - strength * falloff * falloff * (3 - 2 * falloff)
      const offset = (y * width + x) * RGBA_STRIDE
      for (let channel = 0; channel < 3; channel += 1) {
        const source = offset + channel
        out[source] = (pixels[source] ?? 0) * factor
      }
    }
  }
  return out
}

/**
 * Darken every nth row of a buffer, leaving alpha untouched.
 *
 * Rows whose index is a multiple of `spacing` (0, spacing, 2 * spacing, ...)
 * are scaled to `1 - opacity / 100` of their red, green, and blue values. Alpha
 * is never written by this filter.
 *
 * `spacing` is floored and clamped to at least 1, so a value below 1 or a
 * non-finite value darkens every row. `opacity` is clamped to 0..100; an
 * opacity of 0 or a non-finite opacity, invalid dimensions, or a buffer shorter
 * than `width * height * 4` returns an unchanged copy.
 *
 * @param pixels - the source RGBA buffer; it is never written.
 * @param width - image width in pixels.
 * @param height - image height in pixels.
 * @param spacing - row period in pixels, floored and at least 1.
 * @param opacity - darkening strength in 0..100.
 * @returns a new buffer of the same length holding the striped pixels.
 */
export function addScanlines(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  spacing: number,
  opacity: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels)
  if (!hasPixelGrid(pixels, width, height)) return out
  const strength = clampPercent(opacity) / MAX_PERCENT
  if (strength === 0) return out
  const step = Number.isFinite(spacing) ? Math.max(1, Math.floor(spacing)) : 1
  const factor = 1 - strength
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * RGBA_STRIDE
      for (let channel = 0; channel < 3; channel += 1) {
        const source = offset + channel
        out[source] = (pixels[source] ?? 0) * factor
      }
    }
  }
  return out
}
