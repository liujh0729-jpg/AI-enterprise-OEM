/**
 * Pure magic-wand selection geometry: no canvas, DOM element, or dependency
 * access. Callers composite the document into an ImageData, feed it to
 * magicWandMask, and convert traceMaskContours output into a polygon selection.
 */

export interface MaskBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface MagicWandMask {
  width: number
  height: number
  /** 0 or 255 per pixel, row-major. */
  alpha: Uint8Array
  /** Bounding box of the selected pixels; all zeros when nothing is selected. */
  bounds: MaskBounds
}

/** A pixel-grid corner. The first point of a ring is not repeated at the end. */
export interface PathPoint {
  x: number
  y: number
}

const EMPTY_ALPHA = 8
const SELECTED = 255

function emptyMask(width: number, height: number): MagicWandMask {
  const w = Math.max(0, width)
  const h = Math.max(0, height)
  return {
    width: w,
    height: h,
    alpha: new Uint8Array(w * h),
    bounds: { x: 0, y: 0, width: 0, height: 0 },
  }
}

/**
 * Select pixels whose RGB is within `tolerance` of the seed color, using
 * squared Euclidean RGB distance (alpha is not compared). Pixels with
 * alpha < 8 are treated as empty and are never selected; an empty seed, or a
 * seed outside the image, therefore yields an all-zero mask.
 */
export function magicWandMask(
  source: ImageData,
  seedX: number,
  seedY: number,
  tolerance: number,
  contiguous: boolean,
): MagicWandMask {
  const { width, height, data } = source
  if (width <= 0 || height <= 0) return emptyMask(width, height)

  const sx = Math.floor(seedX)
  const sy = Math.floor(seedY)
  if (!Number.isFinite(seedX) || !Number.isFinite(seedY) || sx < 0 || sy < 0 || sx >= width || sy >= height) {
    return emptyMask(width, height)
  }

  const seedIndex = sy * width + sx
  const seedOffset = seedIndex * 4
  if ((data[seedOffset + 3] ?? 0) < EMPTY_ALPHA) return emptyMask(width, height)

  const sr = data[seedOffset] ?? 0
  const sg = data[seedOffset + 1] ?? 0
  const sb = data[seedOffset + 2] ?? 0
  const limit = Math.max(0, Math.min(255, tolerance)) ** 2

  const alpha = new Uint8Array(width * height)
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1

  const withinTolerance = (index: number): boolean => {
    const offset = index * 4
    if ((data[offset + 3] ?? 0) < EMPTY_ALPHA) return false
    const dr = (data[offset] ?? 0) - sr
    const dg = (data[offset + 1] ?? 0) - sg
    const db = (data[offset + 2] ?? 0) - sb
    return dr * dr + dg * dg + db * db <= limit
  }

  const select = (index: number, x: number, y: number): void => {
    alpha[index] = SELECTED
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }

  if (contiguous) {
    const stack = new Int32Array(width * height)
    let top = 0
    select(seedIndex, sx, sy)
    stack[top++] = seedIndex
    while (top > 0) {
      const index = stack[--top] ?? 0
      const x = index % width
      const y = (index - x) / width
      if (x > 0 && alpha[index - 1] === 0 && withinTolerance(index - 1)) {
        select(index - 1, x - 1, y)
        stack[top++] = index - 1
      }
      if (x + 1 < width && alpha[index + 1] === 0 && withinTolerance(index + 1)) {
        select(index + 1, x + 1, y)
        stack[top++] = index + 1
      }
      if (y > 0 && alpha[index - width] === 0 && withinTolerance(index - width)) {
        select(index - width, x, y - 1)
        stack[top++] = index - width
      }
      if (y + 1 < height && alpha[index + width] === 0 && withinTolerance(index + width)) {
        select(index + width, x, y + 1)
        stack[top++] = index + width
      }
    }
  } else {
    for (let index = 0; index < alpha.length; index++) {
      if (alpha[index] !== 0 || !withinTolerance(index)) continue
      const x = index % width
      select(index, x, (index - x) / width)
    }
  }

  if (maxX < 0) return emptyMask(width, height)
  return {
    width,
    height,
    alpha,
    bounds: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
  }
}

interface BoundaryEdge {
  from: number
  to: number
  dir: number
  used: boolean
}

