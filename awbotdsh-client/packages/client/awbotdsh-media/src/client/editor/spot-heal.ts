/**
 * Dependency-free, DOM-free spot healing for the image editor: one ring-sampled
 * colour read and one circular patch blend. Nothing here decodes an image or
 * touches a canvas, so a layer adjustment can preview a heal and discard it.
 */

/** Red/green/blue/alpha byte layout used by every buffer read here. */
const RGBA_STRIDE = 4
/** Highest byte level. */
const MAX_LEVEL = 255
/** Alpha at or below this value is treated as an empty pixel. */
const EMPTY_ALPHA = 0
/** Radius multiplier of the sampling ring outside the healed circle. */
const RING_OUTER_FACTOR = 2

/** A sampled or fallback colour in 0..255 byte levels. */
export interface RingColor {
  r: number
  g: number
  b: number
  a: number
}

const TRANSPARENT: RingColor = { r: 0, g: 0, b: 0, a: 0 }

/**
 * Whether `width` and `height` address at least `width * height` whole RGBA
 * pixels inside `pixels`. Non-integer, zero, and negative dimensions fail, as
 * does a buffer shorter than the stated grid; longer buffers are accepted.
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

/** Clamp a radius-like value into `min`..`max`, with `fallback` for non-finite input. */
function clampRange(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

/** Whether `x`, `y` address a whole pixel inside the grid. */
function inBounds(width: number, height: number, x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y)
    && x >= 0 && y >= 0 && x < width && y < height
}

/**
 * Average the colour of a circular ring around a point.
 *
 * A pixel joins the sample when its integer coordinate lies inside the image and
 * its distance from `(centerX, centerY)` is at least `innerRadius` and at most
 * `outerRadius`. Radii are clamped to 0 and above, `outerRadius` is raised to
 * `innerRadius` when it is smaller, and a non-finite radius falls back to 0. A
 * pixel whose alpha is 0 contributes nothing; RGB is averaged unweighted and
 * alpha is the mean of the sampled alphas, all rounded into 0..255.
 *
 * When the ring holds no sample, the caller's centre pixel is returned as it is
 * if that pixel is in bounds; otherwise the result is transparent black. An
 * invalid grid likewise has no centre pixel to fall back to, so it reads as
 * transparent black.
 *
 * @param source - source RGBA bytes; it is never written.
 * @param width - pixel columns in `source`.
 * @param height - pixel rows in `source`.
 * @param centerX - ring centre column, in pixels; fractional values are allowed.
 * @param centerY - ring centre row, in pixels; fractional values are allowed.
 * @param innerRadius - smallest sampled distance, clamped to 0 and above.
 * @param outerRadius - largest sampled distance, clamped to `innerRadius` and above.
 * @returns the averaged ring colour, or the documented fallback.
 */
export function sampleRingColor(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  centerX: number,
  centerY: number,
  innerRadius: number,
  outerRadius: number,
): RingColor {
  if (!hasPixelGrid(source, width, height)) return { ...TRANSPARENT }
  const inner = clampRange(innerRadius, 0, Number.MAX_SAFE_INTEGER, 0)
  const outer = Math.max(inner, clampRange(outerRadius, 0, Number.MAX_SAFE_INTEGER, 0))
  const centered = Number.isFinite(centerX) && Number.isFinite(centerY)

  let redSum = 0
  let greenSum = 0
  let blueSum = 0
  let alphaSum = 0
  let samples = 0
  if (centered) {
    const minX = Math.max(0, Math.floor(centerX - outer))
    const maxX = Math.min(width - 1, Math.ceil(centerX + outer))
    const minY = Math.max(0, Math.floor(centerY - outer))
    const maxY = Math.min(height - 1, Math.ceil(centerY + outer))
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const distance = Math.hypot(x - centerX, y - centerY)
        if (distance < inner || distance > outer) continue
        const offset = (y * width + x) * RGBA_STRIDE
        const alpha = source[offset + 3] ?? 0
        if (alpha <= EMPTY_ALPHA) continue
        redSum += source[offset] ?? 0
        greenSum += source[offset + 1] ?? 0
        blueSum += source[offset + 2] ?? 0
        alphaSum += alpha
        samples += 1
      }
    }
  }
  if (samples > 0) {
    return {
      r: clampLevel(redSum / samples),
      g: clampLevel(greenSum / samples),
      b: clampLevel(blueSum / samples),
      a: clampLevel(alphaSum / samples),
    }
  }

  const centerColumn = Math.round(centerX)
  const centerRow = Math.round(centerY)
  if (!inBounds(width, height, centerColumn, centerRow)) return { ...TRANSPARENT }
  const offset = (centerRow * width + centerColumn) * RGBA_STRIDE
  return {
    r: source[offset] ?? 0,
    g: source[offset + 1] ?? 0,
    b: source[offset + 2] ?? 0,
    a: source[offset + 3] ?? 0,
  }
}

