import { describe, expect, it } from 'vitest'
import {
  alignOffsets,
  distributeOffsets,
} from '../src/client/editor/layer-align.ts'
import type { Rect } from '../src/client/editor/layer-align.ts'

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height })

describe('alignOffsets', () => {
  it('moves a single rect flush to the left and top edges', () => {
    const bounds = [rect(40, 30, 10, 20)]
    expect(alignOffsets(bounds, 200, 100, 'left')).toEqual([{ dx: -40, dy: 0 }])
    expect(alignOffsets(bounds, 200, 100, 'top')).toEqual([{ dx: 0, dy: -30 }])
  })

  it('moves a single rect flush to the right and bottom edges', () => {
    const bounds = [rect(40, 30, 10, 20)]
    expect(alignOffsets(bounds, 200, 100, 'right')).toEqual([{ dx: 150, dy: 0 }])
    expect(alignOffsets(bounds, 200, 100, 'bottom')).toEqual([{ dx: 0, dy: 50 }])
  })

  it('centers each rect independently on the document center lines', () => {
    const bounds = [rect(0, 0, 40, 20), rect(120, 70, 20, 60)]
    expect(alignOffsets(bounds, 200, 100, 'center-x')).toEqual([
      { dx: 80, dy: 0 },
      { dx: -30, dy: 0 },
    ])
    expect(alignOffsets(bounds, 200, 100, 'center-y')).toEqual([
      { dx: 0, dy: 40 },
      { dx: 0, dy: -50 },
    ])
  })

  it('returns zero offsets for rects already on the target edge', () => {
    expect(alignOffsets([rect(0, 40, 20, 20)], 200, 100, 'left')).toEqual([{ dx: 0, dy: 0 }])
    expect(alignOffsets([rect(180, 40, 20, 20)], 200, 100, 'right')).toEqual([{ dx: 0, dy: 0 }])
    expect(alignOffsets([rect(90, 40, 20, 20)], 200, 100, 'center-x')).toEqual([{ dx: 0, dy: 0 }])
    expect(alignOffsets([rect(90, 0, 20, 20)], 200, 100, 'top')).toEqual([{ dx: 0, dy: 0 }])
    expect(alignOffsets([rect(90, 80, 20, 20)], 200, 100, 'bottom')).toEqual([{ dx: 0, dy: 0 }])
    expect(alignOffsets([rect(90, 40, 20, 20)], 200, 100, 'center-y')).toEqual([{ dx: 0, dy: 0 }])
  })

  it('aligns oversized rects exactly instead of clamping them into the document', () => {
    const bounds = [rect(0, 0, 300, 400)]
    const offsets = alignOffsets(bounds, 200, 100, 'center-x')
    expect(offsets).toEqual([{ dx: -50, dy: 0 }])
    expect(offsets[0]?.dx).toBe(-50)
    expect(alignOffsets(bounds, 200, 100, 'right')).toEqual([{ dx: -100, dy: 0 }])
  })

  it('returns one offset per rect in input order and preserves sizes', () => {
    const bounds = [rect(10, 10, 5, 5), rect(0, 0, 50, 50), rect(90, 90, 5, 5)]
    const offsets = alignOffsets(bounds, 100, 100, 'left')
    expect(offsets).toHaveLength(3)
    expect(offsets.map(offset => offset.dx)).toEqual([-10, 0, -90])
    expect(bounds).toEqual([rect(10, 10, 5, 5), rect(0, 0, 50, 50), rect(90, 90, 5, 5)])
  })

  it('treats an empty selection as no work', () => {
    expect(alignOffsets([], 300, 200, 'center-x')).toEqual([])
  })

  it('does not mutate its inputs', () => {
    const first = Object.freeze(rect(10, 20, 30, 40))
    const second = Object.freeze(rect(50, 60, 70, 80))
    const bounds = Object.freeze([first, second])
    alignOffsets(bounds, 300, 200, 'bottom')
    expect(first).toEqual(rect(10, 20, 30, 40))
    expect(second).toEqual(rect(50, 60, 70, 80))
  })
})

describe('distributeOffsets', () => {
  it('returns zero offsets for fewer than three rects', () => {
    expect(distributeOffsets([], 'x')).toEqual([])
    expect(distributeOffsets([rect(0, 0, 10, 10)], 'x')).toEqual([{ dx: 0, dy: 0 }])
    expect(distributeOffsets([rect(0, 0, 10, 10), rect(90, 0, 10, 10)], 'y')).toEqual([
      { dx: 0, dy: 0 },
      { dx: 0, dy: 0 },
    ])
  })

  it('gives the middle rect an even center gap and pins the outermost rects', () => {
    const bounds = [rect(0, 0, 10, 10), rect(40, 0, 10, 10), rect(100, 0, 10, 10)]
    expect(distributeOffsets(bounds, 'x')).toEqual([
      { dx: 0, dy: 0 },
      { dx: 10, dy: 0 },
      { dx: 0, dy: 0 },
    ])
  })

  it('distributes by center so differently sized rects keep their size', () => {
    const bounds = [rect(0, 0, 10, 10), rect(35, 0, 30, 10), rect(100, 0, 10, 10)]
    const offsets = distributeOffsets(bounds, 'x')
    expect(offsets.map(offset => offset.dx)).toEqual([0, 5, 0])
    expect(bounds.map(item => item.width)).toEqual([10, 30, 10])
  })

  it('distributes along the vertical axis', () => {
    const bounds = [rect(0, 0, 10, 10), rect(0, 10, 10, 10), rect(0, 100, 10, 10)]
    expect(distributeOffsets(bounds, 'y')).toEqual([
      { dx: 0, dy: 0 },
      { dx: 0, dy: 40 },
      { dx: 0, dy: 0 },
    ])
  })

  it('keeps offsets in input order for an unsorted selection', () => {
    const bounds = [rect(100, 0, 10, 10), rect(0, 0, 10, 10), rect(40, 0, 10, 10)]
    expect(distributeOffsets(bounds, 'x')).toEqual([
      { dx: 0, dy: 0 },
      { dx: 0, dy: 0 },
      { dx: 10, dy: 0 },
    ])
  })

  it('collapses coincident centers to zero offsets', () => {
    const bounds = [rect(10, 10, 0, 0), rect(10, 10, 0, 0), rect(10, 10, 0, 0)]
    expect(distributeOffsets(bounds, 'x')).toEqual([
      { dx: 0, dy: 0 },
      { dx: 0, dy: 0 },
      { dx: 0, dy: 0 },
    ])
  })

  it('breaks equal-center ties by input order', () => {
    const bounds = [rect(40, 0, 20, 10), rect(40, 0, 20, 10), rect(90, 0, 20, 10)]
    expect(distributeOffsets(bounds, 'x')).toEqual([
      { dx: 0, dy: 0 },
      { dx: 25, dy: 0 },
      { dx: 0, dy: 0 },
    ])
  })

  it('does not mutate its inputs', () => {
    const bounds = Object.freeze([
      Object.freeze(rect(0, 0, 10, 10)),
      Object.freeze(rect(10, 0, 10, 10)),
      Object.freeze(rect(50, 0, 10, 10)),
    ])
    distributeOffsets(bounds, 'x')
    expect(bounds.map(item => item.x)).toEqual([0, 10, 50])
  })
})
