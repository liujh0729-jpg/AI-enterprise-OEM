import { describe, expect, it } from 'vitest'
import {
  clampPointToRect,
  gradientBounds,
  linearGradientGeometry,
  pointAtDistance,
  radialGradientGeometry,
  type Point,
  type Rect,
} from '../src/client/editor/gradient-geometry.ts'

const SQRT2 = Math.SQRT2

describe('linearGradientGeometry', () => {
  it('measures a horizontal drag to the right', () => {
    expect(linearGradientGeometry({ x: 10, y: 20 }, { x: 40, y: 20 })).toEqual({
      x0: 10,
      y0: 20,
      x1: 40,
      y1: 20,
      length: 30,
      angleDeg: 0,
    })
  })

  it('measures a vertical drag downwards as 90 degrees', () => {
    const geometry = linearGradientGeometry({ x: 10, y: 20 }, { x: 10, y: 50 })
    expect(geometry.length).toBe(30)
    expect(geometry.angleDeg).toBe(90)
  })

  it('keeps endpoints verbatim on a diagonal drag', () => {
    const geometry = linearGradientGeometry({ x: 0, y: 0 }, { x: 10, y: 10 })
    expect(geometry.x0).toBe(0)
    expect(geometry.y0).toBe(0)
    expect(geometry.x1).toBe(10)
    expect(geometry.y1).toBe(10)
    expect(geometry.length).toBeCloseTo(10 * SQRT2, 12)
    expect(geometry.angleDeg).toBeCloseTo(45, 12)
  })

  it('normalizes every direction into [0, 360)', () => {
    const cases: Array<[Point, number]> = [
      [{ x: -10, y: 0 }, 180],
      [{ x: 0, y: -10 }, 270],
      [{ x: -10, y: -10 }, 225],
      [{ x: 10, y: -10 }, 315],
      [{ x: 10, y: 10 }, 45],
      [{ x: -10, y: 10 }, 135],
    ]
    for (const [end, expected] of cases) {
      const { angleDeg } = linearGradientGeometry({ x: 0, y: 0 }, end)
      expect(angleDeg).toBeGreaterThanOrEqual(0)
      expect(angleDeg).toBeLessThan(360)
      expect(angleDeg).toBeCloseTo(expected, 12)
    }
  })

  it('reports a zero-length drag as length 0 and angle 0', () => {
    expect(linearGradientGeometry({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual({
      x0: 5,
      y0: 5,
      x1: 5,
      y1: 5,
      length: 0,
      angleDeg: 0,
    })
  })
})

describe('radialGradientGeometry', () => {
  it('uses the drag start as center and the drag length as outer radius', () => {
    expect(radialGradientGeometry({ x: 7, y: 9 }, { x: 10, y: 13 })).toEqual({
      cx: 7,
      cy: 9,
      r0: 0,
      r1: 5,
    })
  })

  it('measures the radius regardless of drag direction', () => {
    expect(radialGradientGeometry({ x: 10, y: 10 }, { x: 4, y: 18 }).r1).toBe(10)
  })

  it('collapses a zero-length drag to radius 0', () => {
    expect(radialGradientGeometry({ x: 2, y: 3 }, { x: 2, y: 3 })).toEqual({
      cx: 2,
      cy: 3,
      r0: 0,
      r1: 0,
    })
  })
})

describe('clampPointToRect', () => {
  const rect: Rect = { x: 10, y: 20, width: 30, height: 40 }

  it('leaves a point inside the rect in value but returns a new object', () => {
    const point: Point = { x: 25, y: 40 }
    const clamped = clampPointToRect(point, rect)
    expect(clamped).toEqual(point)
    expect(clamped).not.toBe(point)
  })

  it('clamps inclusively onto the rect edges', () => {
    expect(clampPointToRect({ x: -5, y: -5 }, rect)).toEqual({ x: 10, y: 20 })
    expect(clampPointToRect({ x: 500, y: 500 }, rect)).toEqual({ x: 40, y: 60 })
    expect(clampPointToRect({ x: 10, y: 60 }, rect)).toEqual({ x: 10, y: 60 })
  })

  it('normalizes negative width and height before clamping', () => {
    const negative: Rect = { x: 100, y: 100, width: -40, height: -20 }
    expect(clampPointToRect({ x: 50, y: 200 }, negative)).toEqual({ x: 60, y: 100 })
    expect(clampPointToRect({ x: 0, y: 0 }, negative)).toEqual({ x: 60, y: 80 })
    expect(clampPointToRect({ x: 70, y: 90 }, negative)).toEqual({ x: 70, y: 90 })
  })
})

describe('pointAtDistance', () => {
  const start: Point = { x: 0, y: 0 }
  const end: Point = { x: 10, y: 0 }

  it('returns the start point at distance 0 and copies it', () => {
    const point = pointAtDistance(start, end, 0)
    expect(point).toEqual({ x: 0, y: 0 })
    expect(point).not.toBe(start)
  })

  it('returns the end point at the segment length', () => {
    expect(pointAtDistance(start, end, 10)).toEqual({ x: 10, y: 0 })
  })

  it('extrapolates past the end beyond the segment length', () => {
    expect(pointAtDistance(start, end, 15)).toEqual({ x: 15, y: 0 })
    expect(pointAtDistance(start, end, -5)).toEqual({ x: -5, y: 0 })
  })

  it('walks fractional distances along a diagonal segment', () => {
    const point = pointAtDistance({ x: 0, y: 0 }, { x: 10, y: 10 }, 5 * SQRT2)
    expect(point.x).toBeCloseTo(5, 12)
    expect(point.y).toBeCloseTo(5, 12)
  })

  it('returns the start of a zero-length segment whatever the distance', () => {
    const zero = { x: 2, y: 3 }
    const point = pointAtDistance(zero, { x: 2, y: 3 }, 42)
    expect(point).toEqual({ x: 2, y: 3 })
    expect(point).not.toBe(zero)
  })
})

describe('gradientBounds', () => {
  it('covers the two points in any drag direction', () => {
    const expected: Rect = { x: 10, y: 10, width: 20, height: 30 }
    expect(gradientBounds({ x: 30, y: 10 }, { x: 10, y: 40 })).toEqual(expected)
    expect(gradientBounds({ x: 10, y: 40 }, { x: 30, y: 10 })).toEqual(expected)
  })

  it('grows by the padding on every side', () => {
    expect(gradientBounds({ x: 30, y: 10 }, { x: 10, y: 40 }, 5)).toEqual({
      x: 5,
      y: 5,
      width: 30,
      height: 40,
    })
  })

  it('treats negative padding as 0', () => {
    expect(gradientBounds({ x: 30, y: 10 }, { x: 10, y: 40 }, -5)).toEqual({
      x: 10,
      y: 10,
      width: 20,
      height: 30,
    })
  })

  it('collapses a zero-length drag to an empty rect at the point', () => {
    expect(gradientBounds({ x: 4, y: 6 }, { x: 4, y: 6 })).toEqual({
      x: 4,
      y: 6,
      width: 0,
      height: 0,
    })
  })
})

describe('argument immutability', () => {
  it('never mutates or reuses its inputs', () => {
    const start: Readonly<Point> = Object.freeze({ x: 3, y: 7 })
    const end: Readonly<Point> = Object.freeze({ x: -4, y: 21 })
    const rect: Readonly<Rect> = Object.freeze({ x: 0, y: 0, width: 10, height: 10 })

    const linear = linearGradientGeometry(start, end)
    const radial = radialGradientGeometry(start, end)
    const clamped = clampPointToRect(start, rect)
    const along = pointAtDistance(start, end, 2)
    const bounds = gradientBounds(start, end, 1)

    expect(start).toEqual({ x: 3, y: 7 })
    expect(end).toEqual({ x: -4, y: 21 })
    expect(rect).toEqual({ x: 0, y: 0, width: 10, height: 10 })

    for (const result of [linear, radial, clamped, along, bounds]) {
      expect(result).not.toBe(start)
      expect(result).not.toBe(end)
      expect(result).not.toBe(rect)
    }
  })
})
