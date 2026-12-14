import { describe, expect, it } from 'vitest'
import { combineSelection } from '../src/client/editor/selection-combine.ts'
import type { SelectionOp } from '../src/client/editor/selection-combine.ts'
import type { Selection } from '../src/client/editor/types.ts'

const SIZE = 20

/** Axis-aligned rect spanning document pixels 2..9 in both axes. */
const BASE: Selection = { shape: 'rect', x: 2, y: 2, width: 8, height: 8 }
/** Overlaps BASE in the 4x4 block at pixels 6..9 and extends to 13. */
const OVERLAP: Selection = { shape: 'rect', x: 6, y: 6, width: 8, height: 8 }
/** Square polygon path covering document pixels 1..8, the same 8x8 pixel area. */
const POLY: Selection = {
  shape: 'path',
  points: [{ x: 1, y: 1 }, { x: 9, y: 1 }, { x: 9, y: 9 }, { x: 1, y: 9 }],
  closed: true,
}

const OPS: SelectionOp[] = ['add', 'subtract', 'intersect']

function area(selection: Selection | null): number {
  if (!selection) return 0
  if (!('points' in selection)) return selection.width * selection.height
  const points = selection.points
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const following = points[(index + 1) % points.length]
    if (!current || !following) continue
    sum += current.x * following.y - following.x * current.y
  }
  return Math.abs(sum / 2)
}

