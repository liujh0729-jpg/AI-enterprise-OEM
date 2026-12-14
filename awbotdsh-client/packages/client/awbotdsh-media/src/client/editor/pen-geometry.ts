/**
 * Dependency-free geometry for the pen tool, vector paths, and vector masks in
 * the image editor. Coordinates are document pixels with the origin at the
 * document's top-left corner. Every function returns a new value and leaves its
 * arguments untouched; nothing here touches a canvas, the DOM, or a dependency.
 */

/** A position in document pixels. */
export interface Point {
  x: number
  y: number
}

/**
 * One anchor of a cubic Bezier path. `inX`/`inY` and `outX`/`outY` are absolute
 * control points, not offsets: `out` shapes the segment leaving this anchor
 * towards the next one, and `in` the segment arriving from the previous one.
 */
export interface BezierNode {
  x: number
  y: number
  inX: number
  inY: number
  outX: number
  outY: number
}

/** Axis-aligned bounding box in document pixels. */
export interface PathBounds {
  x: number
  y: number
  width: number
  height: number
}

/** Default flattening tolerance, in document pixels. */
const DEFAULT_FLATTEN_TOLERANCE = 0.25
/** Upper bound on the straight segments emitted for one cubic. */
const MAX_SEGMENT_STEPS = 64
/** Samples taken along a cubic when searching for the nearest point on it. */
const NEAREST_SAMPLES = 64
/** Ternary-search iterations narrowing the nearest-parameter bracket. */
const NEAREST_REFINEMENTS = 40

function anchorOf(node: BezierNode): Point {
  return { x: node.x, y: node.y }
}

function inOf(node: BezierNode): Point {
  return { x: node.inX, y: node.inY }
}

function outOf(node: BezierNode): Point {
  return { x: node.outX, y: node.outY }
}

function cloneNode(node: BezierNode): BezierNode {
  return {
    x: node.x,
    y: node.y,
    inX: node.inX,
    inY: node.inY,
    outX: node.outX,
    outY: node.outY,
  }
}

function squaredDistance(from: Point, to: Point): number {
  const dx = to.x - from.x
  const dy = to.y - from.y
  return dx * dx + dy * dy
}

function distanceBetween(from: Point, to: Point): number {
  return Math.sqrt(squaredDistance(from, to))
}

/** Squared distance from `point` to the segment `from`-`to`. */
function squaredSegmentDistance(point: Point, from: Point, to: Point): number {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return squaredDistance(point, from)
  const ratio = ((point.x - from.x) * dx + (point.y - from.y) * dy) / lengthSquared
  const t = ratio < 0 ? 0 : ratio > 1 ? 1 : ratio
  const x = from.x + dx * t
  const y = from.y + dy * t
  const ex = point.x - x
  const ey = point.y - y
  return ex * ex + ey * ey
}

/**
 * Number of cubic segments the outline holds: one fewer than the anchors when
 * open, and one per anchor when closed, the last one returning to the first.
 */
function segmentCount(nodes: readonly BezierNode[], closed: boolean): number {
  const count = closed && nodes.length > 1 ? nodes.length : nodes.length - 1
  return count > 0 ? count : 0
}

/** Index of the node following `index` on the outline, wrapping when closed. */
function nextIndex(index: number, count: number): number {
  return index + 1 === count ? 0 : index + 1
}

/**
 * Evaluate the cubic Bezier through `p0`-`p3` (endpoints plus their two
 * control points) at `t`. `t` outside 0..1 extrapolates along the same curve.
 */
export function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t
  const b0 = u * u * u
  const b1 = 3 * u * u * t
  const b2 = 3 * u * t * t
  const b3 = t * t * t
  return {
    x: b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
    y: b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
  }
}

/** Map a caller tolerance onto a positive flattening step, falling back to the default. */
function flattenTolerance(tolerance: number): number {
  return Number.isFinite(tolerance) && tolerance > 0 ? tolerance : DEFAULT_FLATTEN_TOLERANCE
}

