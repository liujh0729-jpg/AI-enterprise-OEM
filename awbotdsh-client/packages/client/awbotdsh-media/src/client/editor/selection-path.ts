/**
 * Dependency-free helpers for lasso and magic-wand selections, which the editor
 * stores as polygons in document pixel coordinates.
 */

export interface PathPoint {
  x: number
  y: number
}

function clonePoint(point: PathPoint): PathPoint {
  return { x: point.x, y: point.y }
}

function squaredSegmentDistance(point: PathPoint, start: PathPoint, end: PathPoint): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const ax = point.x - start.x
  const ay = point.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return ax * ax + ay * ay
  const ratio = Math.min(1, Math.max(0, (ax * dx + ay * dy) / lengthSquared))
  const px = ax - ratio * dx
  const py = ay - ratio * dy
  return px * px + py * py
}

/** Ramer–Douglas–Peucker over one inclusive index range; iterative to survive long input. */
function keepDouglasPeucker(
  points: PathPoint[],
  start: number,
  end: number,
  limit: number,
  keep: boolean[],
): void {
  const pending: Array<[number, number]> = [[start, end]]
  while (pending.length > 0) {
    const range = pending.pop()
    if (!range) continue
    const [fromIndex, toIndex] = range
    if (toIndex - fromIndex < 2) continue
    const from = points[fromIndex]
    const to = points[toIndex]
    if (!from || !to) continue
    let farthestIndex = -1
    let farthest = -1
    for (let index = fromIndex + 1; index < toIndex; index += 1) {
      const candidate = points[index]
      if (!candidate) continue
      const distance = squaredSegmentDistance(candidate, from, to)
      if (distance > farthest) {
        farthest = distance
        farthestIndex = index
      }
    }
    // The strict comparison is what keeps exactly collinear runs removable at tolerance 0.
    if (farthestIndex !== -1 && farthest > limit) {
      keep[farthestIndex] = true
      pending.push([fromIndex, farthestIndex], [farthestIndex, toIndex])
    }
  }
}

function collect(points: PathPoint[], keep: boolean[], start: number, end: number): PathPoint[] {
  const result: PathPoint[] = []
  for (let index = start; index < end; index += 1) {
    if (!keep[index]) continue
    const point = points[index]
    if (point) result.push(clonePoint(point))
  }
  return result
}

function samePosition(first: PathPoint, second: PathPoint): boolean {
  return first.x === second.x && first.y === second.y
}

/** A closed ring may be stored with its first vertex repeated at the end; drop that copy. */
function normalizeRing(points: PathPoint[]): PathPoint[] {
  const ring = points.map(clonePoint)
  while (ring.length > 1) {
    const first = ring[0]
    const last = ring[ring.length - 1]
    if (!first || !last || !samePosition(first, last)) break
    ring.pop()
  }
  return ring
}

function dedupeRing(points: PathPoint[]): PathPoint[] {
  const result: PathPoint[] = []
  for (const point of points) {
    const last = result[result.length - 1]
    if (last && samePosition(last, point)) continue
    result.push(point)
  }
  while (result.length > 1) {
    const first = result[0]
    const last = result[result.length - 1]
    if (!first || !last || !samePosition(first, last)) break
    result.pop()
  }
  return result
}

function farthestIndex(points: PathPoint[], origin: PathPoint, skip: number): number {
  let farthest = -1
  let farthestDistance = -1
  for (let index = 0; index < points.length; index += 1) {
    if (index === skip) continue
    const point = points[index]
    if (!point) continue
    const dx = point.x - origin.x
    const dy = point.y - origin.y
    const distance = dx * dx + dy * dy
    if (distance > farthestDistance) {
      farthestDistance = distance
      farthest = index
    }
  }
  return farthest
}

/** Completes a collapsed ring with three spread vertices so a polygon never degrades below a triangle. */
function completeTriangle(ring: PathPoint[], partial: PathPoint[]): PathPoint[] {
  const result = partial.map(clonePoint)
  const first = ring[0]
  if (!first) return result
  if (result.length === 0) result.push(clonePoint(first))
  const secondIndex = farthestIndex(ring, first, 0)
  const second = secondIndex === -1 ? undefined : ring[secondIndex]
  if (!second) return result
  if (result.length === 1) result.push(clonePoint(second))
  let thirdIndex = -1
  let thirdDistance = -1
  for (let index = 0; index < ring.length; index += 1) {
    const point = ring[index]
    if (!point || index === secondIndex) continue
    if (result.some(existing => samePosition(existing, point))) continue
    const distance = squaredSegmentDistance(point, first, second)
    if (distance > thirdDistance) {
      thirdDistance = distance
      thirdIndex = index
    }
  }
  const third = thirdIndex === -1 ? undefined : ring[thirdIndex]
  if (third) result.push(clonePoint(third))
  return result
}

