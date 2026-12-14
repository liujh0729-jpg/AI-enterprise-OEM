/**
 * Dependency-free Adobe `.cube` 3D LUT support for the image editor. Parsing
 * reads text only and applying a LUT is one buffer pass, so nothing here decodes
 * an image, loads a file, or touches a canvas, the DOM, or a framework.
 */

/** One parsed 3D lookup table, with the cube held in file order. */
export interface CubeLut {
  /** Lattice edge length; the table holds `size ** 3` entries. */
  size: number
  /** Input value mapped to lattice index 0, per red, green, and blue. */
  domainMin: [number, number, number]
  /** Input value mapped to lattice index `size - 1`, per red, green, and blue. */
  domainMax: [number, number, number]
  /**
   * Output red, green, and blue in 0..1, three floats per entry, ordered red
   * fastest, then green, then blue — the `.cube` file order.
   */
  data: Float32Array
}

/** Largest lattice accepted; a size-128 cube is already ~6 million floats. */
const MAX_CUBE_SIZE = 128
/** Red/green/blue/alpha pixel layout used by `applyCubeLut`. */
const RGBA_STRIDE = 4
/** Channel offsets of red, green, and blue inside a pixel. */
const CHANNELS = 3

/**
 * Parse an Adobe `.cube` 3D LUT.
 *
 * Blank lines and `#` comment lines are skipped, and directives are matched
 * case-insensitively. `TITLE` is accepted and discarded; `LUT_3D_SIZE` and the
 * entry rows are required; `DOMAIN_MIN` and `DOMAIN_MAX` default to 0 0 0 and
 * 1 1 1. Each entry row must carry exactly three finite numbers, and the row
 * count must be exactly `size ** 3`.
 *
 * @param text - the file contents as text; `\n`, `\r\n`, and `\r` line breaks are accepted.
 * @returns the parsed cube, with alpha taking no part in it.
 * @throws Error naming the offending line or directive when the text is not a
 * usable 3D LUT: 1D tables, a missing or out-of-range size, a wrong entry count,
 * or a non-finite number.
 */
export function parseCubeLut(text: string): CubeLut {
  let size: number | undefined
  let domainMin: [number, number, number] = [0, 0, 0]
  let domainMax: [number, number, number] = [1, 1, 1]
  const entries: number[] = []
  const lines = text.split(/\r\n|\r|\n/)
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const trimmed = (lines[lineIndex] ?? '').trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const tokens = trimmed.split(/\s+/)
    const keyword = (tokens[0] ?? '').toUpperCase()
    if (keyword === 'TITLE') continue
    // A row that opens with a number is an entry, whatever else it holds; the
    // arity check below still rejects it.
    if (!Number.isNaN(Number(tokens[0]))) {
      entries.push(...readEntry(tokens, lineIndex))
      continue
    }
    if (keyword === 'LUT_1D_SIZE' || keyword === 'LUT_1D_INPUT_RANGE') {
      throw new Error(`line ${lineIndex + 1}: only 3D LUTs are supported, found ${keyword}`)
    }
    if (keyword === 'LUT_3D_SIZE') {
      const parsed = Number(tokens[1])
      if (tokens.length !== 2 || !Number.isInteger(parsed) || parsed < 1 || parsed > MAX_CUBE_SIZE) {
        throw new Error(
          `line ${lineIndex + 1}: LUT_3D_SIZE must be an integer from 1 to ${MAX_CUBE_SIZE}, got ${trimmed.slice(keyword.length).trim() || 'nothing'}`,
        )
      }
      size = parsed
      continue
    }
    if (keyword === 'DOMAIN_MIN' || keyword === 'DOMAIN_MAX') {
      const triple = readTriple(tokens, lineIndex, 1, keyword)
      if (keyword === 'DOMAIN_MIN') domainMin = triple
      else domainMax = triple
      continue
    }
    throw new Error(`line ${lineIndex + 1}: unrecognized directive ${JSON.stringify(tokens[0] ?? '')}`)
  }
  if (size === undefined) throw new Error('missing LUT_3D_SIZE directive')
  const expected = size ** 3
  if (entries.length !== expected * CHANNELS) {
    throw new Error(`LUT_3D_SIZE ${size} needs ${expected} entries, found ${entries.length / CHANNELS}`)
  }
  return { size, domainMin, domainMax, data: Float32Array.from(entries) }
}