/** Map a caller tolerance onto a non-negative distance; anything unusable means 0. */
function nonNegativeTolerance(tolerance: number): number {
  return Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0
}

/**
 * Steps for one cubic: roughly the square root of the control-polygon length
 * over the tolerance, at least 1 and at most `MAX_SEGMENT_STEPS`, so a tiny
 * tolerance cannot grow the outline without bound.
 */
function segmentSteps(from: BezierNode, to: BezierNode, tolerance: number): number {
  const polygon =
    distanceBetween(anchorOf(from), outOf(from)) +
    distanceBetween(outOf(from), inOf(to)) +
    distanceBetween(inOf(to), anchorOf(to))
  if (!(polygon > 0)) return 1
  const steps = Math.ceil(Math.sqrt(polygon / tolerance))
  if (!Number.isFinite(steps) || steps > MAX_SEGMENT_STEPS) return MAX_SEGMENT_STEPS
  return steps < 1 ? 1 : steps
}

/** Append the straight-run samples of one cubic, excluding its start. */
function appendSegment(outline: Point[], from: BezierNode, to: BezierNode, tolerance: number): void {
  const steps = segmentSteps(from, to, tolerance)
  const p0 = anchorOf(from)
  const p1 = outOf(from)
  const p2 = inOf(to)
  const p3 = anchorOf(to)
  for (let step = 1; step <= steps; step += 1) {
    outline.push(cubicPoint(p0, p1, p2, p3, step / steps))
  }
}

/**
 * Flatten `nodes` into a polyline. Each cubic is cut into equal steps whose
 * count follows the control-polygon length and `tolerance` (document pixels),
 * capped per segment so a very small tolerance still yields a bounded outline.
 *
 * The result starts on the first anchor and ends on the last one. A `closed`
 * path appends the segment from the last anchor back to the first, so its
 * outline ends on the first point again. Fewer than two anchors degenerate to
 * that single anchor; no anchors give an empty outline.
 *
 * @param nodes - the path anchors; the argument is not mutated.
 * @param closed - whether the outline continues past the last anchor.
 * @param tolerance - maximum flattening error in document pixels; a missing,
 * zero, or non-finite value uses the default.
 */
export function flattenPath(
  nodes: readonly BezierNode[],
  closed: boolean,
  tolerance = DEFAULT_FLATTEN_TOLERANCE,
): Point[] {
  const first = nodes[0]
  if (!first) return []
  const step = flattenTolerance(tolerance)
  const outline: Point[] = [anchorOf(first)]
  const count = segmentCount(nodes, closed)
  for (let index = 0; index < count; index += 1) {
    const from = nodes[index]
    const to = nodes[nextIndex(index, nodes.length)]
    if (!from || !to) continue
    appendSegment(outline, from, to, step)
  }
  return outline
}

/**
 * Real roots of `a t^2 + b t + c = 0`, treating a leading coefficient that is
 * negligible against the others as a linear equation. Degenerate inputs return
 * no roots.
 */
function quadraticRoots(a: number, b: number, c: number): number[] {
  const scale = Math.abs(a) + Math.abs(b) + Math.abs(c)
  if (!Number.isFinite(scale) || scale === 0) return []
  const epsilon = scale * 1e-12
  if (Math.abs(a) <= epsilon) return Math.abs(b) <= epsilon ? [] : [-c / b]
  const discriminant = b * b - 4 * a * c
  if (discriminant < 0) return []
  const root = Math.sqrt(discriminant)
  return [(-b + root) / (2 * a), (-b - root) / (2 * a)]
}

/** Parameters in 0..1 where one coordinate of the cubic turns around. */
function coordinateExtrema(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = p3 - 3 * p2 + 3 * p1 - p0
  const b = 2 * (p2 - 2 * p1 + p0)
  const c = p1 - p0
  return quadraticRoots(a, b, c).filter(t => t > 0 && t < 1)
}

/** Parameters in 0..1 where either coordinate of the cubic turns around. */
function cubicExtrema(p0: Point, p1: Point, p2: Point, p3: Point): number[] {
  return [...coordinateExtrema(p0.x, p1.x, p2.x, p3.x), ...coordinateExtrema(p0.y, p1.y, p2.y, p3.y)]
}

