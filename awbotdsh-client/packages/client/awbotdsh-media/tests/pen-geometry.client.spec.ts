import { describe, expect, it } from 'vitest'
import {
  cubicPoint,
  flattenPath,
  hitTestPath,
  insertNodeAfter,
  moveNode,
  nearestPathPoint,
  pathBounds,
  type BezierNode,
  type Point,
} from '../src/client/editor/pen-geometry.ts'

/** Build an anchor whose handles default to the anchor itself. */
function node(x: number, y: number, inX = x, inY = y, outX = x, outY = y): BezierNode {
  return { x, y, inX, inY, outX, outY }
}

/**
 * A straight path whose handles sit on the thirds, so its cubic parameter runs
 * evenly with the distance and `t` equals the fractional position.
 */
function line(x0: number, y0: number, x1: number, y1: number): BezierNode[] {
  const dx = x1 - x0
  const dy = y1 - y0
  return [
    node(x0, y0, x0, y0, x0 + dx / 3, y0 + dy / 3),
    node(x1, y1, x1 - dx / 3, y1 - dy / 3, x1, y1),
  ]
}

/** The arch from (0,0) to (10,0) that peaks at (5,7.5). */
const arch: BezierNode[] = [node(0, 0, 0, 0, 0, 10), node(10, 0, 10, 10, 10, 0)]

/** Open triangle-ish outline: A(0,0) -> B(10,0) -> C(10,10), straight handles. */
const corner: BezierNode[] = [node(0, 0), node(10, 0), node(10, 10)]

