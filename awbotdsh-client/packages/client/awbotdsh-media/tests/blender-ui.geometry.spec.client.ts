/**
 * Area geometry helpers: splitting, removing, resizing, and layout math.
 */
import { describe, expect, it } from 'vitest'
import {
  areaRects,
  collectAreaIds,
  createAreaLeaf,
  findArea,
  findSplit,
  MIN_AREA_SIZE,
  normalizeSizes,
  pixelsToWeight,
  removeArea,
  resizeSplit,
  splitArea,
  type AreaSplit,
} from '../src/client/blender-ui/geometry.ts'

function twoPane(): AreaSplit {
  return {
    kind: 'split',
    id: 'root',
    orientation: 'horizontal',
    children: [createAreaLeaf('left'), createAreaLeaf('right')],
    sizes: [1, 1],
  }
}

describe('area tree structure', () => {
  it('collects leaves depth first in layout order', () => {
    const split = splitArea(twoPane(), 'right', 'vertical', 's1', 'bottom')
    expect(collectAreaIds(split)).toEqual(['left', 'right', 'bottom'])
  })

  it('splits a leaf in place, keeping the original id', () => {
    const split = splitArea(twoPane(), 'left', 'vertical', 's1', 'extra')
    expect(findArea(split, 'left')).toBeDefined()
    expect(findArea(split, 'extra')).toBeDefined()
    expect(findSplit(split, 's1')?.orientation).toBe('vertical')
  })

  it('ignores a split of a missing area or a duplicated id', () => {
    const tree = twoPane()
    expect(splitArea(tree, 'nope', 'vertical', 's1', 'x')).toBe(tree)
    expect(splitArea(tree, 'left', 'vertical', 's1', 'right')).toBe(tree)
  })

  it('removes a leaf and collapses single-child splits', () => {
    const split = splitArea(twoPane(), 'right', 'vertical', 's1', 'bottom')
    const collapsed = removeArea(split, 'bottom')
    expect(collectAreaIds(collapsed!)).toEqual(['left', 'right'])
    expect(collapsed?.kind).toBe('split')
    expect(removeArea(twoPane(), 'left')).toMatchObject({ kind: 'area', id: 'right' })
    expect(removeArea(twoPane(), 'missing')).toBeDefined()
    expect(removeArea(createAreaLeaf('only'), 'only')).toBeNull()
  })
})

describe('area sizing', () => {
  it('clamps weights to the minimum', () => {
    expect(normalizeSizes([0, -1, Number.NaN, 2])).toEqual([MIN_AREA_SIZE, MIN_AREA_SIZE, MIN_AREA_SIZE, 2])
  })

  it('moves weight from the next child to the previous one', () => {
    const resized = resizeSplit(twoPane(), 'root', 0, 0.5) as AreaSplit
    expect(resized.sizes[0]).toBeCloseTo(1.5)
    expect(resized.sizes[1]).toBeCloseTo(0.5)
  })

  it('never shrinks a neighbor below the minimum', () => {
    const resized = resizeSplit(twoPane(), 'root', 0, 99) as AreaSplit
    expect(resized.sizes[0]).toBeCloseTo(2 - MIN_AREA_SIZE)
    expect(resized.sizes[1]).toBeCloseTo(MIN_AREA_SIZE)
  })

  it('returns the same tree for an invalid index or a zero delta', () => {
    const tree = twoPane()
    expect(resizeSplit(tree, 'root', 5, 1)).toBe(tree)
    expect(resizeSplit(tree, 'root', 0, 0)).toBe(tree)
  })

  it('lays areas out proportionally inside the container', () => {
    const tree: AreaSplit = { ...twoPane(), sizes: [1, 3] }
    const placements = areaRects(tree, { x: 10, y: 0, width: 400, height: 100 })
    expect(placements.map(item => item.id)).toEqual(['left', 'right'])
    expect(placements[0]?.rect).toEqual({ x: 10, y: 0, width: 100, height: 100 })
    expect(placements[1]?.rect).toEqual({ x: 110, y: 0, width: 300, height: 100 })
  })

  it('stacks vertical splits and converts pixels to weight', () => {
    const tree: AreaSplit = { ...twoPane(), orientation: 'vertical' }
    const placements = areaRects(tree, { x: 0, y: 0, width: 50, height: 200 })
    expect(placements[0]?.rect.height).toBe(100)
    expect(placements[1]?.rect.y).toBe(100)
    expect(pixelsToWeight(20, tree, 200)).toBeCloseTo(0.2)
    expect(pixelsToWeight(20, tree, 0)).toBe(0)
  })
})