/**
 * Tight bounding box of `nodes`. Anchors and the turning points of every cubic
 * are measured, so a handle that bulges past its anchors still counts. A
 * `closed` path includes the segment returning to the first anchor. No anchors
 * give an empty box at the origin; one anchor gives an empty box on it.
 */
export function pathBounds(nodes: readonly BezierNode[], closed: boolean): PathBounds {
  const first = nodes[0]
  if (!first) return { x: 0, y: 0, width: 0, height: 0 }
  let minX = first.x
  let maxX = first.x
  let minY = first.y
  let maxY = first.y
  const include = (point: Point): void => {
    if (point.x < minX) minX = point.x
    if (point.x > maxX) maxX = point.x
    if (point.y < minY) minY = point.y
    if (point.y > maxY) maxY = point.y
  }
  const count = segmentCount(nodes, closed)
  for (let index = 0; index < count; index += 1) {
    const from = nodes[index]
    const to = nodes[nextIndex(index, nodes.length)]
    if (!from || !to) continue
    const p0 = anchorOf(from)
    const p1 = outOf(from)
    const p2 = inOf(to)
    const p3 = anchorOf(to)
    include(p0)
    include(p3)
    for (const t of cubicExtrema(p0, p1, p2, p3)) include(cubicPoint(p0, p1, p2, p3, t))
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/**
 * Parameter on the segment nearest `point`: a fixed sample sweep followed by a
 * ternary search inside the winning sample interval. Always within 0..1.
 */
function nearestParameter(p0: Point, p1: Point, p2: Point, p3: Point, point: Point): number {
  let bestT = 0
  let bestDistance = Number.POSITIVE_INFINITY
  for (let sample = 0; sample <= NEAREST_SAMPLES; sample += 1) {
    const t = sample / NEAREST_SAMPLES
    const distance = squaredDistance(point, cubicPoint(p0, p1, p2, p3, t))
    if (distance < bestDistance) {
      bestDistance = distance
      bestT = t
    }
  }
  const sampleSpan = 1 / NEAREST_SAMPLES
  let low = bestT - sampleSpan < 0 ? 0 : bestT - sampleSpan
  let high = bestT + sampleSpan > 1 ? 1 : bestT + sampleSpan
  for (let step = 0; step < NEAREST_REFINEMENTS; step += 1) {
    const third = (high - low) / 3
    const left = low + third
    const right = high - third
    const leftDistance = squaredDistance(point, cubicPoint(p0, p1, p2, p3, left))
    const rightDistance = squaredDistance(point, cubicPoint(p0, p1, p2, p3, right))
    if (leftDistance <= rightDistance) high = right
    else low = left
  }
  return (low + high) / 2
}

/**
 * Whether `point` lies within `tolerance` document pixels of the outline. The
 * path is flattened first, so the answer follows the drawn curve; a path with a
 * single anchor is tested against that anchor. A negative or non-finite
 * tolerance only matches a point exactly on the outline.
 */
export function hitTestPath(
  point: Point,
  nodes: readonly BezierNode[],
  closed: boolean,
  tolerance: number,
): boolean {
  const outline = flattenPath(nodes, closed)
  const first = outline[0]
  if (!first) return false
  const limit = nonNegativeTolerance(tolerance)
  const limitSquared = limit * limit
  if (outline.length === 1) return squaredDistance(point, first) <= limitSquared
  for (let index = 1; index < outline.length; index += 1) {
    const from = outline[index - 1]
    const to = outline[index]
    if (!from || !to) continue
    if (squaredSegmentDistance(point, from, to) <= limitSquared) return true
  }
  return false
}

/**
 * Closest position on the outline to `point`. The result names the segment and
 * its cubic parameter `t`, the point on the curve there, and the Euclidean
 * distance. Segments are indexed from the anchor they leave; a closed path's
 * last segment is the one returning to the first anchor. An open path with
 * fewer than two anchors has no segment and yields `null`. Equally near
 * segments resolve to the earlier one.
 */
export function nearestPathPoint(
  point: Point,
  nodes: readonly BezierNode[],
  closed: boolean,
): { segment: number; t: number; point: Point; distance: number } | null {
  const count = segmentCount(nodes, closed)
  if (count === 0) return null
  let best: { segment: number; t: number; point: Point; distance: number } | null = null
  for (let index = 0; index < count; index += 1) {
    const from = nodes[index]
    const to = nodes[nextIndex(index, nodes.length)]
    if (!from || !to) continue
    const p0 = anchorOf(from)
    const p1 = outOf(from)
    const p2 = inOf(to)
    const p3 = anchorOf(to)
    const t = nearestParameter(p0, p1, p2, p3, point)
    const candidate = cubicPoint(p0, p1, p2, p3, t)
    const distance = distanceBetween(point, candidate)
    if (!best || distance < best.distance) best = { segment: index, t, point: candidate, distance }
  }
  return best
}

/**
 * Insert an anchor on the segment that follows `index`, at the position on that
 * segment nearest `point`. Splitting there keeps both endpoints fixed and
 * rebuilds the two handles around the new anchor with the de Casteljau
 * construction; a click exactly on the segment's midpoint therefore inserts the
 * plain midpoint split and leaves the drawn curve unchanged. A click off the
 * curve snaps onto it, so the new anchor always lies on the path.
 *
 * An `index` without a following anchor — out of range, fractional, or the last
 * anchor of an open path — returns an unchanged copy, because a closed path's
 * closing segment belongs to `moveNode`'s caller to reopen first.
 *
 * @param nodes - the path anchors; the argument is not mutated.
 * @param index - position of the anchor before the segment to split.
 * @param point - where the caller wants the new anchor, in document pixels.
 * @returns a new array holding the inserted anchor.
 */
export function insertNodeAfter(nodes: readonly BezierNode[], index: number, point: Point): BezierNode[] {
  const copy = nodes.map(cloneNode)
  if (!Number.isInteger(index) || index < 0 || index >= nodes.length - 1) return copy
  const from = nodes[index]
  const to = nodes[index + 1]
  if (!from || !to) return copy
  const p0 = anchorOf(from)
  const p1 = outOf(from)
  const p2 = inOf(to)
  const p3 = anchorOf(to)
  const t = nearestParameter(p0, p1, p2, p3, point)
  const q0 = { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t }
  const q1 = { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t }
  const q2 = { x: p2.x + (p3.x - p2.x) * t, y: p2.y + (p3.y - p2.y) * t }
  const r0 = { x: q0.x + (q1.x - q0.x) * t, y: q0.y + (q1.y - q0.y) * t }
  const r1 = { x: q1.x + (q2.x - q1.x) * t, y: q1.y + (q2.y - q1.y) * t }
  const middle = { x: r0.x + (r1.x - r0.x) * t, y: r0.y + (r1.y - r0.y) * t }
  copy[index] = { ...from, outX: q0.x, outY: q0.y }
  copy[index + 1] = { ...to, inX: q2.x, inY: q2.y }
  copy.splice(index + 1, 0, {
    x: middle.x,
    y: middle.y,
    inX: r0.x,
    inY: r0.y,
    outX: r1.x,
    outY: r1.y,
  })
  return copy
}

/**
 * Move the anchor at `index` to `point`, carrying its `in` and `out` handles
 * with it so the curve keeps its shape around the anchor. An invalid `index`
 * returns an unchanged copy; the argument array is never mutated.
 */
export function moveNode(nodes: readonly BezierNode[], index: number, point: Point): BezierNode[] {
  const copy = nodes.map(cloneNode)
  const node = copy[index]
  if (!node) return copy
  const dx = point.x - node.x
  const dy = point.y - node.y
  copy[index] = {
    x: point.x,
    y: point.y,
    inX: node.inX + dx,
    inY: node.inY + dy,
    outX: node.outX + dx,
    outY: node.outY + dy,
  }
  return copy
}