describe('cubicPoint', () => {
  const p0 = { x: 0, y: 0 }
  const p1 = { x: 0, y: 10 }
  const p2 = { x: 10, y: 10 }
  const p3 = { x: 10, y: 0 }

  it('returns the endpoints verbatim', () => {
    expect(cubicPoint(p0, p1, p2, p3, 0)).toEqual({ x: 0, y: 0 })
    expect(cubicPoint(p0, p1, p2, p3, 1)).toEqual({ x: 10, y: 0 })
  })

  it('weights the four control points at the midpoint', () => {
    expect(cubicPoint(p0, p1, p2, p3, 0.5)).toEqual({ x: 5, y: 7.5 })
  })

  it('walks a straight line evenly when the handles lie on it', () => {
    expect(cubicPoint({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, 0.5)).toEqual({ x: 5, y: 0 })
  })

  it('returns a new point instead of reusing an argument', () => {
    const start = { x: 0, y: 0 }
    expect(cubicPoint(start, p1, p2, p3, 0)).not.toBe(start)
  })
})

describe('flattenPath', () => {
  it('returns nothing for an empty path', () => {
    expect(flattenPath([], false)).toEqual([])
    expect(flattenPath([], true)).toEqual([])
  })

  it('degenerates a single anchor to that anchor, open or closed', () => {
    expect(flattenPath([node(5, 6)], false)).toEqual([{ x: 5, y: 6 }])
    expect(flattenPath([node(5, 6, 1, 2, 3, 4)], true)).toEqual([{ x: 5, y: 6 }])
  })

  it('keeps the anchors as the endpoints of an open path', () => {
    const outline = flattenPath(arch, false)
    expect(outline.length).toBeGreaterThan(2)
    expect(outline[0]).toEqual({ x: 0, y: 0 })
    expect(outline[outline.length - 1]).toEqual({ x: 10, y: 0 })
  })

  it('samples the curve between the anchors', () => {
    const outline = flattenPath(arch, false, 0.01)
    expect(outline.length).toBeGreaterThan(20)
    for (const point of outline) {
      expect(point.x).toBeGreaterThanOrEqual(0)
      expect(point.x).toBeLessThanOrEqual(10)
      expect(point.y).toBeGreaterThanOrEqual(0)
      expect(point.y).toBeLessThanOrEqual(7.5 + 0.01)
    }
    expect(outline.some(point => point.y > 6)).toBe(true)
  })

  it('appends the closing segment only when the path is closed', () => {
    const open = flattenPath(corner, false)
    const closed = flattenPath(corner, true)
    expect(open[open.length - 1]).toEqual({ x: 10, y: 10 })
    expect(closed[closed.length - 1]).toEqual({ x: 0, y: 0 })
    expect(closed.length).toBeGreaterThan(open.length)
  })

  it('emits more points for a smaller tolerance and fewer for a larger one', () => {
    const coarse = flattenPath(arch, false, 5)
    const fine = flattenPath(arch, false, 0.05)
    expect(coarse.length).toBeLessThan(fine.length)
  })

  it('bounds the output however small the tolerance is', () => {
    const tiny = flattenPath(corner, true, 1e-12)
    expect(tiny.length).toBeLessThanOrEqual(corner.length * 64 + 1)
  })

  it('falls back to the default tolerance when the value is unusable', () => {
    const fallback = flattenPath(arch, false, 0)
    expect(fallback).toEqual(flattenPath(arch, false))
    expect(flattenPath(arch, false, Number.NaN)).toEqual(fallback)
    expect(flattenPath(arch, false, -1)).toEqual(fallback)
  })
})

describe('pathBounds', () => {
  it('returns an empty box at the origin for no anchors', () => {
    expect(pathBounds([], false)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })

  it('collapses a single anchor to a point', () => {
    expect(pathBounds([node(5, 6, 1, 2, 3, 4)], false)).toEqual({ x: 5, y: 6, width: 0, height: 0 })
    expect(pathBounds([node(5, 6, 1, 2, 3, 4)], true)).toEqual({ x: 5, y: 6, width: 0, height: 0 })
  })

  it('measures a straight path between its anchors', () => {
    expect(pathBounds([node(0, 0), node(40, 0)], false)).toEqual({ x: 0, y: 0, width: 40, height: 0 })
  })

  it('collapses a zero-length segment to a point', () => {
    expect(pathBounds([node(3, 4), node(3, 4)], false)).toEqual({ x: 3, y: 4, width: 0, height: 0 })
  })

  it('follows the curve past its anchors instead of the control hull', () => {
    expect(pathBounds(arch, false)).toEqual({ x: 0, y: 0, width: 10, height: 7.5 })
  })

  it('includes the closing segment when the path is closed', () => {
    const bulging = [node(0, 0), node(10, 0), node(10, 10, 10, 10, 10, 20)]
    const open = pathBounds(bulging, false)
    const closed = pathBounds(bulging, true)
    expect(open.height).toBe(10)
    expect(closed.x).toBe(0)
    expect(closed.width).toBe(10)
    expect(closed.height).toBeCloseTo(12.8, 10)
  })
})

describe('hitTestPath', () => {
  const straight = line(0, 0, 40, 0)

  it('accepts a point within the tolerance of the outline', () => {
    expect(hitTestPath({ x: 20, y: 0.5 }, straight, false, 1)).toBe(true)
    expect(hitTestPath({ x: 20, y: 0 }, straight, false, 0)).toBe(true)
    expect(hitTestPath({ x: -0.5, y: 0 }, straight, false, 1)).toBe(true)
  })

  it('rejects a point beyond the tolerance', () => {
    expect(hitTestPath({ x: 20, y: 2 }, straight, false, 1)).toBe(false)
    expect(hitTestPath({ x: 60, y: 0 }, straight, false, 1)).toBe(false)
  })

  it('hits the curve rather than the control hull', () => {
    expect(hitTestPath({ x: 5, y: 7.5 }, arch, false, 0.5)).toBe(true)
    expect(hitTestPath({ x: 5, y: 10 }, arch, false, 0.5)).toBe(false)
  })

  it('matches the closing segment only for closed paths', () => {
    const inside = { x: 5, y: 5 }
    expect(hitTestPath(inside, corner, false, 0.001)).toBe(false)
    expect(hitTestPath(inside, corner, true, 0.001)).toBe(true)
  })

  it('tests a single-anchor path against that anchor', () => {
    const single = [node(4, 4)]
    expect(hitTestPath({ x: 4.5, y: 4 }, single, false, 1)).toBe(true)
    expect(hitTestPath({ x: 4.5, y: 4 }, single, false, 0.25)).toBe(false)
  })

  it('never hits an empty path, and a negative tolerance needs an exact point', () => {
    expect(hitTestPath({ x: 0, y: 0 }, [], false, 10)).toBe(false)
    expect(hitTestPath({ x: 20, y: 0 }, straight, false, -1)).toBe(true)
    expect(hitTestPath({ x: 20, y: 0.5 }, straight, false, -1)).toBe(false)
  })
})

describe('nearestPathPoint', () => {
  it('returns null when there is no segment', () => {
    expect(nearestPathPoint({ x: 0, y: 0 }, [], false)).toBeNull()
    expect(nearestPathPoint({ x: 0, y: 0 }, [node(1, 1)], false)).toBeNull()
    expect(nearestPathPoint({ x: 0, y: 0 }, [node(1, 1)], true)).toBeNull()
  })

  it('projects onto a straight segment', () => {
    const nearest = nearestPathPoint({ x: 2.5, y: 4 }, line(0, 0, 10, 0), false)
    expect(nearest).not.toBeNull()
    expect(nearest?.segment).toBe(0)
    expect(nearest?.t).toBeCloseTo(0.25, 6)
    expect(nearest?.point.x).toBeCloseTo(2.5, 6)
    expect(nearest?.point.y).toBeCloseTo(0, 6)
    expect(nearest?.distance).toBeCloseTo(4, 6)
  })

  it('picks the later segment when the point is nearer it', () => {
    const path = [node(0, 0, 0, 0, 10 / 3, 0), node(10, 0, 20 / 3, 0, 40 / 3, 0), node(20, 0, 50 / 3, 0, 20, 0)]
    const nearest = nearestPathPoint({ x: 16, y: 3 }, path, false)
    expect(nearest?.segment).toBe(1)
    expect(nearest?.t).toBeCloseTo(0.6, 6)
    expect(nearest?.distance).toBeCloseTo(3, 6)
  })

  it('reaches the closing segment of a closed path', () => {
    const nearest = nearestPathPoint({ x: 2, y: 2 }, corner, true)
    expect(nearest?.segment).toBe(2)
    expect(nearest?.t).toBeGreaterThan(0)
    expect(nearest?.t).toBeLessThan(1)
    expect(nearest?.distance).toBeLessThan(0.01)
    expect(nearest?.point.x).toBeCloseTo(2, 2)
    expect(nearest?.point.y).toBeCloseTo(2, 2)
  })

  it('lands on the curve itself, with a parameter inside the segment', () => {
    const nearest = nearestPathPoint({ x: 5, y: 20 }, arch, false)
    expect(nearest?.segment).toBe(0)
    expect(nearest?.t).toBeGreaterThanOrEqual(0)
    expect(nearest?.t).toBeLessThanOrEqual(1)
    expect(nearest?.t).toBeCloseTo(0.5, 4)
    expect(nearest?.point.x).toBeCloseTo(5, 4)
    expect(nearest?.point.y).toBeCloseTo(7.5, 4)
    expect(nearest?.distance).toBeCloseTo(12.5, 4)
  })
})

describe('insertNodeAfter', () => {
  it('splits a straight segment at its midpoint', () => {
    const result = insertNodeAfter([node(0, 0), node(10, 0)], 0, { x: 5, y: 0 })
    expect(result).toHaveLength(3)
    expect(result[0]).toEqual(node(0, 0))
    expect(result[1]?.x).toBeCloseTo(5, 6)
    expect(result[1]?.y).toBe(0)
    expect(result[1]?.inX).toBeCloseTo(2.5, 6)
    expect(result[1]?.inY).toBe(0)
    expect(result[1]?.outX).toBeCloseTo(7.5, 6)
    expect(result[1]?.outY).toBe(0)
    expect(result[2]).toEqual(node(10, 0))
  })

  it('rebuilds both handles around the new anchor of a curve', () => {
    const result = insertNodeAfter(arch, 0, { x: 5, y: 7.5 })
    expect(result).toHaveLength(3)
    expect(result[0]?.x).toBe(0)
    expect(result[0]?.inX).toBe(0)
    expect(result[0]?.outX).toBeCloseTo(0, 6)
    expect(result[0]?.outY).toBeCloseTo(5, 6)
    expect(result[1]?.x).toBeCloseTo(5, 6)
    expect(result[1]?.y).toBeCloseTo(7.5, 6)
    expect(result[1]?.inX).toBeCloseTo(2.5, 6)
    expect(result[1]?.inY).toBeCloseTo(7.5, 6)
    expect(result[1]?.outX).toBeCloseTo(7.5, 6)
    expect(result[1]?.outY).toBeCloseTo(7.5, 6)
    expect(result[2]?.x).toBe(10)
    expect(result[2]?.inX).toBeCloseTo(10, 6)
    expect(result[2]?.inY).toBeCloseTo(5, 6)
    expect(result[2]?.outX).toBe(10)
  })

  it('leaves the drawn curve and its bounds unchanged', () => {
    const result = insertNodeAfter(arch, 0, { x: 5, y: 7.5 })
    const before = pathBounds(arch, false)
    const after = pathBounds(result, false)
    expect(after.x).toBeCloseTo(before.x, 6)
    expect(after.y).toBeCloseTo(before.y, 6)
    expect(after.width).toBeCloseTo(before.width, 6)
    expect(after.height).toBeCloseTo(before.height, 6)
  })

  it('snaps an off-curve click onto the segment it splits', () => {
    const result = insertNodeAfter(arch, 0, { x: 5, y: 30 })
    const nearest = nearestPathPoint({ x: 5, y: 30 }, arch, false)
    expect(result[1]?.x).toBeCloseTo(nearest?.point.x ?? Number.NaN, 4)
    expect(result[1]?.y).toBeCloseTo(nearest?.point.y ?? Number.NaN, 4)
  })

  it('returns an unchanged copy for an index without a following anchor', () => {
    for (const index of [-1, 1, 2, 0.5]) {
      const original = [node(0, 0), node(10, 0)]
      const result = insertNodeAfter(original, index, { x: 5, y: 0 })
      expect(result).toEqual(original)
      expect(result).not.toBe(original)
    }
  })

  it('does not mutate a frozen path', () => {
    const frozen = Object.freeze(arch.map(item => Object.freeze({ ...item })))
    const result = insertNodeAfter(frozen, 0, { x: 5, y: 7.5 })
    expect(result).toHaveLength(3)
    expect(frozen).toHaveLength(2)
    expect(frozen[0]).toEqual(node(0, 0, 0, 0, 0, 10))
    expect(frozen[1]).toEqual(node(10, 0, 10, 10, 10, 0))
  })
})

describe('moveNode', () => {
  const path = [node(0, 0, -2, -2, 2, 2), node(10, 0)]

  it('carries the in and out handles along with the anchor', () => {
    const result = moveNode(path, 0, { x: 5, y: 5 })
    expect(result[0]).toEqual({ x: 5, y: 5, inX: 3, inY: 3, outX: 7, outY: 7 })
    expect(result[1]).toEqual(node(10, 0))
  })

  it('returns an unchanged copy for an invalid index', () => {
    for (const index of [-1, 2, 0.5]) {
      const result = moveNode(path, index, { x: 1, y: 1 })
      expect(result).toEqual(path)
      expect(result).not.toBe(path)
    }
  })

  it('does not mutate a frozen path', () => {
    const frozen = Object.freeze([Object.freeze({ ...path[0]! }), Object.freeze({ ...path[1]! })])
    const result = moveNode(frozen, 0, { x: -3, y: 4 })
    expect(result[0]).toEqual({ x: -3, y: 4, inX: -5, inY: 2, outX: -1, outY: 6 })
    expect(frozen[0]).toEqual(node(0, 0, -2, -2, 2, 2))
  })
})

describe('argument immutability', () => {
  it('leaves the path untouched across every query', () => {
    const nodes = Object.freeze(arch.map(item => Object.freeze({ ...item })))
    const before: Array<Point> = nodes.map(item => ({ x: item.x, y: item.y }))

    cubicPoint({ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 0 }, 0.25)
    flattenPath(nodes, true)
    pathBounds(nodes, true)
    hitTestPath({ x: 5, y: 7.5 }, nodes, true, 1)
    nearestPathPoint({ x: 5, y: 5 }, nodes, true)

    expect(nodes.map(item => ({ x: item.x, y: item.y }))).toEqual(before)
    expect(nodes[0]).toEqual(node(0, 0, 0, 0, 0, 10))
    expect(nodes[1]).toEqual(node(10, 0, 10, 10, 10, 0))
  })
})