/** Read one lattice row: exactly three finite numbers, no keyword. */
function readEntry(tokens: string[], lineIndex: number): [number, number, number] {
  return readTriple(tokens, lineIndex, 0, 'entry')
}

/**
 * Read three finite numbers starting at `offset`, or throw naming the line.
 *
 * @param tokens - the whitespace-split line.
 * @param lineIndex - zero-based line for the error message.
 * @param offset - index of the first number; 0 for an entry, 1 after a keyword.
 * @param label - the directive name reported in errors.
 */
function readTriple(tokens: string[], lineIndex: number, offset: number, label: string): [number, number, number] {
  if (tokens.length !== offset + CHANNELS) {
    throw new Error(`line ${lineIndex + 1}: ${label} needs three numbers, got ${JSON.stringify(tokens.slice(offset).join(' '))}`)
  }
  const values: [number, number, number] = [0, 0, 0]
  for (let channel = 0; channel < CHANNELS; channel += 1) {
    const token = tokens[offset + channel] ?? ''
    const value = Number(token)
    if (token === '' || !Number.isFinite(value)) {
      throw new Error(`line ${lineIndex + 1}: ${label} has a non-finite number ${JSON.stringify(token)}`)
    }
    values[channel] = value
  }
  return values
}

/**
 * Build the text of an identity `.cube` LUT.
 *
 * Useful for fixtures and for round-tripping a parser test. Rows are written in
 * file order (red fastest) with six decimal places, so the result is identical
 * for every call with the same `size`.
 *
 * @param size - lattice edge length, an integer from 1 to 128.
 * @returns the complete `.cube` file contents.
 * @throws Error when `size` is not an integer within 1..128.
 */
