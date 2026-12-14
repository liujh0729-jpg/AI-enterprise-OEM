/**
 * Dependency-free alignment and distribution math for multi-layer editing.
 * Every function returns translation offsets for the caller's selection and
 * leaves its inputs untouched; nothing here mutates a layer, a canvas, or a
 * DOM node. Coordinates are document pixels with the origin at the document's
 * top-left corner.
 */

/** Axis-aligned rectangle in document pixels. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Which document edge or center line a selection aligns to. */
export type AlignMode = 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom'

/** Translation applied to one layer, in document pixels. */
export interface Offset {
  dx: number
  dy: number
}

/** Center of `rect` along `axis`. */
function centerOf(rect: Rect, axis: 'x' | 'y'): number {
  return axis === 'x' ? rect.x + rect.width / 2 : rect.y + rect.height / 2
}

/** Negate an origin, mapping 0 to 0 instead of the -0 a unary minus leaves. */
function negate(value: number): number {
  return value === 0 ? 0 : -value
}

/**
 * Offsets that move each rect flush to the document's matching edge or center
 * line. Sizes are preserved: the offset only translates.
 *
 * Alignment is exact, not clamped. A rect larger than the document is still
 * aligned by its selected edge (or centered on the document center line), so
 * its origin may land outside the document; clamping oversized rects is the
 * caller's decision. The axis the mode does not read always yields 0.
 *
 * @param bounds - selection rects in document pixels, in caller order.
 * @param docWidth - document width in pixels.
 * @param docHeight - document height in pixels.
 * @param mode - edge or center line to align to.
 * @returns one `{ dx, dy }` per input rect, in the same order.
 */
export function alignOffsets(
  bounds: readonly Rect[],
  docWidth: number,
  docHeight: number,
  mode: AlignMode,
): Offset[] {
  return bounds.map((rect) => {
    switch (mode) {
      case 'left':
        return { dx: negate(rect.x), dy: 0 }
      case 'center-x':
        return { dx: (docWidth - rect.width) / 2 - rect.x, dy: 0 }
      case 'right':
        return { dx: docWidth - rect.width - rect.x, dy: 0 }
      case 'top':
        return { dx: 0, dy: negate(rect.y) }
      case 'center-y':
        return { dx: 0, dy: (docHeight - rect.height) / 2 - rect.y }
      case 'bottom':
        return { dx: 0, dy: docHeight - rect.height - rect.y }
    }
  })
}

/**
 * Offsets that distribute rects along `axis` with equal spacing between
 * centers, keeping the outermost two rects where they are.
 *
 * Centers, not edges, are what get evenly spaced, so rects of different sizes
 * distribute correctly and each rect keeps its own size. Rect order in the
 * result matches the input order; the rule sorts by center internally. Ties
 * between equal centers are broken by input order, so the result is stable
 * for degenerate (zero-sized or coincident) rects. Fewer than 3 rects have no
 * middle to move, so every offset is zero.
 *
 * @param bounds - selection rects in document pixels, in caller order.
 * @param axis - `'x'` distributes horizontally, `'y'` vertically.
 * @returns one `{ dx, dy }` per input rect, in the same order.
 */
export function distributeOffsets(bounds: readonly Rect[], axis: 'x' | 'y'): Offset[] {
  const count = bounds.length
  if (count < 3) return bounds.map(() => ({ dx: 0, dy: 0 }))
  const centers = bounds.map(rect => centerOf(rect, axis))
  let first = Infinity
  let last = -Infinity
  for (const center of centers) {
    if (center < first) first = center
    if (center > last) last = center
  }
  const step = (last - first) / (count - 1)
  const targets = centers.map((center, index) => {
    let rank = 0
    for (let other = 0; other < count; other += 1) {
      const otherCenter = centers[other] ?? 0
      if (otherCenter < center || (otherCenter === center && other < index)) rank += 1
    }
    return first + step * rank
  })
  return centers.map((center, index) => {
    const delta = (targets[index] ?? 0) - center
    return axis === 'x' ? { dx: delta, dy: 0 } : { dx: 0, dy: delta }
  })
}
