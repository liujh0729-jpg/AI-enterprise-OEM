/**
 * Dependency-free, DOM-free content-aware fill for the image editor.
 *
 * `inpaintMask` fills a masked hole by iterative neighbour diffusion: a masked
 * pixel takes the weighted average of the pixels already known on its 8-pixel
 * border, and each filled ring becomes the frontier for the next iteration, so
 * colour travels inward from the hole edge. Pixels outside the hole are copied
 * byte for byte, and the source buffer and mask are never written, so a caller
 * can preview a fill and discard it without keeping a pristine copy. Nothing
 * here decodes an image, reads dimensions from a canvas, or touches the DOM or
 * the network.
 *
 * All-masked case: when the mask covers every pixel there is no colour to
 * diffuse from, so the hole is filled with transparent black (`0, 0, 0, 0`).
 */

/** Red/green/blue/alpha byte layout used by the pixel buffer. */
const RGBA_STRIDE = 4
/** Highest byte level of a colour channel. */
const BYTE_MAX = 255
/** Iteration count used when the caller does not name one. */
const DEFAULT_ITERATIONS = 32
/** Largest accepted iteration count; larger requests are clamped. */
const MAX_ITERATIONS = 512
/** Weight of a directly adjacent (orthogonal) neighbour; diagonals weigh 1. */
const ORTHOGONAL_WEIGHT = 2
/** Chamfer distance of a diagonal step, approximating a unit circle. */
const DIAGONAL_DISTANCE = Math.SQRT2

/** Tuning for {@link inpaintMask}. */
export interface InpaintOptions {
  /**
   * Diffusion sweeps over the hole. Values are floored and clamped to 1..512;
   * a missing or non-finite value uses 32. Each sweep fills one ring of the
   * hole, so a hole deeper than the count leaves interior pixels to the final
   * average pass.
   */
  iterations?: number
}

function isPositiveSize(value: number): boolean {
  return Number.isInteger(value) && value > 0
}

/**
 * Whether `width` and `height` name a grid whose RGBA pixels and mask bytes are
 * both fully present. A buffer longer than the grid is accepted and its extra
 * bytes pass through untouched.
 */
function hasRgbaGrid(source: Uint8ClampedArray, width: number, height: number, mask: Uint8Array): boolean {
  return isPositiveSize(width)
    && isPositiveSize(height)
    && source.length >= width * height * RGBA_STRIDE
    && mask.length >= width * height
}

/** Floor `iterations` into 1..512; a missing or non-finite value uses the default. */
function clampIterations(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_ITERATIONS
  return Math.min(MAX_ITERATIONS, Math.max(1, Math.floor(value)))
}

/** Phases of a radius argument: negative, non-finite, and fractional values degrade safely. */
function clampRadius(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.floor(value))
}

/**
 * Count the masked pixels of a mask plane.
 *
 * Every non-zero byte counts, so a feathered or thresholded mask reports the
 * same number as its binary form. The mask is never written.
 *
 * @param mask - row-major mask bytes; non-zero marks a hole.
 * @returns how many entries are non-zero.
 */
export function maskedPixelCount(mask: Uint8Array): number {
  let count = 0
  for (let index = 0; index < mask.length; index += 1) {
    if ((mask[index] ?? 0) !== 0) count += 1
  }
  return count
}

/**
 * Fill the masked hole of an RGBA buffer by inward colour diffusion.
 *
 * Known pixels (mask 0) are copied exactly; only masked pixels are rewritten.
 * Each iteration averages the settled neighbours of every hole pixel on the
 * frontier — orthogonal neighbours weigh 2, diagonals 1 — and commits the whole
 * ring at once, so scan order does not affect the result and the same inputs
 * always produce the same bytes. Hole pixels deeper than `iterations` rings,
 * which happens with a large hole and a small count, take the average colour of
 * the originally known pixels instead, so the hole is always fully filled.
 *
 * An empty mask returns an unchanged copy. An all-masked grid has no colour to
 * diffuse from and is filled with transparent black (`0, 0, 0, 0`). Invalid
 * dimensions, a source shorter than `width * height * 4`, or a mask shorter
 * than `width * height` also return an unchanged copy. Trailing bytes beyond
 * the grid keep their value.
 *
 * @param source - source RGBA rows; it is never written.
 * @param width - image width in pixels.
 * @param height - image height in pixels.
 * @param mask - row-major mask, `width * height` bytes, non-zero marks a hole.
 * @param options - iteration tuning, see {@link InpaintOptions}.
 * @returns a new buffer of the same length holding the filled image.
 */
