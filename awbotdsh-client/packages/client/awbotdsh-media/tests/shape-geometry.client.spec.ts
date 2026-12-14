import { describe, expect, it } from 'vitest'
import {
  clampCornerRadius,
  clampRect,
  ellipseGeometry,
  lineGeometry,
  normalizeDragRect,
  pointInEllipse,
  pointInRect,
  shapeBounds,
  type Rect,
} from '../src/client/editor/shape-geometry.ts'

const DIRECTIONS = ['down-right', 'down-left', 'up-right', 'up-left'] as const

describe('normalizeDragRect', () => {
  it('normalizes a drag in all four directions to the same rect', () => {
    const expected: Rect = { x: 10, y: 20, width: 30, height: 70 }
    expect(normalizeDragRect(10, 20, 40, 90)).toEqual(expected)
    expect(normalizeDragRect(40, 90, 10, 20)).toEqual(expected)
    expect(normalizeDragRect(40, 20, 10, 90)).toEqual(expected)
    expect(normalizeDragRect(10, 90, 40, 20)).toEqual(expected)
  })

  it('keeps fractional drag deltas and collapses a click to an empty rect', () => {
    expect(normalizeDragRect(2.5, 3.5, 7.25, 1.75)).toEqual({ x: 2.5, y: 1.75, width: 4.75, height: 1.75 })
    expect(normalizeDragRect(5, 5, 5, 5)).toEqual({ x: 5, y: 5, width: 0, height: 0 })
  })
})