/**
 * Simplifies a closed ring. The seam is handled by anchoring the two halves at
 * an antipodal vertex pair, so neither half inherits an artificial endpoint on
 * a straight edge. The ring stays implicitly closed: no vertex is repeated.
 */
function simplifyRing(input: PathPoint[], limit: number): PathPoint[] {
  const ring = normalizeRing(input)
  if (ring.length < 3) return ring
  const first = ring[0]
  if (!first) return []
  const anchorA = farthestIndex(ring, first, 0)
  const anchorPoint = anchorA === -1 ? undefined : ring[anchorA]
  if (!anchorPoint) return ring
  const anchorB = farthestIndex(ring, anchorPoint, anchorA)
  if (anchorB === -1) return ring
  const count = ring.length
  const start = Math.min(anchorA, anchorB)
  const end = Math.max(anchorA, anchorB)
  const unrolled: PathPoint[] = []
  for (let index = 0; index < count * 2; index += 1) {
    const point = ring[index % count]
    if (point) unrolled.push(point)
  }
  const keep = new Array<boolean>(count * 2).fill(false)
  keep[start] = true
  keep[end] = true
  keep[start + count] = true
  keepDouglasPeucker(unrolled, start, end, limit, keep)
  keepDouglasPeucker(unrolled, end, start + count, limit, keep)
  const result = dedupeRing(collect(unrolled, keep, start, start + count))
  return result.length >= 3 ? result : completeTriangle(ring, result)
}

/**
 * Ramer–Douglas–Peucker simplification. Open paths keep their first and last
 * point; closed paths keep a valid implicitly-closed ring of at least 3 points.
 */
export function simplifyPath(points: PathPoint[], tolerance: number, closed = false): PathPoint[] {
  const limit = Math.max(0, tolerance) * Math.max(0, tolerance)
  if (closed) return simplifyRing(points, limit)
  const count = points.length
  if (count < 3) return points.map(clonePoint)
  const keep = new Array<boolean>(count).fill(false)
  keep[0] = true
  keep[count - 1] = true
  keepDouglasPeucker(points, 0, count - 1, limit, keep)
  return collect(points, keep, 0, count)
}

/**
 * Chaikin corner cutting over a closed ring. Each pass doubles the vertex count,
 * so passes are capped at 2 to stay within roughly 4x the input size.
 */
export function smoothClosedPath(points: PathPoint[], iterations = 1): PathPoint[] {
  let ring = normalizeRing(points)
  if (ring.length < 3) return ring
  const passes = Math.min(Math.max(Math.floor(iterations), 0), 2)
  for (let pass = 0; pass < passes; pass += 1) {
    const next: PathPoint[] = []
    for (let index = 0; index < ring.length; index += 1) {
      const from = ring[index]
      const to = ring[(index + 1) % ring.length]
      if (!from || !to) continue
      next.push({ x: from.x * 0.75 + to.x * 0.25, y: from.y * 0.75 + to.y * 0.25 })
      next.push({ x: from.x * 0.25 + to.x * 0.75, y: from.y * 0.25 + to.y * 0.75 })
    }
    ring = next
  }
  return ring
}

export function polygonBounds(points: PathPoint[]): { x: number; y: number; width: number; height: number } {
  const first = points[0]
  if (!first) return { x: 0, y: 0, width: 0, height: 0 }
  let minX = first.x
  let minY = first.y
  let maxX = first.x
  let maxY = first.y
  for (const point of points) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/** Shoelace area, always non-negative and independent of winding direction. */
export function polygonArea(points: PathPoint[]): number {
  const count = points.length
  if (count < 3) return 0
  let twiceArea = 0
  for (let index = 0; index < count; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % count]
    if (!current || !next) continue
    twiceArea += current.x * next.y - next.x * current.y
  }
  return Math.abs(twiceArea) / 2
}

/**
 * Ray casting against the implicitly closed ring. A point lying exactly on an
 * edge or vertex is unclassified: it may report either result.
 */
export function pointInPolygon(point: PathPoint, points: PathPoint[]): boolean {
  const count = points.length
  if (count < 3) return false
  let inside = false
  for (let index = 0, previous = count - 1; index < count; previous = index, index += 1) {
    const current = points[index]
    const prior = points[previous]
    if (!current || !prior) continue
    if ((current.y > point.y) !== (prior.y > point.y)) {
      const crossX = current.x + ((point.y - current.y) / (prior.y - current.y)) * (prior.x - current.x)
      if (point.x < crossX) inside = !inside
    }
  }
  return inside
}
