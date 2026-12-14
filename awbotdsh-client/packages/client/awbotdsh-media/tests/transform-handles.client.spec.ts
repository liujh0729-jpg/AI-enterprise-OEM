import { describe, expect, it } from 'vitest'
import {
  boundsOfPoints,
  handlePoints,
  hitTestHandle,
  normalizeRect,
  resizeRect,
  rotatePoint,
  type Point,
  type Rect,
  type TransformHandle,
} from '../src/client/editor/transform-handles.ts'

/** x 10..110, y 20..70: center (60, 45), aspect 2. */
const RECT: Rect = { x: 10, y: 20, width: 100, height: 50 }

const ALL_HANDLES: readonly TransformHandle[] = [
  'nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'rotate',
]

describe('handlePoints', () => {
  it('places the eight resize handles and the rotate handle above north', () => {
    expect(handlePoints(RECT)).toEqual([
      { handle: 'nw', point: { x: 10, y: 20 } },
      { handle: 'n', point: { x: 60, y: 20 } },
      { handle: 'ne', point: { x: 110, y: 20 } },
      { handle: 'e', point: { x: 110, y: 45 } },
      { handle: 'se', point: { x: 110, y: 70 } },
      { handle: 's', point: { x: 60, y: 70 } },
      { handle: 'sw', point: { x: 10, y: 70 } },
      { handle: 'w', point: { x: 10, y: 45 } },
      { handle: 'rotate', point: { x: 60, y: 7.5 } },
    ])
  })

  it('treats an omitted rotation as zero', () => {
    expect(handlePoints(RECT, 0)).toEqual(handlePoints(RECT))
    expect(handlePoints(RECT, undefined)).toEqual(handlePoints(RECT))
  })

  it('rotates the whole handle set around the rect center by default', () => {
    const rotated = handlePoints(RECT, 90)
    expect(rotated.map(entry => entry.handle)).toEqual(ALL_HANDLES)
    // The top-left corner swings clockwise past the center.
    expect(rotated[0]!.point.x).toBeCloseTo(85, 12)
    expect(rotated[0]!.point.y).toBeCloseTo(-5, 12)
    expect(rotated[4]!.point.x).toBeCloseTo(35, 12)
    expect(rotated[4]!.point.y).toBeCloseTo(95, 12)
    const rotate = rotated[8]!.point
    expect(rotate.x).toBeCloseTo(97.5, 12)
    expect(rotate.y).toBeCloseTo(45, 12)
  })

  it('keeps a 180 degree turn on the opposite side of the pivot', () => {
    const rotated = handlePoints(RECT, 180)
    expect(rotated[0]!.point.x).toBeCloseTo(110, 12)
    expect(rotated[0]!.point.y).toBeCloseTo(70, 12)
    expect(rotated[8]!.point.x).toBeCloseTo(60, 12)
    expect(rotated[8]!.point.y).toBeCloseTo(82.5, 12)
  })

  it('honours an explicit pivot instead of the center', () => {
    const square: Rect = { x: 0, y: 0, width: 10, height: 10 }
    const rotated = handlePoints(square, 90, { x: 0, y: 0 })
    expect(rotated[0]!.point.x).toBeCloseTo(0, 12)
    expect(rotated[0]!.point.y).toBeCloseTo(0, 12)
    expect(rotated[2]!.point.x).toBeCloseTo(0, 12)
    expect(rotated[2]!.point.y).toBeCloseTo(10, 12)
    expect(rotated[8]!.point.x).toBeCloseTo(2.5, 12)
    expect(rotated[8]!.point.y).toBeCloseTo(5, 12)
  })

  it('normalizes a negative-sized rect before placing handles', () => {
    const flipped: Rect = { x: 110, y: 70, width: -100, height: -50 }
    expect(handlePoints(flipped)).toEqual(handlePoints(RECT))
  })

  it('collapses every handle onto the corner of a degenerate rect', () => {
    const expected = ALL_HANDLES.map(handle => ({ handle, point: { x: 5, y: 6 } }))
    expect(handlePoints({ x: 5, y: 6, width: 0, height: 0 })).toEqual(expected)
  })
})

describe('rotatePoint', () => {
  it('rotates clockwise by the requested angle', () => {
    const quarter = rotatePoint({ x: 10, y: 0 }, { x: 0, y: 0 }, 90)
    expect(quarter.x).toBeCloseTo(0, 12)
    expect(quarter.y).toBeCloseTo(10, 12)
    const halfTurn = rotatePoint({ x: 10, y: 0 }, { x: 0, y: 0 }, 180)
    expect(halfTurn.x).toBeCloseTo(-10, 12)
    expect(halfTurn.y).toBeCloseTo(0, 12)
  })

  it('returns an equal point for a zero angle and leaves the pivot fixed', () => {
    const point = { x: 3, y: 4 }
    const rotated = rotatePoint(point, { x: 0, y: 0 }, 0)
    expect(rotated).toEqual(point)
    expect(rotated).not.toBe(point)
    expect(rotatePoint({ x: 7, y: 9 }, { x: 7, y: 9 }, 33)).toEqual({ x: 7, y: 9 })
  })
})