function directionVector(dir: number): { dx: number; dy: number } {
  switch (dir) {
    case 0:
      return { dx: 1, dy: 0 }
    case 1:
      return { dx: 0, dy: 1 }
    case 2:
      return { dx: -1, dy: 0 }
    default:
      return { dx: 0, dy: -1 }
  }
}

function simplifyRing(points: PathPoint[]): PathPoint[] {
  if (points.length <= 3) return points
  const out: PathPoint[] = []
  for (const p of points) {
    while (out.length >= 2) {
      const a = out[out.length - 2]
      const b = out[out.length - 1]
      if (!a || !b) break
      if ((b.x - a.x) * (p.y - b.y) - (b.y - a.y) * (p.x - b.x) !== 0) break
      out.pop()
    }
    out.push(p)
  }
  let changed = true
  while (changed && out.length > 3) {
    changed = false
    for (let i = 0; i < out.length; i++) {
      const prev = out[(i + out.length - 1) % out.length]
      const cur = out[i]
      const next = out[(i + 1) % out.length]
      if (!prev || !cur || !next) continue
      if ((cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x) === 0) {
        out.splice(i, 1)
        changed = true
        break
      }
    }
  }
  return out
}

function ringArea(points: PathPoint[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    if (!a || !b) continue
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}

/**
 * Trace pixel-grid outer boundaries for each 4-connected selected component.
 * Rings are clockwise in screen coordinates (positive shoelace area) and are
 * implicitly closed; collinear points are removed. Only the outer boundary is
 * emitted: counter-clockwise loops produced by holes are discarded.
 */
export function traceMaskContours(alpha: Uint8Array, width: number, height: number): PathPoint[][] {
  if (width <= 0 || height <= 0) return []
  const stride = width + 1
  const isSelected = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && (alpha[y * width + x] ?? 0) !== 0

  const edges: BoundaryEdge[] = []
  const outgoing = new Map<number, BoundaryEdge[]>()

  const addEdge = (fromX: number, fromY: number, dir: number): void => {
    const { dx, dy } = directionVector(dir)
    const from = fromY * stride + fromX
    const to = (fromY + dy) * stride + (fromX + dx)
    const edge: BoundaryEdge = { from, to, dir, used: false }
    edges.push(edge)
    const list = outgoing.get(from)
    if (list) list.push(edge)
    else outgoing.set(from, [edge])
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!isSelected(x, y)) continue
      if (!isSelected(x, y - 1)) addEdge(x, y, 0)
      if (!isSelected(x + 1, y)) addEdge(x + 1, y, 1)
      if (!isSelected(x, y + 1)) addEdge(x + 1, y + 1, 2)
      if (!isSelected(x - 1, y)) addEdge(x, y + 1, 3)
    }
  }

  const pointAt = (vertex: number): PathPoint => {
    const x = vertex % stride
    return { x, y: (vertex - x) / stride }
  }

  // At a diagonal pinch two outgoing edges share a vertex; taking the
  // clockwise-most turn keeps 4-connected components as separate rings.
  const pickNext = (vertex: number, incomingDir: number): BoundaryEdge | null => {
    const candidates = outgoing.get(vertex)
    if (!candidates) return null
    const order = [(incomingDir + 1) % 4, incomingDir, (incomingDir + 3) % 4, (incomingDir + 2) % 4]
    for (const dir of order) {
      for (const edge of candidates) {
        if (!edge.used && edge.dir === dir) return edge
      }
    }
    return null
  }

  const contours: PathPoint[][] = []
  for (const start of edges) {
    if (start.used) continue
    const points: PathPoint[] = []
    let edge: BoundaryEdge | null = start
    let remaining = edges.length + 1
    while (edge && remaining-- > 0) {
      edge.used = true
      points.push(pointAt(edge.from))
      if (edge.to === start.from) break
      edge = pickNext(edge.to, edge.dir)
    }
    if (points.length < 3) continue
    const ring = simplifyRing(points)
    if (ring.length < 3 || ringArea(ring) <= 0) continue
    contours.push(ring)
  }
  return contours
}

export function largestContour(contours: PathPoint[][]): PathPoint[] | null {
  let best: PathPoint[] | null = null
  let bestArea = -1
  for (const contour of contours) {
    const area = Math.abs(ringArea(contour))
    if (area > bestArea) {
      bestArea = area
      best = contour
    }
  }
  return best
}
