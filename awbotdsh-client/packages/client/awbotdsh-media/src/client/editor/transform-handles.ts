/**
 * Dependency-free geometry for an on-canvas free-transform overlay. It answers
 * where the eight resize handles and the rotate handle sit for a rect, which
 * handle a pointer grabs, and what an axis-aligned resize drag produces.
 * Coordinates are document pixels with the origin at the document's top-left
 * corner. Every function returns a new value and leaves its arguments
 * untouched; nothing here touches a canvas or the DOM.
 */

/** A point in document pixels. */
export interface Point {
  x: number
  y: number
}

/** Axis-aligned rectangle in document pixels. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Corner handles, edge handles, and the rotation handle above north. */
export type TransformHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate'

/** One handle and the document point it occupies. */
export interface HandlePoint {
  handle: TransformHandle
  point: Point
}

/** Smallest width and height a resize drag may produce. */
const MIN_SIZE = 1

/** Distance from the north edge to the rotate handle, as a fraction of the rect height. */
const ROTATE_OFFSET_RATIO = 0.25

const CORNER_HANDLES: readonly TransformHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

function clampNonNegative(value: number): number {
  return value > 0 ? value : 0
}

function toRadians(angleDeg: number): number {
  return (angleDeg * Math.PI) / 180
}

/**
 * Rotate `point` around `pivot` by `angleDeg`, positive clockwise in screen
 * coordinates (the direction Canvas 2D rotates). A zero angle returns an equal
 * point.
 */
export function rotatePoint(point: Point, pivot: Point, angleDeg: number): Point {
  if (angleDeg === 0) return { x: point.x, y: point.y }
  const radians = toRadians(angleDeg)
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const dx = point.x - pivot.x
  const dy = point.y - pivot.y
  return {
    x: pivot.x + dx * cos - dy * sin,
    y: pivot.y + dx * sin + dy * cos,
  }
}

/**
 * Positive bounding box of `rect`: negative widths and heights are flipped so
 * `x`/`y` name the top-left corner and the size is non-negative.
 */
export function normalizeRect(rect: Rect): Rect {
  return {
    x: Math.min(rect.x, rect.x + rect.width),
    y: Math.min(rect.y, rect.y + rect.height),
    width: Math.abs(rect.width),
    height: Math.abs(rect.height),
  }
}

/**
 * Handle positions for `rect` in its own unrotated frame, then rotated by
 * `rotationDeg` around `pivot` (default: the rect center). A degenerate rect
 * still yields all nine points, several of which coincide.
 */
export function handlePoints(rect: Rect, rotationDeg = 0, pivot?: Point): HandlePoint[] {
  const bounds = normalizeRect(rect)
  const left = bounds.x
  const top = bounds.y
  const right = bounds.x + bounds.width
  const bottom = bounds.y + bounds.height
  const centerX = bounds.x + bounds.width / 2
  const centerY = bounds.y + bounds.height / 2
  const rotateOffset = bounds.height * ROTATE_OFFSET_RATIO
  const local: Record<TransformHandle, Point> = {
    nw: { x: left, y: top },
    n: { x: centerX, y: top },
    ne: { x: right, y: top },
    e: { x: right, y: centerY },
    se: { x: right, y: bottom },
    s: { x: centerX, y: bottom },
    sw: { x: left, y: bottom },
    w: { x: left, y: centerY },
    rotate: { x: centerX, y: top - rotateOffset },
  }
  const origin = pivot ?? { x: centerX, y: centerY }
  const handles: TransformHandle[] = [...CORNER_HANDLES, 'rotate']
  return handles.map(handle => ({ handle, point: rotatePoint(local[handle], origin, rotationDeg) }))
}

/**
 * The handle whose point is nearest `point`, or `null` when every handle is
 * farther than `tolerance`.
 */
export function hitTestHandle(
  point: Point,
  rect: Rect,
  rotationDeg: number | undefined,
  tolerance: number,
): TransformHandle | null {
  if (!(tolerance >= 0)) return null
  let nearest: TransformHandle | null = null
  let nearestDistance = Number.POSITIVE_INFINITY
  for (const { handle, point: handlePoint } of handlePoints(rect, rotationDeg)) {
    const dx = handlePoint.x - point.x
    const dy = handlePoint.y - point.y
    const distance = Math.hypot(dx, dy)
    if (distance <= tolerance && distance < nearestDistance) {
      nearest = handle
      nearestDistance = distance
    }
  }
  return nearest
}

/**
 * Resize `rect` with `handle` following `pointer`, for an unrotated drag.
 *
 * The sides named by the handle move to the pointer and the opposite sides
 * stay put; `keepAspect` preserves the rect's aspect ratio by driving the
 * cross axis from the dragged one, and `fromCenter` moves the opposite side
 * symmetrically around the center. Width and height never fall below 1, and
 * `rotate` returns the rect unchanged.
 */
export function resizeRect(
  rect: Rect,
  handle: TransformHandle,
  pointer: Point,
  options?: { keepAspect?: boolean; fromCenter?: boolean },
): Rect {
  if (handle === 'rotate') return { ...rect }
  const source = normalizeRect(rect)
  const keepAspect = options?.keepAspect === true
  const fromCenter = options?.fromCenter === true

  const movesWest = handle === 'nw' || handle === 'w' || handle === 'sw'
  const movesEast = handle === 'ne' || handle === 'e' || handle === 'se'
  const movesNorth = handle === 'nw' || handle === 'n' || handle === 'ne'
  const movesSouth = handle === 'sw' || handle === 's' || handle === 'se'

  const right = source.x + source.width
  const bottom = source.y + source.height
  const centerX = source.x + source.width / 2
  const centerY = source.y + source.height / 2

  let width = source.width
  if (fromCenter && (movesWest || movesEast)) width = Math.abs(pointer.x - centerX) * 2
  else if (!fromCenter && movesWest) width = right - pointer.x
  else if (!fromCenter && movesEast) width = pointer.x - source.x

  let height = source.height
  if (fromCenter && (movesNorth || movesSouth)) height = Math.abs(pointer.y - centerY) * 2
  else if (!fromCenter && movesNorth) height = bottom - pointer.y
  else if (!fromCenter && movesSouth) height = pointer.y - source.y

  if (keepAspect) {
    const aspect = source.height > 0 ? source.width / source.height : 1
    if (movesWest || movesEast) height = aspect > 0 ? width / aspect : height
    else width = height * aspect
  }

  width = Math.max(MIN_SIZE, clampNonNegative(width))
  height = Math.max(MIN_SIZE, clampNonNegative(height))

  // Centering an axis whose size did not change reproduces its original edge,
  // so a center-anchored drag leaves untouched axes in place.
  const x = fromCenter ? centerX - width / 2 : movesWest ? right - width : source.x
  const y = fromCenter ? centerY - height / 2 : movesNorth ? bottom - height : source.y
  return { x, y, width, height }
}

/** Smallest rect covering every point; an empty list is an empty rect at the origin. */
export function boundsOfPoints(points: readonly Point[]): Rect {
  if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 }
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const point of points) {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}