/**
 * Blend a circular patch toward the colour of the ring that surrounds it.
 *
 * The ring is sampled from `source` with `sampleRingColor` between `radius` and
 * `radius * 2`; the pixel at the centre is therefore never part of the sample.
 * A pixel whose distance from the centre is at most `radius` is blended by
 *
 * `weight = strength * smoothstep(1 - distance / radius)`
 *
 * where `smoothstep(t) = t * t * (3 - 2 * t)`. The weight is the share of the
 * ring colour mixed in, so a patch centre takes the full ring colour at
 * `strength` 1 while the rim keeps its own value. Alpha is never written.
 *
 * `radius` is clamped to 0 and above and `strength` to 0..1, where a non-finite
 * radius, a radius of 0, a strength of 0, or a non-finite strength leaves the
 * buffer unchanged. A centre outside the image heals nothing rather than moving
 * to the nearest edge. When the ring holds no opaque sample and the centre pixel
 * itself is transparent, there is no colour to heal with, so the buffer is
 * returned unchanged.
 *
 * @param source - source RGBA bytes; it is never written.
 * @param width - pixel columns in `source`.
 * @param height - pixel rows in `source`.
 * @param centerX - patch centre column, in pixels; fractional values are allowed.
 * @param centerY - patch centre row, in pixels; fractional values are allowed.
 * @param radius - patch radius in pixels, clamped to 0 and above.
 * @param strength - blend strength in 0..1.
 * @returns a new buffer of the same length holding the healed pixels.
 */
export function healPatch(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  centerX: number,
  centerY: number,
  radius: number,
  strength: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(source)
  if (!hasPixelGrid(source, width, height)) return out
  if (!Number.isFinite(centerX) || !Number.isFinite(centerY)) return out
  if (centerX < 0 || centerY < 0 || centerX >= width || centerY >= height) return out
  const patchRadius = clampRange(radius, 0, Number.MAX_SAFE_INTEGER, 0)
  if (patchRadius <= 0) return out
  const blend = clampRange(strength, 0, 1, 0)
  if (blend <= 0) return out

  const ring = sampleRingColor(source, width, height, centerX, centerY, patchRadius, patchRadius * RING_OUTER_FACTOR)
  if (ring.a <= EMPTY_ALPHA) return out

  const minX = Math.max(0, Math.floor(centerX - patchRadius))
  const maxX = Math.min(width - 1, Math.ceil(centerX + patchRadius))
  const minY = Math.max(0, Math.floor(centerY - patchRadius))
  const maxY = Math.min(height - 1, Math.ceil(centerY + patchRadius))
  const ringLevels = [ring.r, ring.g, ring.b]
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const distance = Math.hypot(x - centerX, y - centerY)
      if (distance > patchRadius) continue
      const falloff = 1 - distance / patchRadius
      const weight = blend * falloff * falloff * (3 - 2 * falloff)
      if (weight <= 0) continue
      const offset = (y * width + x) * RGBA_STRIDE
      for (let channel = 0; channel < 3; channel += 1) {
        const index = offset + channel
        const current = source[index] ?? 0
        out[index] = clampLevel(current + ((ringLevels[channel] ?? current) - current) * weight)
      }
    }
  }
  return out
}
