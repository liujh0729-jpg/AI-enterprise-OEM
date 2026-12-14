/**
 * Dependency-free raster masks for editor selections: no canvas, DOM, or
 * dependency access. Masks are row-major alpha planes holding 0 or 255 per
 * pixel; sampling is by pixel center, and polygon fills use the even-odd rule.
 */

import type { Selection } from './types.ts'

export interface MaskImage {
  width: number
  height: number
  /** 0 or 255 per pixel, row-major. */
  alpha: Uint8Array
}

export type CombineMode = 'replace' | 'add' | 'subtract' | 'intersect'

const SELECTED = 255

function sizeOf(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

function createMask(width: number, height: number): MaskImage {
  const w = sizeOf(width)
  const h = sizeOf(height)
  return { width: w, height: h, alpha: new Uint8Array(w * h) }
}

function copyMask(mask: MaskImage): MaskImage {
  return { width: mask.width, height: mask.height, alpha: mask.alpha.slice() }
}

function pixelCenterInsideRect(px: number, py: number, x0: number, y0: number, x1: number, y1: number): boolean {
  return px >= x0 && px < x1 && py >= y0 && py < y1
}

function fillRect(mask: MaskImage, x: number, y: number, width: number, height: number): void {
  const x0 = Math.min(x, x + width)
  const x1 = Math.max(x, x + width)
  const y0 = Math.min(y, y + height)
  const y1 = Math.max(y, y + height)
  if (!(x1 > x0 && y1 > y0)) return
  const startRow = Math.max(0, Math.floor(y0))
  const endRow = Math.min(mask.height - 1, Math.ceil(y1) - 1)
  const startColumn = Math.max(0, Math.floor(x0))
  const endColumn = Math.min(mask.width - 1, Math.ceil(x1) - 1)
  for (let row = startRow; row <= endRow; row += 1) {
    const centerY = row + 0.5
    for (let column = startColumn; column <= endColumn; column += 1) {
      if (pixelCenterInsideRect(column + 0.5, centerY, x0, y0, x1, y1)) {
        mask.alpha[row * mask.width + column] = SELECTED
      }
    }
  }
}

function fillEllipse(mask: MaskImage, x: number, y: number, width: number, height: number): void {
  const radiusX = Math.abs(width) / 2
  const radiusY = Math.abs(height) / 2
  if (!(radiusX > 0 && radiusY > 0)) return
  const centerX = Math.min(x, x + width) + radiusX
  const centerY = Math.min(y, y + height) + radiusY
  const startColumn = Math.max(0, Math.floor(centerX - radiusX))
  const endColumn = Math.min(mask.width - 1, Math.ceil(centerX + radiusX))
  const startRow = Math.max(0, Math.floor(centerY - radiusY))
  const endRow = Math.min(mask.height - 1, Math.ceil(centerY + radiusY))
  for (let row = startRow; row <= endRow; row += 1) {
    const normalizedY = (row + 0.5 - centerY) / radiusY
    const spanSquared = 1 - normalizedY * normalizedY
    if (spanSquared < 0) continue
    const halfSpan = Math.sqrt(spanSquared) * radiusX
    const leftEdge = centerX - halfSpan
    const rightEdge = centerX + halfSpan
    for (let column = startColumn; column <= endColumn; column += 1) {
      const centerXofPixel = column + 0.5
      if (centerXofPixel >= leftEdge && centerXofPixel <= rightEdge) {
        mask.alpha[row * mask.width + column] = SELECTED
      }
    }
  }
}

/** Even-odd scanline fill; each row samples edge crossings at its pixel-center Y. */
function fillPolygon(mask: MaskImage, points: ReadonlyArray<{ x: number; y: number }>): void {
  const count = points.length
  if (count < 3) return
  for (let row = 0; row < mask.height; row += 1) {
    const centerY = row + 0.5
    const crossings: number[] = []
    for (let index = 0, previous = count - 1; index < count; previous = index, index += 1) {
      const current = points[index]
      const prior = points[previous]
      if (!current || !prior) continue
      if ((current.y > centerY) === (prior.y > centerY)) continue
      const ratio = (centerY - prior.y) / (current.y - prior.y)
      crossings.push(prior.x + ratio * (current.x - prior.x))
    }
    if (crossings.length < 2) continue
    crossings.sort((left, right) => left - right)
    for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
      const from = crossings[pair]
      const to = crossings[pair + 1]
      if (from === undefined || to === undefined) continue
      const startColumn = Math.max(0, Math.ceil(from - 0.5))
      const endColumn = Math.min(mask.width - 1, Math.ceil(to - 0.5) - 1)
      for (let column = startColumn; column <= endColumn; column += 1) {
        mask.alpha[row * mask.width + column] = SELECTED
      }
    }
  }
}

