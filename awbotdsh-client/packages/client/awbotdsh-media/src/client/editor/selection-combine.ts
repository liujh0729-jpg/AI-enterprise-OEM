/**
 * Combines two editor selections (rect, ellipse, or polygon path) through the
 * raster-mask pipeline and returns the result as a closed polygon selection.
 * No canvas, DOM element, or dependency access.
 *
 * Holes and islands are reduced to the largest outer contour, the same
 * limitation the magic wand has: `traceMaskContours` keeps only the outer
 * boundary of each 4-connected component, so an interior hole disappears and a
 * disjoint island is dropped. Callers that need exact multiplicities must keep
 * the mask instead of the polygon.
 */

import type { Selection } from './types.ts'
import { largestContour, traceMaskContours } from './magic-wand.ts'
import { combineMasks, rasterizeSelection } from './selection-mask.ts'
import { simplifyPath } from './selection-path.ts'

export type SelectionOp = 'replace' | 'add' | 'subtract' | 'intersect'

const SIMPLIFY_TOLERANCE = 1
const MIN_VERTICES = 3

function isPixelSize(value: number): boolean {
  return Number.isInteger(value) && value > 0
}

/**
 * Applies `op` to `current` and `next` at the given document size.
 *
 * `replace`, or a null `current`, returns `next` by reference without touching
 * the raster pipeline. A non-positive or non-integer size returns `next` for
 * `replace` and null otherwise. A combined mask whose largest contour has fewer
 * than three vertices yields null.
 */
export function combineSelection(
  current: Selection | null,
  next: Selection,
  op: SelectionOp,
  width: number,
  height: number,
): Selection | null {
  if (op === 'replace' || current === null) return next
  if (!isPixelSize(width) || !isPixelSize(height)) return null

  const base = rasterizeSelection(current, width, height)
  const candidate = rasterizeSelection(next, width, height)
  const merged = combineMasks(base, candidate, op)
  const contour = largestContour(traceMaskContours(merged.alpha, merged.width, merged.height))
  if (!contour) return null

  const points = simplifyPath(contour, SIMPLIFY_TOLERANCE, true)
  if (points.length < MIN_VERTICES) return null
  return { shape: 'path', points, closed: true }
}