export function inpaintMask(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Uint8Array,
  options: InpaintOptions = {},
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(source)
  if (!hasRgbaGrid(source, width, height, mask)) return out
  const pixelCount = width * height
  const colors = new Float64Array(pixelCount * RGBA_STRIDE)
  const settled = new Uint8Array(pixelCount)
  const frontier: number[] = []
  let knownPixels = 0
  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * RGBA_STRIDE
    for (let channel = 0; channel < RGBA_STRIDE; channel += 1) {
      colors[offset + channel] = source[offset + channel] ?? 0
    }
    if ((mask[index] ?? 0) === 0) {
      settled[index] = 1
      knownPixels += 1
    } else {
      frontier.push(index)
    }
  }
  if (frontier.length === 0) return out
  if (knownPixels === 0) {
    // No colour to diffuse from: every masked pixel becomes transparent black.
    for (const index of frontier) {
      const offset = index * RGBA_STRIDE
      for (let channel = 0; channel < RGBA_STRIDE; channel += 1) colors[offset + channel] = 0
    }
    writeHoles(out, colors, mask, pixelCount)
    return out
  }

  const limit = clampIterations(options.iterations)
  const scratch = new Float64Array(frontier.length * RGBA_STRIDE)
  const fills: number[] = []
  const remaining = frontier
  for (let iteration = 0; iteration < limit && remaining.length > 0; iteration += 1) {
    let filled = 0
    for (let slot = 0; slot < remaining.length; slot += 1) {
      const index = remaining[slot] ?? 0
      const x = index % width
      const y = (index - x) / width
      let weight = 0
      let sumR = 0
      let sumG = 0
      let sumB = 0
      let sumA = 0
      for (let dy = -1; dy <= 1; dy += 1) {
        const row = y + dy
        if (row < 0 || row >= height) continue
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue
          const column = x + dx
          if (column < 0 || column >= width) continue
          const neighbor = row * width + column
          if (settled[neighbor] === 0) continue
          const neighborWeight = dx === 0 || dy === 0 ? ORTHOGONAL_WEIGHT : 1
          const offset = neighbor * RGBA_STRIDE
          weight += neighborWeight
          sumR += (colors[offset] ?? 0) * neighborWeight
          sumG += (colors[offset + 1] ?? 0) * neighborWeight
          sumB += (colors[offset + 2] ?? 0) * neighborWeight
          sumA += (colors[offset + 3] ?? 0) * neighborWeight
        }
      }
      if (weight === 0) continue
      const base = filled * RGBA_STRIDE
      scratch[base] = sumR / weight
      scratch[base + 1] = sumG / weight
      scratch[base + 2] = sumB / weight
      scratch[base + 3] = sumA / weight
      fills[filled] = index
      filled += 1
    }
    if (filled === 0) break
    for (let slot = 0; slot < filled; slot += 1) {
      const index = fills[slot] ?? 0
      const offset = index * RGBA_STRIDE
      const base = slot * RGBA_STRIDE
      for (let channel = 0; channel < RGBA_STRIDE; channel += 1) {
        colors[offset + channel] = scratch[base + channel] ?? 0
      }
      settled[index] = 1
    }
    let kept = 0
    for (let slot = 0; slot < remaining.length; slot += 1) {
      const index = remaining[slot] ?? 0
      if (settled[index] !== 0) continue
      remaining[kept] = index
      kept += 1
    }
    remaining.length = kept
  }

  if (remaining.length > 0) {
    // The iteration budget ended before the deepest pixels were reached: give
    // them the mean of the colours that were known in the source.
    let sumR = 0
    let sumG = 0
    let sumB = 0
    let sumA = 0
    let count = 0
    for (let index = 0; index < pixelCount; index += 1) {
      if ((mask[index] ?? 0) !== 0) continue
      const offset = index * RGBA_STRIDE
      sumR += source[offset] ?? 0
      sumG += source[offset + 1] ?? 0
      sumB += source[offset + 2] ?? 0
      sumA += source[offset + 3] ?? 0
      count += 1
    }
    const average = count > 0 ? [sumR / count, sumG / count, sumB / count, sumA / count] : [0, 0, 0, 0]
    for (const index of remaining) {
      const offset = index * RGBA_STRIDE
      for (let channel = 0; channel < RGBA_STRIDE; channel += 1) {
        colors[offset + channel] = average[channel] ?? 0
      }
    }
  }

  writeHoles(out, colors, mask, pixelCount)
  return out
}

/** Copy the diffused colours of masked pixels back into the byte buffer. */
function writeHoles(out: Uint8ClampedArray, colors: Float64Array, mask: Uint8Array, pixelCount: number): void {
  for (let index = 0; index < pixelCount; index += 1) {
    if ((mask[index] ?? 0) === 0) continue
    const offset = index * RGBA_STRIDE
    for (let channel = 0; channel < RGBA_STRIDE; channel += 1) {
      out[offset + channel] = Math.round(colors[offset + channel] ?? 0)
    }
  }
}

/**
 * Grow a mask outward by a disc-shaped structuring element.
 *
 * Every non-zero pixel becomes a filled disc of `radius` pixels (Euclidean
 * spans: radius 1 is a cross, radius 2 a rounded diamond), clipped to the grid.
 * Existing non-zero values keep their byte, new pixels become 255, and mask
 * bytes past the grid pass through unchanged. `radius` is floored and clamped
 * to at least 0; a radius of 0, a non-finite radius, invalid dimensions, or a
 * mask shorter than `width * height` returns an unchanged copy.
 *
 * @param mask - row-major mask; it is never written.
 * @param width - mask width in pixels.
 * @param height - mask height in pixels.
 * @param radius - growth in pixels.
 * @returns a new mask of the same length.
 */