/** Rasterizes a rect, ellipse, or closed polygon; out-of-bounds parts are clipped away. */
export function rasterizeSelection(selection: Selection, width: number, height: number): MaskImage {
  const mask = createMask(width, height)
  if (mask.width === 0 || mask.height === 0) return mask
  if ('points' in selection) {
    fillPolygon(mask, selection.points)
    return mask
  }
  if (selection.shape === 'ellipse') fillEllipse(mask, selection.x, selection.y, selection.width, selection.height)
  else fillRect(mask, selection.x, selection.y, selection.width, selection.height)
  return mask
}

function assertSameSize(a: MaskImage, b: MaskImage): void {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`combineMasks: mask size mismatch (${a.width}x${a.height} vs ${b.width}x${b.height})`)
  }
}

export function combineMasks(a: MaskImage, b: MaskImage, mode: CombineMode): MaskImage {
  assertSameSize(a, b)
  if (mode === 'replace') return copyMask(b)
  const length = a.alpha.length
  const alpha = new Uint8Array(length)
  for (let index = 0; index < length; index += 1) {
    const left = a.alpha[index] ?? 0
    const right = b.alpha[index] ?? 0
    if (mode === 'add') alpha[index] = Math.max(left, right)
    else if (mode === 'subtract') alpha[index] = left > 0 && right === 0 ? SELECTED : 0
    else alpha[index] = Math.min(left, right)
  }
  return { width: a.width, height: a.height, alpha }
}

export function invertMask(mask: MaskImage): MaskImage {
  const alpha = new Uint8Array(mask.alpha.length)
  for (let index = 0; index < alpha.length; index += 1) alpha[index] = 255 - (mask.alpha[index] ?? 0)
  return { width: mask.width, height: mask.height, alpha }
}

/** One separable box-blur pass with zero padding outside the mask. */
function boxBlurPass(source: Float64Array, width: number, height: number, radius: number, horizontal: boolean): Float64Array {
  const result = new Float64Array(source.length)
  const window = radius * 2 + 1
  const lines = horizontal ? height : width
  const length = horizontal ? width : height
  const indexOf = horizontal
    ? (line: number, step: number) => line * width + step
    : (line: number, step: number) => step * width + line
  for (let line = 0; line < lines; line += 1) {
    let sum = 0
    for (let step = 0; step <= radius; step += 1) {
      if (step < length) sum += source[indexOf(line, step)] ?? 0
    }
    for (let step = 0; step < length; step += 1) {
      result[indexOf(line, step)] = sum / window
      const leaving = step - radius
      const entering = step + radius + 1
      if (leaving >= 0 && leaving < length) sum -= source[indexOf(line, leaving)] ?? 0
      if (entering >= 0 && entering < length) sum += source[indexOf(line, entering)] ?? 0
    }
  }
  return result
}

/**
 * Outward feather: one separable box blur, then keep the larger of the blurred
 * and original alpha. Coverage therefore spreads outward only — input 255
 * pixels stay 255 — which is an approximation of an ideal soft edge.
 */
export function featherMask(mask: MaskImage, radius: number): MaskImage {
  const result = copyMask(mask)
  if (!(radius > 0) || mask.width === 0 || mask.height === 0) return result
  const step = Math.max(1, Math.floor(radius))
  const source = new Float64Array(mask.alpha.length)
  for (let index = 0; index < source.length; index += 1) source[index] = mask.alpha[index] ?? 0
  const blurred = boxBlurPass(boxBlurPass(source, mask.width, mask.height, step, true), mask.width, mask.height, step, false)
  for (let index = 0; index < result.alpha.length; index += 1) {
    const original = mask.alpha[index] ?? 0
    const softened = Math.round(blurred[index] ?? 0)
    result.alpha[index] = Math.min(255, Math.max(original, softened))
  }
  return result
}

/** Bounding box of non-zero pixels; all zeros when nothing is selected. */
export function maskBounds(mask: MaskImage): { x: number; y: number; width: number; height: number } {
  let minX = Infinity
  let minY = Infinity
  let maxX = -1
  let maxY = -1
  for (let row = 0; row < mask.height; row += 1) {
    for (let column = 0; column < mask.width; column += 1) {
      if ((mask.alpha[row * mask.width + column] ?? 0) === 0) continue
      if (column < minX) minX = column
      if (column > maxX) maxX = column
      if (row < minY) minY = row
      if (row > maxY) maxY = row
    }
  }
  if (maxX < 0 || maxY < 0) return { x: 0, y: 0, width: 0, height: 0 }
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
}
