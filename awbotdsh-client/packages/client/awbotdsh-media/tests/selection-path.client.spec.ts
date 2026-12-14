import { describe, expect, it } from 'vitest'
import {
  pointInPolygon,
  polygonArea,
  polygonBounds,
  simplifyPath,
  smoothClosedPath,
  type PathPoint,
} from '../src/client/editor/selection-path.ts'

const SQUARE: PathPoint[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]

function hasDuplicateVertices(points: PathPoint[]): boolean {
  return points.some((point, index) => {
    const next = points[(index + 1) % points.length]
    return !!next && point.x === next.x && point.y === next.y
  })
}

function maxTurnAngle(points: PathPoint[]): number {
  const count = points.length
  let max = 0
  for (let index = 0; index < count; index += 1) {
    const previous = points[(index - 1 + count) % count]
    const current = points[index]
    const next = points[(index + 1) % count]
    if (!previous || !current || !next) continue
    const ax = current.x - previous.x
    const ay = current.y - previous.y
    const bx = next.x - current.x
    const by = next.y - current.y
    const cosine = (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by))
    const angle = (Math.acos(Math.min(1, Math.max(-1, cosine))) * 180) / Math.PI
    max = Math.max(max, angle)
  }
  return max
}

describe('simplifyPath', () => {
  it('drops redundant collinear points from an open square edge', () => {
    const points: PathPoint[] = [
      { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 },
      { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
    ]
    expect(simplifyPath(points, 0.5)).toEqual([
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
    ])
    expect(points).toHaveLength(7)
  })

  it('keeps corners at tolerance 0 while still removing exact collinear runs', () => {
    expect(simplifyPath([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], 0)).toEqual([
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 },
    ])
    const staircase: PathPoint[] = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 5 }]
    expect(simplifyPath(staircase, 0)).toEqual(staircase)
  })

  it('keeps a valid closed ring of at least three points', () => {
    const ring: PathPoint[] = [
      { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 },
      { x: 10, y: 10 }, { x: 5, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 5 },
    ]
    const simplified = simplifyPath(ring, 1, true)
    expect(simplified).toHaveLength(4)
    expect(simplified).toEqual(SQUARE)
    expect(polygonArea(simplified)).toBe(100)
    expect(hasDuplicateVertices(simplified)).toBe(false)
  })

  it('collapses a near-degenerate ring to a triangle instead of a line', () => {
    const flat: PathPoint[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0.01 }, { x: 30, y: 0 }]
    const simplified = simplifyPath(flat, 10, true)
    expect(simplified.length).toBeGreaterThanOrEqual(3)
    expect(hasDuplicateVertices(simplified)).toBe(false)
  })

  it('treats a repeated closing vertex as the seam, not a duplicate point', () => {
    const ring: PathPoint[] = [...SQUARE, { x: 0, y: 0 }]
    const simplified = simplifyPath(ring, 1, true)
    expect(simplified).toEqual(SQUARE)
    expect(hasDuplicateVertices(simplified)).toBe(false)
  })

  it('returns degenerate input unchanged', () => {
    expect(simplifyPath([], 1)).toEqual([])
    expect(simplifyPath([{ x: 2, y: 3 }], 1)).toEqual([{ x: 2, y: 3 }])
    expect(simplifyPath([{ x: 0, y: 0 }, { x: 4, y: 0 }], 1)).toEqual([{ x: 0, y: 0 }, { x: 4, y: 0 }])
  })
})

describe('smoothClosedPath', () => {
  it('doubles the vertex count and eases each 90-degree corner', () => {
    const smoothed = smoothClosedPath(SQUARE)
    expect(smoothed).toHaveLength(8)
    expect(maxTurnAngle(SQUARE)).toBeCloseTo(90, 6)
    expect(maxTurnAngle(smoothed)).toBeCloseTo(45, 6)
    expect(maxTurnAngle(smoothed)).toBeLessThan(maxTurnAngle(SQUARE))
    expect(polygonArea(smoothed)).toBeCloseTo(87.5, 6)
  })

  it('caps passes at 4x vertices and returns input for zero iterations', () => {
    expect(smoothClosedPath(SQUARE, 3)).toHaveLength(16)
    expect(smoothClosedPath(SQUARE, 0)).toEqual(SQUARE)
    expect(smoothClosedPath([])).toEqual([])
    expect(smoothClosedPath([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toEqual([{ x: 0, y: 0 }, { x: 1, y: 1 }])
  })
})

describe('polygonBounds', () => {
  it('returns the axis-aligned bounds of a polygon', () => {
    expect(polygonBounds([{ x: 10, y: 20 }, { x: 40, y: 10 }, { x: 30, y: 50 }])).toEqual({
      x: 10,
      y: 10,
      width: 30,
      height: 40,
    })
  })

  it('returns zero bounds for empty input', () => {
    expect(polygonBounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})

describe('polygonArea', () => {
  it('returns the absolute area of a 10x10 square in either winding', () => {
    expect(polygonArea(SQUARE)).toBe(100)
    expect(polygonArea([...SQUARE].reverse())).toBe(100)
  })

  it('returns zero below three vertices', () => {
    expect(polygonArea([])).toBe(0)
    expect(polygonArea([{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe(0)
  })
})

describe('pointInPolygon', () => {
  it('classifies interior and exterior points of a square', () => {
    expect(pointInPolygon({ x: 5, y: 5 }, SQUARE)).toBe(true)
    expect(pointInPolygon({ x: 15, y: 5 }, SQUARE)).toBe(false)
    expect(pointInPolygon({ x: -1, y: 5 }, SQUARE)).toBe(false)
    expect(pointInPolygon({ x: 5, y: -1 }, SQUARE)).toBe(false)
    expect(pointInPolygon({ x: 5, y: 15 }, SQUARE)).toBe(false)
  })

  it('respects the notch of a concave polygon', () => {
    const concave: PathPoint[] = [
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 4 },
      { x: 4, y: 4 }, { x: 4, y: 10 }, { x: 0, y: 10 },
    ]
    expect(pointInPolygon({ x: 8, y: 2 }, concave)).toBe(true)
    expect(pointInPolygon({ x: 2, y: 8 }, concave)).toBe(true)
    expect(pointInPolygon({ x: 8, y: 8 }, concave)).toBe(false)
    expect(pointInPolygon({ x: 5, y: 5 }, [])).toBe(false)
  })
})