export function dilateMask(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const out = new Uint8Array(mask)
  if (!isPositiveSize(width) || !isPositiveSize(height) || mask.length < width * height) return out
  const step = clampRadius(radius)
  if (step === 0) return out
  const pixelCount = width * height
  const seeds: number[] = []
  for (let index = 0; index < pixelCount; index += 1) {
    if ((mask[index] ?? 0) !== 0) seeds.push(index)
  }
  for (const seed of seeds) {
    const x = seed % width
    const y = (seed - x) / width
    for (let dy = -step; dy <= step; dy += 1) {
      const row = y + dy
      if (row < 0 || row >= height) continue
      const span = Math.floor(Math.sqrt(step * step - dy * dy))
      const from = Math.max(0, x - span)
      const to = Math.min(width - 1, x + span)
      const rowOffset = row * width
      for (let column = from; column <= to; column += 1) {
        const target = rowOffset + column
        if ((out[target] ?? 0) === 0) out[target] = BYTE_MAX
      }
    }
  }
  return out
}

/**
 * Two-pass chamfer distance from every pixel to the nearest masked pixel.
 * Masked pixels are 0, and unmasked pixels approach the hole in steps of 1
 * (orthogonal) and `sqrt(2)` (diagonal) without leaving the grid.
 */
function chamferDistance(mask: Uint8Array, width: number, height: number): Float64Array {
  const pixelCount = width * height
  const distance = new Float64Array(pixelCount)
  for (let index = 0; index < pixelCount; index += 1) {
    distance[index] = (mask[index] ?? 0) !== 0 ? 0 : Number.POSITIVE_INFINITY
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x
      if (distance[index] === 0) continue
      let best = distance[index] ?? Number.POSITIVE_INFINITY
      if (y > 0) {
        best = Math.min(best, (distance[index - width] ?? Number.POSITIVE_INFINITY) + 1)
        if (x > 0) best = Math.min(best, (distance[index - width - 1] ?? Number.POSITIVE_INFINITY) + DIAGONAL_DISTANCE)
        if (x + 1 < width) best = Math.min(best, (distance[index - width + 1] ?? Number.POSITIVE_INFINITY) + DIAGONAL_DISTANCE)
      }
      if (x > 0) best = Math.min(best, (distance[index - 1] ?? Number.POSITIVE_INFINITY) + 1)
      distance[index] = best
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      const index = y * width + x
      if (distance[index] === 0) continue
      let best = distance[index] ?? Number.POSITIVE_INFINITY
      if (y + 1 < height) {
        best = Math.min(best, (distance[index + width] ?? Number.POSITIVE_INFINITY) + 1)
        if (x > 0) best = Math.min(best, (distance[index + width - 1] ?? Number.POSITIVE_INFINITY) + DIAGONAL_DISTANCE)
        if (x + 1 < width) best = Math.min(best, (distance[index + width + 1] ?? Number.POSITIVE_INFINITY) + DIAGONAL_DISTANCE)
      }
      if (x + 1 < width) best = Math.min(best, (distance[index + 1] ?? Number.POSITIVE_INFINITY) + 1)
      distance[index] = best
    }
  }
  return distance
}

/**
 * Soft alpha plane for blending an inpainted patch into its surroundings.
 *
 * Masked pixels are fully opaque (255). Unmasked pixels fade to zero over
 * `feather` pixels outward from the hole edge: a pixel at chamfer distance `d`
 * from the hole gets `round(255 * (1 - d / feather))`, so the ring directly at
 * the edge is the least transparent and everything at or beyond `feather` is
 * zero. `feather` is floored and clamped to at least 0; a feather of 0 (or a
 * non-finite one) is a hard edge with no blended band.
 *
 * An empty mask, invalid dimensions, or a mask shorter than `width * height`
 * returns an all-zero plane, which blends nothing. Bytes past the grid are
 * zero. The mask is never written.
 *
 * @param mask - row-major mask; it is never written.
 * @param width - mask width in pixels.
 * @param height - mask height in pixels.
 * @param feather - blend band width in pixels.
 * @returns a new plane of the same length holding 0..255 blend alpha.
 */
export function featherHoleMask(mask: Uint8Array, width: number, height: number, feather: number): Uint8Array {
  const out = new Uint8Array(mask.length)
  if (!isPositiveSize(width) || !isPositiveSize(height) || mask.length < width * height) return out
  const pixelCount = width * height
  const ramp = clampRadius(feather)
  const distance = chamferDistance(mask, width, height)
  for (let index = 0; index < pixelCount; index += 1) {
    const value = distance[index] ?? Number.POSITIVE_INFINITY
    if (value === 0) {
      out[index] = BYTE_MAX
    } else if (value <= ramp) {
      out[index] = Math.round(BYTE_MAX * (1 - value / ramp))
    }
  }
  return out
}
