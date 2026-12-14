/**
 * Dependency-free control-point utilities for the Curves UI. Points are stored
 * in 0..255 tone levels; every function returns a new array and leaves its
 * arguments untouched. LUT generation lives in `./adjustments-lut.ts`.
 */

/** One control point of a tone curve, in input (`x`) and output (`y`) byte levels. */
export interface CurvePoint {
  x: number
  y: number
}

const MIN_LEVEL = 0
const MAX_LEVEL = 255
/** Default pick radius of `nearestCurvePoint`, in tone units. */
const DEFAULT_PICK_RADIUS = 8

/** Round a level into 0..255; NaN becomes 0 and infinities saturate. */
function clampLevel(value: number): number {
  if (Number.isNaN(value)) return MIN_LEVEL
  return Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, Math.round(value)))
}

function clonePoint(point: CurvePoint): CurvePoint {
  return { x: point.x, y: point.y }
}

/**
 * Clamp and round every point, sort by `x`, and keep one point per `x`.
 *
 * Of several points sharing an `x`, the last one supplied wins. Sorting is
 * stable, so that "last" is the later argument position, not the larger `y`.
 *
 * @param points - the points to normalize; the argument is not mutated.
 * @returns a new, sorted array with unique `x` values.
 */
export function normalizeCurvePoints(points: CurvePoint[]): CurvePoint[] {
  const sorted = points
    .map(point => ({ x: clampLevel(point.x), y: clampLevel(point.y) }))
    .sort((left, right) => left.x - right.x)
  const unique: CurvePoint[] = []
  for (const point of sorted) {
    const previous = unique[unique.length - 1]
    if (previous && previous.x === point.x) unique[unique.length - 1] = point
    else unique.push(point)
  }
  return unique
}

/**
 * Normalize the points and pin both ends of the tone range.
 *
 * A missing `x` 0 gains `(0, 0)` and a missing `x` 255 gains `(255, 255)`;
 * an existing endpoint keeps its `y`. Classification uses the normalized `x`,
 * so `(0.4, 90)` counts as an endpoint at 0 and is rounded to `(0, 90)`.
 *
 * @param points - the curve control points; the argument is not mutated.
 * @returns a new sorted array that always spans `x` 0..255.
 */
export function withCurveEndpoints(points: CurvePoint[]): CurvePoint[] {
  const anchors = normalizeCurvePoints(points)
  const first = anchors[0]
  const last = anchors[anchors.length - 1]
  if (!first || first.x !== MIN_LEVEL) anchors.unshift({ x: MIN_LEVEL, y: MIN_LEVEL })
  if (!last || last.x !== MAX_LEVEL) anchors.push({ x: MAX_LEVEL, y: MAX_LEVEL })
  return anchors
}

/**
 * Add a point, replacing the `y` of any point already at that `x`.
 *
 * @param points - the curve control points; the argument is not mutated.
 * @param x - input level of the new point; clamped to 0..255.
 * @param y - output level of the new point; clamped to 0..255.
 * @returns a new normalized array holding the new point.
 */
export function addCurvePoint(points: CurvePoint[], x: number, y: number): CurvePoint[] {
  return normalizeCurvePoints([...points.map(clonePoint), { x, y }])
}

/**
 * Move one point without reordering the array.
 *
 * The result keeps the input order because a caller is usually mid-drag; sort
 * with `normalizeCurvePoints` once the gesture ends.
 *
 * @param points - the curve control points; the argument is not mutated.
 * @param index - position of the point to move in argument order.
 * @param x - new input level; clamped to 0..255.
 * @param y - new output level; clamped to 0..255.
 * @returns a new array, or an unchanged copy when `index` is invalid.
 */
export function moveCurvePoint(points: CurvePoint[], index: number, x: number, y: number): CurvePoint[] {
  const moved = points.map(clonePoint)
  if (!Number.isInteger(index) || index < 0 || index >= moved.length) return moved
  moved[index] = { x: clampLevel(x), y: clampLevel(y) }
  return moved
}

/**
 * Remove one point, refusing to leave fewer than two distinct `x` values.
 *
 * A curve needs two anchors to define a slope, so the removal is rejected
 * (returning an unchanged copy) when it would leave at most one `x`.
 *
 * @param points - the curve control points; the argument is not mutated.
 * @param index - position of the point to remove in argument order.
 * @returns a new array, or an unchanged copy when the removal is refused.
 */
export function removeCurvePoint(points: CurvePoint[], index: number): CurvePoint[] {
  const copy = points.map(clonePoint)
  if (!Number.isInteger(index) || index < 0 || index >= points.length) return copy
  const kept = copy.filter((_, position) => position !== index)
  return new Set(kept.map(point => point.x)).size < 2 ? copy : kept
}

/**
 * Find the point closest to a tone position within a pick radius.
 *
 * Distance is Euclidean in tone units and the radius is inclusive. Points an
 * equal distance away resolve to the earlier index, so a pick stays stable.
 *
 * @param points - the curve control points; the argument is not read as mutable.
 * @param x - input level of the pick.
 * @param y - output level of the pick.
 * @param radius - maximum distance, in tone units, of an eligible point.
 * @returns the index of the nearest eligible point, or -1 when none is close.
 */
export function nearestCurvePoint(points: CurvePoint[], x: number, y: number, radius = DEFAULT_PICK_RADIUS): number {
  const limit = radius * radius
  let bestIndex = -1
  let bestDistance = Number.POSITIVE_INFINITY
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]
    if (!point) continue
    const dx = point.x - x
    const dy = point.y - y
    const distance = dx * dx + dy * dy
    if (distance <= limit && distance < bestDistance) {
      bestDistance = distance
      bestIndex = index
    }
  }
  return bestIndex
}
