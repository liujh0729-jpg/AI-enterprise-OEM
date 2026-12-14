/**
 * Dependency-free geometry for editable shape layers (rectangle, ellipse,
 * line). Coordinates are document pixels with the origin at the document's
 * top-left corner. Every function returns a new value and leaves its arguments
 * untouched; nothing here touches a canvas or the DOM.
 */

/** Axis-aligned rectangle in document pixels. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Relative slack that keeps points on an ellipse's boundary inside. */
const BOUNDARY_TOLERANCE = 1e-9

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

/** Map NaN, negative, and zero to 0; keep positive values. */
function nonNegative(value: number): number {
  return value > 0 ? value : 0
}

/**
 * Normalize a drag from one corner to another: positive width/height and the
 * top-left corner of the drag as `x`/`y`, whichever direction it was dragged.
 */
export function normalizeDragRect(startX: number, startY: number, endX: number, endY: number): Rect {
  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    width: Math.abs(endX - startX),
    height: Math.abs(endY - startY),
  }
}

/**
 * Clamp `rect` into a `width` x `height` document whose origin is its top-left
 * corner.
 *
 * Negative widths and heights are normalized first, so the rect's area is
 * preserved. A rect with no positive area after clamping — zero-sized, or
 * entirely outside the document — collapses to an empty rect (`width` and
 * `height` 0) at the nearest point inside the document, its clamped top-left
 * corner. A document side at or below 0 leaves no room, so the result is an
 * empty rect at the document origin. Document dimensions must be finite.
 */
export function clampRect(rect: Rect, width: number, height: number): Rect {
  const bounds = shapeBounds(rect)
  const documentWidth = nonNegative(width)
  const documentHeight = nonNegative(height)
  const left = clamp(bounds.x, 0, documentWidth)
  const top = clamp(bounds.y, 0, documentHeight)
  const right = clamp(bounds.x + bounds.width, 0, documentWidth)
  const bottom = clamp(bounds.y + bounds.height, 0, documentHeight)
  const clampedWidth = right - left
  const clampedHeight = bottom - top
  if (clampedWidth <= 0 || clampedHeight <= 0) return { x: left, y: top, width: 0, height: 0 }
  return { x: left, y: top, width: clampedWidth, height: clampedHeight }
}

/**
 * Clamp a corner radius into the feasible range for `rect`: never below 0 and
 * never above half the shorter side. An empty rect admits a radius of 0.
 */
export function clampCornerRadius(rect: Rect, radius: number): number {
  const bounds = shapeBounds(rect)
  return clamp(nonNegative(radius), 0, Math.min(bounds.width, bounds.height) / 2)
}

/** Center and radii of the ellipse inscribed in `rect`'s bounding box. */
export function ellipseGeometry(rect: Rect): { cx: number; cy: number; rx: number; ry: number } {
  const bounds = shapeBounds(rect)
  return {
    cx: bounds.x + bounds.width / 2,
    cy: bounds.y + bounds.height / 2,
    rx: bounds.width / 2,
    ry: bounds.height / 2,
  }
}

/**
 * Diagonal endpoints of the line inscribed in `rect`'s bounding box.
 * `down-*` starts at the top edge and falls to the bottom edge; `*-right`
 * starts at the left edge, `*-left` at the right edge.
 */
export function lineGeometry(
  rect: Rect,
  direction: 'down-right' | 'down-left' | 'up-right' | 'up-left',
): { x1: number; y1: number; x2: number; y2: number } {
  const bounds = shapeBounds(rect)
  const left = bounds.x
  const right = bounds.x + bounds.width
  const top = bounds.y
  const bottom = bounds.y + bounds.height
  const fromTop = direction === 'down-right' || direction === 'down-left'
  const fromLeft = direction === 'down-right' || direction === 'up-right'
  return {
    x1: fromLeft ? left : right,
    y1: fromTop ? top : bottom,
    x2: fromLeft ? right : left,
    y2: fromTop ? bottom : top,
  }
}

/**
 * Whether the point lies inside `rect`, every edge inclusive. Negative
 * dimensions are normalized first, so a degenerate rect still holds the points
 * along its edge.
 */
export function pointInRect(x: number, y: number, rect: Rect): boolean {
  const bounds = shapeBounds(rect)
  return (
    x >= bounds.x &&
    x <= bounds.x + bounds.width &&
    y >= bounds.y &&
    y <= bounds.y + bounds.height
  )
}

/**
 * Whether the point lies inside the ellipse inscribed in `rect`. The boundary
 * counts as inside, with a small relative tolerance for rounding; a rect
 * without both radii falls back to `pointInRect`.
 */
export function pointInEllipse(x: number, y: number, rect: Rect): boolean {
  const { cx, cy, rx, ry } = ellipseGeometry(rect)
  if (rx <= 0 || ry <= 0) return pointInRect(x, y, rect)
  const nx = (x - cx) / rx
  const ny = (y - cy) / ry
  return nx * nx + ny * ny <= 1 + BOUNDARY_TOLERANCE
}

/**
 * Positive bounding box of `rect`: negative widths and heights are flipped so
 * `x`/`y` name the top-left corner and the size is non-negative.
 */
export function shapeBounds(rect: Rect): Rect {
  return {
    x: Math.min(rect.x, rect.x + rect.width),
    y: Math.min(rect.y, rect.y + rect.height),
    width: Math.abs(rect.width),
    height: Math.abs(rect.height),
  }
}
