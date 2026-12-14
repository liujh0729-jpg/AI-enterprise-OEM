/**
 * Dependency-free geometry for linear and radial gradient drags in the image
 * editor. Coordinates are document pixels with the origin at the document's
 * top-left corner. Every function returns a new value and leaves its arguments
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

/** Endpoints of a linear gradient plus its derived length and direction. */
export interface LinearGradientGeometry {
  x0: number
  y0: number
  x1: number
  y1: number
  length: number
  angleDeg: number
}

/** Center and radii of a radial gradient; `r0` is always the inner radius. */
export interface RadialGradientGeometry {
  cx: number
  cy: number
  r0: number
  r1: number
}

const FULL_TURN_DEG = 360

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

/** Wrap degrees into [0, 360), turning -0 into 0. */
function normalizeDegrees(deg: number): number {
  const wrapped = ((deg % FULL_TURN_DEG) + FULL_TURN_DEG) % FULL_TURN_DEG
  return wrapped === 0 ? 0 : wrapped
}

/**
 * Geometry of a linear gradient dragged from `start` to `end`. `angleDeg` is
 * the direction of `end - start` normalized to [0, 360), measured clockwise in
 * a y-down coordinate system; a zero-length drag reports angle 0.
 */
export function linearGradientGeometry(start: Point, end: Point): LinearGradientGeometry {
  const dx = end.x - start.x
  const dy = end.y - start.y
  return {
    x0: start.x,
    y0: start.y,
    x1: end.x,
    y1: end.y,
    length: Math.hypot(dx, dy),
    angleDeg: normalizeDegrees((Math.atan2(dy, dx) * 180) / Math.PI),
  }
}

/**
 * Geometry of a radial gradient dragged from `start` to `end`: the center is
 * the drag start, the inner radius is 0, and the outer radius is the drag
 * length.
 */
export function radialGradientGeometry(start: Point, end: Point): RadialGradientGeometry {
  return {
    cx: start.x,
    cy: start.y,
    r0: 0,
    r1: Math.hypot(end.x - start.x, end.y - start.y),
  }
}

/**
 * Clamp `point` into `rect` inclusively. Negative `width`/`height` are
 * normalized first, so the rect's covered area is preserved.
 */
export function clampPointToRect(point: Point, rect: Rect): Point {
  const left = Math.min(rect.x, rect.x + rect.width)
  const right = Math.max(rect.x, rect.x + rect.width)
  const top = Math.min(rect.y, rect.y + rect.height)
  const bottom = Math.max(rect.y, rect.y + rect.height)
  return {
    x: clamp(point.x, left, right),
    y: clamp(point.y, top, bottom),
  }
}

/**
 * Point `distance` along the segment from `start` to `end`. Distances beyond
 * the segment extrapolate past `end`; a zero-length segment returns `start`.
 */
export function pointAtDistance(start: Point, end: Point, distance: number): Point {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const length = Math.hypot(dx, dy)
  if (length === 0) return { x: start.x, y: start.y }
  const t = distance / length
  return { x: start.x + dx * t, y: start.y + dy * t }
}

/**
 * Axis-aligned bounds covering `start` and `end`, grown by `padding` on every
 * side. Negative padding is treated as 0 so the points stay covered.
 */
export function gradientBounds(start: Point, end: Point, padding = 0): Rect {
  const pad = Math.max(0, padding)
  const minX = Math.min(start.x, end.x)
  const minY = Math.min(start.y, end.y)
  return {
    x: minX - pad,
    y: minY - pad,
    width: Math.max(start.x, end.x) - minX + pad * 2,
    height: Math.max(start.y, end.y) - minY + pad * 2,
  }
}
