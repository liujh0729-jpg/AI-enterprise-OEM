/**
 * Dependency-free, DOM-free tone suggestions for the image editor. The caller
 * decodes a layer into an RGBA buffer and asks for Levels values; the editor
 * presents the suggestion as a control, so this module never allocates a
 * canvas, reads a DOM node, or keeps any state between calls.
 */

import type { LevelsSettings } from './adjustments-lut.js'

/** Red/green/blue/alpha byte layout of every buffer read here. */
const RGBA_STRIDE = 4
/** One histogram bin per byte level. */
const BIN_COUNT = 256
/** Highest byte level. */
const MAX_LEVEL = BIN_COUNT - 1
/** Upper bound of the per-end clip percentage in points. */
const MAX_CLIP_PERCENT = 10
/** Rec. 709 luma weights; alpha carries no tone. */
const LUMA_RED = 0.2126
const LUMA_GREEN = 0.7152
const LUMA_BLUE = 0.0722
/** Gains outside this range would be an implausible correction. */
const MIN_GAIN = 0.5
const MAX_GAIN = 2

const IDENTITY_LEVELS: LevelsSettings = { inBlack: 0, inWhite: MAX_LEVEL, gamma: 1, outBlack: 0, outWhite: MAX_LEVEL }
const NEUTRAL_GAINS = { r: 1, g: 1, b: 1 }

/**
 * Whether `width` and `height` address at least `width * height` whole RGBA
 * pixels inside `pixels`. A non-integer, zero, or negative dimension fails, as
 * does a buffer shorter than the stated grid; longer buffers are accepted.
 */
function hasPixelGrid(pixels: Uint8ClampedArray, width: number, height: number): boolean {
  return Number.isInteger(width)
    && width > 0
    && Number.isInteger(height)
    && height > 0
    && pixels.length >= width * height * RGBA_STRIDE
}

/**
 * Clamp a clip percentage into 0..10. `NaN` and infinities are not percentages,
 * so they fall back to 0, which clips nothing rather than an arbitrary amount.
 */
function clampClipPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(MAX_CLIP_PERCENT, Math.max(0, value))
}

/** Index of the darkest bin left after clipping exactly `clipped` pixels below it. */
function lowPercentileBin(counts: Uint32Array, clipped: number): number {
  let running = 0
  for (let level = 0; level < BIN_COUNT; level += 1) {
    running += counts[level] ?? 0
    if (running > clipped) return level
  }
  return MAX_LEVEL
}

/** Index of the brightest bin left after clipping exactly `clipped` pixels above it. */
function highPercentileBin(counts: Uint32Array, clipped: number): number {
  let running = 0
  for (let level = MAX_LEVEL; level >= 0; level -= 1) {
    running += counts[level] ?? 0
    if (running > clipped) return level
  }
  return 0
}

/** Clamp one white-balance gain, treating a non-finite ratio as no correction. */
function clampGain(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(MAX_GAIN, Math.max(MIN_GAIN, value))
}

/**
 * Suggest Levels values that stretch the pixel tone range to the full output
 * range.
 *
 * Luma is the Rec. 709 weighting `0.2126 R + 0.7152 G + 0.0722 B`, rounded and
 * clamped to a byte; alpha is ignored. `clipPercent` is clamped to 0..10 and
 * names the share of pixels ignored at each end of the histogram, found by
 * cumulative count, so `0` takes the darkest and brightest level actually
 * present. The result keeps `gamma` 1 and the output range unclipped.
 *
 * Invalid input, and a histogram whose surviving span is empty (a uniform
 * image, or one so dominated by a single level that clipping collapses it),
 * yields the identity levels.
 *
 * @param pixels - the source RGBA buffer; it is never written.
 * @param width - pixel columns in `pixels`.
 * @param height - pixel rows in `pixels`.
 * @param clipPercent - percentage clipped at each end, in 0..10.
 * @returns the suggested Levels settings; the identity when no stretch applies.
 */
export function suggestAutoLevels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  clipPercent = 0.5,
): LevelsSettings {
  if (!hasPixelGrid(pixels, width, height)) return { ...IDENTITY_LEVELS }

  const counts = new Uint32Array(BIN_COUNT)
  const end = width * height * RGBA_STRIDE
  for (let offset = 0; offset < end; offset += RGBA_STRIDE) {
    const red = pixels[offset] ?? 0
    const green = pixels[offset + 1] ?? 0
    const blue = pixels[offset + 2] ?? 0
    const luma = Math.round(LUMA_RED * red + LUMA_GREEN * green + LUMA_BLUE * blue)
    const bin = Math.min(MAX_LEVEL, Math.max(0, luma))
    counts[bin] = (counts[bin] ?? 0) + 1
  }

  const clipped = Math.floor((width * height * clampClipPercent(clipPercent)) / 100)
  const inBlack = lowPercentileBin(counts, clipped)
  const inWhite = highPercentileBin(counts, clipped)
  if (inBlack >= inWhite) return { ...IDENTITY_LEVELS }
  return { inBlack, inWhite, gamma: 1, outBlack: 0, outWhite: MAX_LEVEL }
}

/**
 * Suggest per-channel gains that neutralize a colour cast.
 *
 * Each gain is the mean green level divided by that channel's mean, so green
 * maps to 1 and a warm image (strong red, weak blue) receives a red gain below
 * 1 and a blue gain above 1. Gains are clamped to 0.5..2. Alpha is ignored, and
 * an image whose red, green, or blue mean is zero has no neutral reference, so
 * it suggests 1/1/1 like invalid input does.
 *
 * This is a suggestion only: the caller decides whether to apply it, and a
 * correction estimated from one frame may not suit another.
 *
 * @param pixels - the source RGBA buffer; it is never written.
 * @param width - pixel columns in `pixels`.
 * @param height - pixel rows in `pixels`.
 * @returns the red, green, and blue multipliers.
 */
export function suggestAutoWhiteBalance(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): { r: number; g: number; b: number } {
  if (!hasPixelGrid(pixels, width, height)) return { ...NEUTRAL_GAINS }

  let redSum = 0
  let greenSum = 0
  let blueSum = 0
  const end = width * height * RGBA_STRIDE
  for (let offset = 0; offset < end; offset += RGBA_STRIDE) {
    redSum += pixels[offset] ?? 0
    greenSum += pixels[offset + 1] ?? 0
    blueSum += pixels[offset + 2] ?? 0
  }

  const count = width * height
  const redMean = redSum / count
  const greenMean = greenSum / count
  const blueMean = blueSum / count
  if (redMean <= 0 || greenMean <= 0 || blueMean <= 0) return { ...NEUTRAL_GAINS }
  return {
    r: clampGain(greenMean / redMean),
    g: 1,
    b: clampGain(greenMean / blueMean),
  }
}