describe('clampRect', () => {
  const DOC_WIDTH = 100
  const DOC_HEIGHT = 80

  it('leaves a rect already inside the document intact in value', () => {
    const rect: Rect = { x: 10, y: 10, width: 20, height: 20 }
    const clamped = clampRect(rect, DOC_WIDTH, DOC_HEIGHT)
    expect(clamped).toEqual(rect)
    expect(clamped).not.toBe(rect)
  })

  it('clamps a rect crossing the left and top edges', () => {
    expect(clampRect({ x: -10, y: -5, width: 30, height: 25 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: 0, y: 0, width: 20, height: 20 })
  })

  it('clamps a rect crossing the right and bottom edges', () => {
    expect(clampRect({ x: 90, y: 70, width: 30, height: 25 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: 90, y: 70, width: 10, height: 10 })
  })

  it('clamps a rect covering the whole document to the document', () => {
    expect(clampRect({ x: -20, y: -20, width: 200, height: 200 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: 0, y: 0, width: DOC_WIDTH, height: DOC_HEIGHT })
  })

  it('collapses a rect fully outside an edge to an empty rect at the nearest corner', () => {
    // Left of the document: the left edge becomes the origin, keeping y.
    expect(clampRect({ x: -50, y: 10, width: 10, height: 10 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: 0, y: 10, width: 0, height: 0 })
    // Past the right edge: the right edge becomes the corner, keeping y.
    expect(clampRect({ x: 150, y: 10, width: 10, height: 10 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: DOC_WIDTH, y: 10, width: 0, height: 0 })
    // Below the document: the bottom edge becomes the corner, keeping x.
    expect(clampRect({ x: 10, y: 200, width: 10, height: 10 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: 10, y: DOC_HEIGHT, width: 0, height: 0 })
    // Diagonally past both edges: both axes clamp independently.
    expect(clampRect({ x: 150, y: -50, width: 10, height: 10 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: DOC_WIDTH, y: 0, width: 0, height: 0 })
  })

  it('keeps an empty rect empty at its clamped position', () => {
    expect(clampRect({ x: 10, y: 10, width: 0, height: 0 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: 10, y: 10, width: 0, height: 0 })
    expect(clampRect({ x: -10, y: 200, width: 0, height: 0 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: 0, y: DOC_HEIGHT, width: 0, height: 0 })
    // A single collapsed axis still empties the rect instead of keeping a sliver.
    expect(clampRect({ x: 10, y: 10, width: 20, height: 0 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: 10, y: 10, width: 0, height: 0 })
  })

  it('normalizes negative dimensions before clamping', () => {
    expect(clampRect({ x: 40, y: 40, width: -30, height: -20 }, DOC_WIDTH, DOC_HEIGHT))
      .toEqual({ x: 10, y: 20, width: 30, height: 20 })
  })

  it('returns an empty rect at the origin for an empty document', () => {
    const rect: Rect = { x: 10, y: 10, width: 20, height: 20 }
    expect(clampRect(rect, 0, 0)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(clampRect(rect, -20, -10)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})

describe('clampCornerRadius', () => {
  const RECT: Rect = { x: 0, y: 0, width: 60, height: 40 }

  it('floors a negative or zero radius at 0', () => {
    expect(clampCornerRadius(RECT, -12)).toBe(0)
    expect(clampCornerRadius(RECT, 0)).toBe(0)
    expect(clampCornerRadius(RECT, Number.NaN)).toBe(0)
  })

  it('keeps a radius below the limit', () => {
    expect(clampCornerRadius(RECT, 7.5)).toBe(7.5)
  })

  it('caps at half the shorter side', () => {
    expect(clampCornerRadius(RECT, 20)).toBe(20)
    expect(clampCornerRadius(RECT, 20.001)).toBe(20)
    expect(clampCornerRadius(RECT, 1000)).toBe(20)
  })

  it('measures the shorter side after normalizing dimensions', () => {
    expect(clampCornerRadius({ x: 60, y: 40, width: -60, height: -40 }, 1000)).toBe(20)
    expect(clampCornerRadius({ x: 0, y: 0, width: 0, height: 40 }, 10)).toBe(0)
  })
})

describe('ellipseGeometry', () => {
  it('returns the center and radii of the inscribed ellipse', () => {
    expect(ellipseGeometry({ x: 10, y: 20, width: 60, height: 40 }))
      .toEqual({ cx: 40, cy: 40, rx: 30, ry: 20 })
  })

  it('normalizes negative dimensions before inscribing', () => {
    expect(ellipseGeometry({ x: 70, y: 60, width: -60, height: -40 }))
      .toEqual({ cx: 40, cy: 40, rx: 30, ry: 20 })
  })

  it('collapses an empty rect to a zero-radius ellipse at its corner', () => {
    expect(ellipseGeometry({ x: 5, y: 6, width: 0, height: 0 }))
      .toEqual({ cx: 5, cy: 6, rx: 0, ry: 0 })
  })
})

describe('pointInEllipse', () => {
  // Center (50, 30) with radii 50 and 30.
  const ELLIPSE: Rect = { x: 0, y: 0, width: 100, height: 60 }

  it('accepts the center and rejects a bounding-box corner', () => {
    expect(pointInEllipse(50, 30, ELLIPSE)).toBe(true)
    expect(pointInEllipse(0, 0, ELLIPSE)).toBe(false)
    expect(pointInEllipse(100, 60, ELLIPSE)).toBe(false)
  })

  it('treats the four extreme boundary points as inside', () => {
    expect(pointInEllipse(0, 30, ELLIPSE)).toBe(true)
    expect(pointInEllipse(100, 30, ELLIPSE)).toBe(true)
    expect(pointInEllipse(50, 0, ELLIPSE)).toBe(true)
    expect(pointInEllipse(50, 60, ELLIPSE)).toBe(true)
  })

  it('accepts boundary points within rounding tolerance and rejects just outside', () => {
    // A point on the ellipse at 45 degrees.
    expect(pointInEllipse(50 + 50 * Math.SQRT1_2, 30 + 30 * Math.SQRT1_2, ELLIPSE)).toBe(true)
    // A tenth of a pixel beyond the right extreme is outside.
    expect(pointInEllipse(100 + 1e-3, 30, ELLIPSE)).toBe(false)
    expect(pointInEllipse(50, 60 + 1e-3, ELLIPSE)).toBe(false)
  })

  it('falls back to rect edges for a degenerate ellipse', () => {
    const vertical: Rect = { x: 10, y: 10, width: 0, height: 20 }
    expect(pointInEllipse(10, 20, vertical)).toBe(true)
    expect(pointInEllipse(10.5, 20, vertical)).toBe(false)
    expect(pointInEllipse(10, 31, vertical)).toBe(false)

    const horizontal: Rect = { x: 10, y: 10, width: 20, height: 0 }
    expect(pointInEllipse(20, 10, horizontal)).toBe(true)
    expect(pointInEllipse(20, 10.5, horizontal)).toBe(false)
  })
})

describe('lineGeometry', () => {
  const BOX: Rect = { x: 0, y: 0, width: 100, height: 50 }

  it('returns the diagonal for all four directions', () => {
    expect(lineGeometry(BOX, 'down-right')).toEqual({ x1: 0, y1: 0, x2: 100, y2: 50 })
    expect(lineGeometry(BOX, 'down-left')).toEqual({ x1: 100, y1: 0, x2: 0, y2: 50 })
    expect(lineGeometry(BOX, 'up-right')).toEqual({ x1: 0, y1: 50, x2: 100, y2: 0 })
    expect(lineGeometry(BOX, 'up-left')).toEqual({ x1: 100, y1: 50, x2: 0, y2: 0 })
  })

  it('reads the bounding box of a negatively sized rect', () => {
    const flipped: Rect = { x: 100, y: 50, width: -100, height: -50 }
    for (const direction of DIRECTIONS) {
      expect(lineGeometry(flipped, direction)).toEqual(lineGeometry(BOX, direction))
    }
  })

  it('keeps a zero-height rect on one horizontal line', () => {
    const flat: Rect = { x: 0, y: 10, width: 100, height: 0 }
    expect(lineGeometry(flat, 'down-right')).toEqual({ x1: 0, y1: 10, x2: 100, y2: 10 })
    expect(lineGeometry(flat, 'up-left')).toEqual({ x1: 100, y1: 10, x2: 0, y2: 10 })
  })
})

describe('pointInRect', () => {
  const RECT: Rect = { x: 10, y: 10, width: 20, height: 10 }

  it('accepts the center and every edge inclusively', () => {
    expect(pointInRect(20, 15, RECT)).toBe(true)
    expect(pointInRect(10, 10, RECT)).toBe(true)
    expect(pointInRect(30, 20, RECT)).toBe(true)
    expect(pointInRect(10, 20, RECT)).toBe(true)
    expect(pointInRect(30, 10, RECT)).toBe(true)
  })

  it('rejects points just past each edge', () => {
    expect(pointInRect(10 - 1e-6, 15, RECT)).toBe(false)
    expect(pointInRect(30 + 1e-6, 15, RECT)).toBe(false)
    expect(pointInRect(20, 10 - 1e-6, RECT)).toBe(false)
    expect(pointInRect(20, 20 + 1e-6, RECT)).toBe(false)
  })

  it('normalizes negative dimensions before the test', () => {
    const flipped: Rect = { x: 30, y: 20, width: -20, height: -10 }
    expect(pointInRect(20, 15, flipped)).toBe(true)
    expect(pointInRect(35, 25, flipped)).toBe(false)
  })

  it('holds only the edge line of a degenerate rect', () => {
    const zeroWidth: Rect = { x: 10, y: 10, width: 0, height: 5 }
    expect(pointInRect(10, 12, zeroWidth)).toBe(true)
    expect(pointInRect(10.001, 12, zeroWidth)).toBe(false)
    expect(pointInRect(10, 16, zeroWidth)).toBe(false)
  })
})

describe('shapeBounds', () => {
  it('flips negative dimensions around the original corner', () => {
    expect(shapeBounds({ x: 20, y: 30, width: -10, height: -5 }))
      .toEqual({ x: 10, y: 25, width: 10, height: 5 })
    expect(shapeBounds({ x: 20, y: 30, width: 10, height: -5 }))
      .toEqual({ x: 20, y: 25, width: 10, height: 5 })
    expect(shapeBounds({ x: 20, y: 30, width: -10, height: 5 }))
      .toEqual({ x: 10, y: 30, width: 10, height: 5 })
  })

  it('returns an equal rect for positive and zero dimensions', () => {
    const positive: Rect = { x: 4, y: 6, width: 8, height: 10 }
    expect(shapeBounds(positive)).toEqual(positive)
    expect(shapeBounds(positive)).not.toBe(positive)
    expect(shapeBounds({ x: 5, y: 6, width: 0, height: 0 })).toEqual({ x: 5, y: 6, width: 0, height: 0 })
  })
})

describe('input immutability', () => {
  const RECT: Rect = Object.freeze({ x: -5, y: 12, width: 40, height: -30 })
  const SNAPSHOT = JSON.stringify(RECT)

  it('never mutates the rect argument and always returns a new object', () => {
    const bounds = shapeBounds(RECT)
    const clamped = clampRect(RECT, 100, 80)

    expect(bounds).not.toBe(RECT)
    expect(clamped).not.toBe(RECT)
    expect(clampCornerRadius(RECT, 1000)).toBe(15)
    expect(ellipseGeometry(RECT)).not.toBe(RECT)
    expect(pointInRect(10, 10, RECT)).toBe(true)
    expect(pointInEllipse(10, 10, RECT)).toBe(true)
    expect(lineGeometry(RECT, 'down-left')).toEqual({ x1: 35, y1: -18, x2: -5, y2: 12 })

    expect(JSON.stringify(RECT)).toBe(SNAPSHOT)
  })
})