describe('hitTestHandle', () => {
  it('grabs each corner and edge inside the tolerance', () => {
    expect(hitTestHandle({ x: 110, y: 70 }, RECT, undefined, 0)).toBe('se')
    expect(hitTestHandle({ x: 12, y: 22 }, RECT, 0, 5)).toBe('nw')
    expect(hitTestHandle({ x: 108, y: 18 }, RECT, 0, 5)).toBe('ne')
    expect(hitTestHandle({ x: 12, y: 72 }, RECT, 0, 5)).toBe('sw')
    expect(hitTestHandle({ x: 110, y: 46 }, RECT, 0, 5)).toBe('e')
    expect(hitTestHandle({ x: 10, y: 44 }, RECT, 0, 5)).toBe('w')
    expect(hitTestHandle({ x: 61, y: 19 }, RECT, 0, 5)).toBe('n')
    expect(hitTestHandle({ x: 59, y: 71 }, RECT, 0, 5)).toBe('s')
  })

  it('reaches the rotate handle above north', () => {
    expect(hitTestHandle({ x: 60, y: 7.5 }, RECT, undefined, 2)).toBe('rotate')
  })

  it('returns null when no handle is inside the tolerance', () => {
    expect(hitTestHandle({ x: 60, y: 45 }, RECT, 0, 5)).toBeNull()
    expect(hitTestHandle({ x: 200, y: 200 }, RECT, 0, 50)).toBeNull()
    expect(hitTestHandle({ x: 110, y: 70 }, RECT, 0, -1)).toBeNull()
    expect(hitTestHandle({ x: 110, y: 70 }, RECT, 0, Number.NaN)).toBeNull()
  })

  it('prefers the nearer handle and the earlier handle on a tie', () => {
    expect(hitTestHandle({ x: 109, y: 69 }, RECT, 0, 5)).toBe('se')
    // Equidistant from north and rotate: the corner handle list wins.
    expect(hitTestHandle({ x: 60, y: 13.75 }, RECT, 0, 10)).toBe('n')
  })

  it('follows the rotation of the overlay', () => {
    const square: Rect = { x: 0, y: 0, width: 100, height: 100 }
    expect(hitTestHandle({ x: 100, y: 0 }, square, 90, 1)).toBe('nw')
    expect(hitTestHandle({ x: 0, y: 0 }, square, 90, 1)).toBe('sw')
    expect(hitTestHandle({ x: 0, y: 0 }, square, 0, 1)).toBe('nw')
  })
})

describe('resizeRect', () => {
  it('drags each corner against the opposite corner', () => {
    expect(resizeRect(RECT, 'se', { x: 150, y: 100 })).toEqual({ x: 10, y: 20, width: 140, height: 80 })
    expect(resizeRect(RECT, 'nw', { x: 60, y: 45 })).toEqual({ x: 60, y: 45, width: 50, height: 25 })
    expect(resizeRect(RECT, 'ne', { x: 150, y: 0 })).toEqual({ x: 10, y: 0, width: 140, height: 70 })
    expect(resizeRect(RECT, 'sw', { x: 60, y: 120 })).toEqual({ x: 60, y: 20, width: 50, height: 100 })
  })

  it('drags each edge along one axis only', () => {
    expect(resizeRect(RECT, 'e', { x: 200, y: 0 })).toEqual({ x: 10, y: 20, width: 190, height: 50 })
    expect(resizeRect(RECT, 'w', { x: 0, y: 0 })).toEqual({ x: 0, y: 20, width: 110, height: 50 })
    expect(resizeRect(RECT, 'n', { x: 0, y: 0 })).toEqual({ x: 10, y: 0, width: 100, height: 70 })
    expect(resizeRect(RECT, 's', { x: 0, y: 120 })).toEqual({ x: 10, y: 20, width: 100, height: 100 })
  })

  it('clamps width and height to 1 and ignores the rotate handle', () => {
    expect(resizeRect(RECT, 'se', { x: 10, y: 20 })).toEqual({ x: 10, y: 20, width: 1, height: 1 })
    expect(resizeRect(RECT, 'se', { x: -100, y: -100 })).toEqual({ x: 10, y: 20, width: 1, height: 1 })
    expect(resizeRect(RECT, 'rotate', { x: 500, y: 500 })).toEqual(RECT)
    expect(resizeRect(RECT, 'rotate', { x: 500, y: 500 })).not.toBe(RECT)
  })

  it('grows symmetrically around the center with fromCenter', () => {
    expect(resizeRect(RECT, 'e', { x: 120, y: 0 }, { fromCenter: true }))
      .toEqual({ x: 0, y: 20, width: 120, height: 50 })
    expect(resizeRect(RECT, 's', { x: 0, y: 95 }, { fromCenter: true }))
      .toEqual({ x: 10, y: -5, width: 100, height: 100 })
    expect(resizeRect(RECT, 'nw', { x: 30, y: 30 }, { fromCenter: true }))
      .toEqual({ x: 30, y: 30, width: 60, height: 30 })
  })

  it('preserves the aspect ratio with keepAspect', () => {
    expect(resizeRect(RECT, 'se', { x: 150, y: 100 }, { keepAspect: true }))
      .toEqual({ x: 10, y: 20, width: 140, height: 70 })
    expect(resizeRect(RECT, 'e', { x: 110, y: 0 }, { keepAspect: true }))
      .toEqual({ x: 10, y: 20, width: 100, height: 50 })
    // A vertical handle drives width from height.
    expect(resizeRect(RECT, 'n', { x: 0, y: 0 }, { keepAspect: true }))
      .toEqual({ x: 10, y: 0, width: 140, height: 70 })
    expect(resizeRect(RECT, 's', { x: 0, y: 120 }, { keepAspect: true }))
      .toEqual({ x: 10, y: 20, width: 200, height: 100 })
  })

  it('combines keepAspect with fromCenter', () => {
    expect(resizeRect(RECT, 'e', { x: 120, y: 45 }, { keepAspect: true, fromCenter: true }))
      .toEqual({ x: 0, y: 15, width: 120, height: 60 })
    expect(resizeRect(RECT, 'n', { x: 60, y: 10 }, { keepAspect: true, fromCenter: true }))
      .toEqual({ x: -10, y: 10, width: 140, height: 70 })
  })

  it('normalizes a negative-sized rect before resizing', () => {
    const flipped: Rect = { x: 110, y: 70, width: -100, height: -50 }
    expect(resizeRect(flipped, 'se', { x: 150, y: 100 }))
      .toEqual({ x: 10, y: 20, width: 140, height: 80 })
  })

  it('falls back to a square aspect for a zero-size rect', () => {
    expect(resizeRect({ x: 0, y: 0, width: 0, height: 10 }, 'e', { x: 50, y: 0 }, { keepAspect: true }))
      .toEqual({ x: 0, y: 0, width: 50, height: 10 })
    expect(resizeRect({ x: 0, y: 0, width: 10, height: 0 }, 's', { x: 0, y: 20 }, { keepAspect: true }))
      .toEqual({ x: 0, y: 0, width: 20, height: 20 })
  })
})