export function writeCubeIdentity(size: number): string {
  if (!Number.isInteger(size) || size < 1 || size > MAX_CUBE_SIZE) {
    throw new Error(`writeCubeIdentity: size must be an integer from 1 to ${MAX_CUBE_SIZE}, got ${size}`)
  }
  const last = size - 1
  const scale = last > 0 ? 1 / last : 0
  const rows: string[] = [`TITLE "Identity"`, `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1']
  for (let blue = 0; blue < size; blue += 1) {
    for (let green = 0; green < size; green += 1) {
      for (let red = 0; red < size; red += 1) {
        rows.push(`${(red * scale).toFixed(6)} ${(green * scale).toFixed(6)} ${(blue * scale).toFixed(6)}`)
      }
    }
  }
  return `${rows.join('\n')}\n`
}

/** Read one float from the lattice data, treating a hole as zero. */
function latticeAt(data: Float32Array, index: number): number {
  return data[index] ?? 0
}

/**
 * Apply a 3D LUT to an RGBA buffer with trilinear interpolation.
 *
 * Each colour is normalised by the LUT domain into 0..1, clamped to the cube
 * edge, and interpolated between the eight surrounding lattice entries; alpha
 * and any trailing bytes of an incomplete pixel keep their source value. The
 * result is mixed with the source by `strength`, so 0 leaves colours untouched
 * and 1 is the full LUT.
 *
 * @param source - the RGBA source buffer; it is never written.
 * @param width - image width in pixels.
 * @param height - image height in pixels.
 * @param lut - the parsed cube to apply.
 * @param strength - mix factor, clamped to 0..1; NaN behaves as 1.
 * @returns a new buffer of the same length as `source`. A cube whose `data`
 * length disagrees with its `size`, or non-positive dimensions, leave the copy
 * unchanged.
 */
export function applyCubeLut(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  lut: CubeLut,
  strength = 1,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(source)
  const size = lut.size
  if (!Number.isInteger(size) || size < 1 || size > MAX_CUBE_SIZE) return out
  if (lut.data.length !== size ** 3 * CHANNELS) return out
  if (!(width > 0 && height > 0) || !Number.isInteger(width) || !Number.isInteger(height)) return out
  const amount = Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 1
  if (amount === 0) return out
  const pixels = Math.min(Math.floor(width * height), Math.floor(out.length / RGBA_STRIDE))
  if (pixels <= 0) return out
  const [minR, minG, minB] = lut.domainMin
  const [maxR, maxG, maxB] = lut.domainMax
  const spanR = maxR - minR
  const spanG = maxG - minG
  const spanB = maxB - minB
  const { data } = lut
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const base = pixel * RGBA_STRIDE
    const axisR = resolveAxis(source[base] ?? 0, minR, spanR, size)
    const axisG = resolveAxis(source[base + 1] ?? 0, minG, spanG, size)
    const axisB = resolveAxis(source[base + 2] ?? 0, minB, spanB, size)
    for (let channel = 0; channel < CHANNELS; channel += 1) {
      const origin = source[base + channel] ?? 0
      const value = interpolate(data, size, channel, axisR, axisG, axisB)
      out[base + channel] = origin + (value * 255 - origin) * amount
    }
  }
  return out
}

/** One axis of the cube: the two lattice indices around a sample and its weight. */
interface CubeAxis {
  low: number
  high: number
  fraction: number
}

/**
 * Map a stored byte to its lattice position on one axis: subtract the domain
 * minimum, divide by the domain span, clamp to 0..1, and scale to the lattice.
 * A zero or reversed span pins the axis to index 0.
 */
function resolveAxis(value: number, domainMin: number, span: number, size: number): CubeAxis {
  const lastIndex = size - 1
  if (span === 0) return { low: 0, high: Math.min(1, lastIndex), fraction: 0 }
  const normalized = Math.min(1, Math.max(0, (value / 255 - domainMin) / span))
  const position = normalized * lastIndex
  const low = Math.min(lastIndex, Math.floor(position))
  const high = Math.min(lastIndex, low + 1)
  return { low, high, fraction: position - low }
}

/**
 * Trilinearly interpolate one channel from the eight lattice corners around a
 * sample, folding the red, then green, then blue axis.
 */
function interpolate(data: Float32Array, size: number, channel: number, axisR: CubeAxis, axisG: CubeAxis, axisB: CubeAxis): number {
  const at = (r: number, g: number, b: number): number =>
    latticeAt(data, ((b * size + g) * size + r) * CHANNELS + channel)
  const c000 = at(axisR.low, axisG.low, axisB.low)
  const c100 = at(axisR.high, axisG.low, axisB.low)
  const c010 = at(axisR.low, axisG.high, axisB.low)
  const c110 = at(axisR.high, axisG.high, axisB.low)
  const c001 = at(axisR.low, axisG.low, axisB.high)
  const c101 = at(axisR.high, axisG.low, axisB.high)
  const c011 = at(axisR.low, axisG.high, axisB.high)
  const c111 = at(axisR.high, axisG.high, axisB.high)
  const fr = axisR.fraction
  const fg = axisG.fraction
  const fb = axisB.fraction
  const c00 = c000 + (c100 - c000) * fr
  const c10 = c010 + (c110 - c010) * fr
  const c01 = c001 + (c101 - c001) * fr
  const c11 = c011 + (c111 - c011) * fr
  const greenLow = c00 + (c10 - c00) * fg
  const greenHigh = c01 + (c11 - c01) * fg
  return greenLow + (greenHigh - greenLow) * fb
}