function bounds(selection: Selection | null): { x: number; y: number; width: number; height: number } | null {
  if (!selection) return null
  if (!('points' in selection)) {
    return { x: selection.x, y: selection.y, width: selection.width, height: selection.height }
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of selection.points) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

function vertexKeys(selection: Selection | null): string[] {
  if (!selection || !('points' in selection)) return []
  return selection.points.map(point => `${point.x},${point.y}`).sort()
}

describe('combineSelection', () => {
  it('adds overlapping rects into one polygon covering both', () => {
    const result = combineSelection(BASE, OVERLAP, 'add', SIZE, SIZE)
    expect(result).not.toBeNull()
    if (!result) return
    if (result.shape !== 'path') throw new Error('expected a path selection')
    expect(result.shape).toBe('path')
    expect(result.closed).toBe(true)
    // 8x8 + 8x8 minus the 4x4 overlap.
    expect(area(result)).toBe(112)
    expect(bounds(result)).toEqual({ x: 2, y: 2, width: 12, height: 12 })
    expect(vertexKeys(result)).toEqual(['10,2', '10,6', '14,14', '14,6', '2,10', '2,2', '6,10', '6,14'])
  })

  it('subtracts the second rect, leaving the non-overlapping L', () => {
    const result = combineSelection(BASE, OVERLAP, 'subtract', SIZE, SIZE)
    expect(result).not.toBeNull()
    if (!result) return
    expect(area(result)).toBe(48)
    expect(bounds(result)).toEqual({ x: 2, y: 2, width: 8, height: 8 })
    expect(vertexKeys(result)).toEqual(['2,10', '2,2', '10,2', '10,6', '6,6', '6,10'].sort())
  })

  it('intersects to the shared block', () => {
    const result = combineSelection(BASE, OVERLAP, 'intersect', SIZE, SIZE)
    expect(result).not.toBeNull()
    if (!result) return
    expect(area(result)).toBe(16)
    expect(bounds(result)).toEqual({ x: 6, y: 6, width: 4, height: 4 })
    expect(vertexKeys(result)).toEqual(['6,10', '6,6', '10,10', '10,6'].sort())
  })

  it('adds disjoint rects into the larger contour only', () => {
    const small: Selection = { shape: 'rect', x: 1, y: 1, width: 2, height: 2 }
    const large: Selection = { shape: 'rect', x: 10, y: 10, width: 6, height: 6 }
    const result = combineSelection(small, large, 'add', SIZE, SIZE)
    expect(result).not.toBeNull()
    if (!result) return
    expect(area(result)).toBe(36)
    expect(bounds(result)).toEqual({ x: 10, y: 10, width: 6, height: 6 })
  })

  it('subtracting a covering region empties the selection to null', () => {
    const covering: Selection = { shape: 'rect', x: 0, y: 0, width: SIZE, height: SIZE }
    expect(combineSelection(BASE, covering, 'subtract', SIZE, SIZE)).toBeNull()
    // Nothing selected on either side leaves nothing to trace.
    const outside: Selection = { shape: 'rect', x: -50, y: -50, width: 4, height: 4 }
    expect(combineSelection(outside, outside, 'intersect', SIZE, SIZE)).toBeNull()
  })

  it('reduces a hole to the outer contour instead of keeping it', () => {
    const frame: Selection = { shape: 'rect', x: 2, y: 2, width: 6, height: 6 }
    const hole: Selection = { shape: 'rect', x: 4, y: 4, width: 2, height: 2 }
    const result = combineSelection(frame, hole, 'subtract', SIZE, SIZE)
    expect(result).not.toBeNull()
    if (!result) return
    // 36 filled pixels less a 4-pixel hole, but only the outer ring is traced.
    expect(area(result)).toBe(36)
    expect(bounds(result)).toEqual({ x: 2, y: 2, width: 6, height: 6 })
  })

  it('returns the next selection by reference for replace', () => {
    expect(combineSelection(BASE, OVERLAP, 'replace', SIZE, SIZE)).toBe(OVERLAP)
    expect(combineSelection(POLY, BASE, 'replace', SIZE, SIZE)).toBe(BASE)
    // Replace ignores the raster stage, so a bad size still returns next.
    expect(combineSelection(BASE, OVERLAP, 'replace', 0, 0)).toBe(OVERLAP)
  })

  it('returns the next selection when there is no current selection', () => {
    for (const op of OPS) {
      expect(combineSelection(null, OVERLAP, op, SIZE, SIZE)).toBe(OVERLAP)
      expect(combineSelection(null, POLY, op, 0, 0)).toBe(POLY)
    }
  })

  it('rejects non-positive and non-integer dimensions', () => {
    const invalid: Array<[number, number]> = [
      [0, SIZE],
      [SIZE, 0],
      [-4, SIZE],
      [SIZE, -1],
      [SIZE + 0.5, SIZE],
      [Number.NaN, SIZE],
      [Number.POSITIVE_INFINITY, SIZE],
    ]
    for (const [width, height] of invalid) {
      for (const op of OPS) {
        expect(combineSelection(BASE, OVERLAP, op, width, height)).toBeNull()
      }
      expect(combineSelection(BASE, OVERLAP, 'replace', width, height)).toBe(OVERLAP)
    }
  })

  it('combines a polygon path with a rect', () => {
    const wide: Selection = { shape: 'rect', x: 5, y: 5, width: 10, height: 10 }

    const overlapped = combineSelection(POLY, wide, 'intersect', SIZE, SIZE)
    expect(area(overlapped)).toBe(16)
    expect(bounds(overlapped)).toEqual({ x: 5, y: 5, width: 4, height: 4 })

    const cut = combineSelection(POLY, wide, 'subtract', SIZE, SIZE)
    expect(area(cut)).toBe(48)
    expect(bounds(cut)).toEqual({ x: 1, y: 1, width: 8, height: 8 })

    const union = combineSelection(POLY, wide, 'add', SIZE, SIZE)
    expect(area(union)).toBe(148)
    expect(bounds(union)).toEqual({ x: 1, y: 1, width: 14, height: 14 })
  })

  it('does not mutate either input selection', () => {
    const current: Selection = {
      shape: 'path',
      points: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 12 }, { x: 0, y: 12 }],
      closed: true,
    }
    const next: Selection = { shape: 'rect', x: 6, y: 6, width: 8, height: 8 }
    const currentSnapshot = JSON.stringify(current)
    const nextSnapshot = JSON.stringify(next)

    for (const op of OPS) combineSelection(current, next, op, SIZE, SIZE)

    expect(JSON.stringify(current)).toBe(currentSnapshot)
    expect(JSON.stringify(next)).toBe(nextSnapshot)
    expect(current.points).toHaveLength(4)
    expect(combineSelection(current, next, 'add', SIZE, SIZE)).not.toBeNull()
    expect(JSON.stringify(current)).toBe(currentSnapshot)
  })
})