describe('normalizeRect', () => {
  it('flips negative dimensions around the original corner', () => {
    expect(normalizeRect({ x: 20, y: 30, width: -10, height: -5 }))
      .toEqual({ x: 10, y: 25, width: 10, height: 5 })
    expect(normalizeRect({ x: 20, y: 30, width: 10, height: -5 }))
      .toEqual({ x: 20, y: 25, width: 10, height: 5 })
    expect(normalizeRect({ x: 20, y: 30, width: -10, height: 5 }))
      .toEqual({ x: 10, y: 30, width: 10, height: 5 })
  })

  it('returns an equal new rect for positive and zero dimensions', () => {
    const positive: Rect = { x: 4, y: 6, width: 8, height: 10 }
    expect(normalizeRect(positive)).toEqual(positive)
    expect(normalizeRect(positive)).not.toBe(positive)
  })
})

describe('boundsOfPoints', () => {
  it('covers every point', () => {
    const points: Point[] = [{ x: 10, y: 20 }, { x: 30, y: 5 }, { x: -5, y: 40 }]
    expect(boundsOfPoints(points)).toEqual({ x: -5, y: 5, width: 35, height: 35 })
  })

  it('returns a zero-size rect for one point and for no points', () => {
    expect(boundsOfPoints([{ x: 7, y: 9 }])).toEqual({ x: 7, y: 9, width: 0, height: 0 })
    expect(boundsOfPoints([])).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })

  it('reads the handles of a rotated rect without shrinking it', () => {
    const points = handlePoints({ x: 0, y: 0, width: 100, height: 50 }, 90).map(entry => entry.point)
    const bounds = boundsOfPoints(points)
    expect(bounds.x).toBeCloseTo(25, 12)
    expect(bounds.y).toBeCloseTo(-25, 12)
    expect(bounds.width).toBeCloseTo(62.5, 12)
    expect(bounds.height).toBeCloseTo(100, 12)
  })
})

describe('input immutability', () => {
  const FROZEN: Rect = Object.freeze({ x: 20, y: 30, width: -10, height: -5 })
  const SNAPSHOT = JSON.stringify(FROZEN)

  it('never mutates its arguments and always returns new objects', () => {
    const handles = handlePoints(FROZEN, 45, { x: 0, y: 0 })
    const normalized = normalizeRect(FROZEN)
    const resized = resizeRect(FROZEN, 'se', { x: 0, y: 0 })
    const bounds = boundsOfPoints(handles.map(entry => entry.point))

    expect(handles).not.toBe(FROZEN)
    expect(normalized).not.toBe(FROZEN)
    expect(resized).not.toBe(FROZEN)
    expect(bounds.width).toBeGreaterThan(0)
    expect(hitTestHandle({ x: 10, y: 25 }, FROZEN, 0, 1)).toBe('nw')
    expect(JSON.stringify(FROZEN)).toBe(SNAPSHOT)
  })
})
