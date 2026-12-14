import { describe, expect, it } from 'vitest'
import {
  combineMasks,
  featherMask,
  invertMask,
  maskBounds,
  rasterizeSelection,
  type MaskImage,
} from '../src/client/editor/selection-mask.ts'
import type { Selection } from '../src/client/editor/types.ts'

function countSelected(mask: MaskImage): number {
  let total = 0
  for (const value of mask.alpha) if (value !== 0) total += 1
  return total
}

function alphaAt(mask: MaskImage, x: number, y: number): number {
  return mask.alpha[y * mask.width + x] ?? 0
}

/** Builds a mask from row strings: '#' selects, '.' leaves empty. */
function fromRows(rows: string[]): MaskImage {
  const height = rows.length
  const width = rows[0]?.length ?? 0
  const alpha = new Uint8Array(width * height)
  rows.forEach((row, y) => {
    for (let x = 0; x < width; x += 1) alpha[y * width + x] = row[x] === '#' ? 255 : 0
  })
  return { width, height, alpha }
}

const RECT: Selection = { shape: 'rect', x: 5, y: 5, width: 10, height: 10 }

describe('rasterizeSelection', () => {
  it('fills an axis-aligned rect with its exact pixel area and bounds', () => {
    const mask = rasterizeSelection(RECT, 20, 20)
    expect(countSelected(mask)).toBe(100)
    expect(maskBounds(mask)).toEqual({ x: 5, y: 5, width: 10, height: 10 })
    expect(alphaAt(mask, 5, 5)).toBe(255)
    expect(alphaAt(mask, 14, 14)).toBe(255)
    expect(alphaAt(mask, 4, 9)).toBe(0)
    expect(alphaAt(mask, 15, 9)).toBe(0)
    expect([...mask.alpha].every(value => value === 0 || value === 255)).toBe(true)
  })

  it('fills an ellipse within a few percent of its analytic area', () => {
    const mask = rasterizeSelection({ shape: 'ellipse', x: 5, y: 5, width: 10, height: 10 }, 20, 20)
    const expected = Math.PI * 5 * 5
    expect(Math.abs(countSelected(mask) - expected)).toBeLessThan(5)
    expect(maskBounds(mask)).toEqual({ x: 5, y: 5, width: 10, height: 10 })
    expect(alphaAt(mask, 10, 10)).toBe(255)
    expect(alphaAt(mask, 4, 4)).toBe(0)
  })

  it('fills a triangle path to roughly its analytic area with even-odd sampling', () => {
    const triangle: Selection = {
      shape: 'path',
      points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 0, y: 20 }],
      closed: true,
    }
    const mask = rasterizeSelection(triangle, 20, 20)
    const area = countSelected(mask)
    expect(Math.abs(area - 200)).toBeLessThan(15)
    expect(maskBounds(mask)).toEqual({ x: 0, y: 0, width: 19, height: 19 })
    expect(alphaAt(mask, 0, 0)).toBe(255)
    expect(alphaAt(mask, 18, 18)).toBe(0)
  })

  it('clips a selection that straddles the image edge', () => {
    const mask = rasterizeSelection({ shape: 'rect', x: -4, y: -4, width: 10, height: 10 }, 8, 8)
    expect(countSelected(mask)).toBe(36)
    expect(maskBounds(mask)).toEqual({ x: 0, y: 0, width: 6, height: 6 })
    expect(alphaAt(mask, 5, 5)).toBe(255)
    expect(alphaAt(mask, 6, 6)).toBe(0)
  })

  it('returns an all-zero mask for selections entirely outside the image', () => {
    const outsideRect = rasterizeSelection({ shape: 'rect', x: 20, y: 20, width: 5, height: 5 }, 8, 8)
    expect(countSelected(outsideRect)).toBe(0)
    expect(maskBounds(outsideRect)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    const outsideEllipse = rasterizeSelection({ shape: 'ellipse', x: -20, y: 0, width: 6, height: 6 }, 8, 8)
    expect(countSelected(outsideEllipse)).toBe(0)
    const degenerate: Selection = { shape: 'path', points: [{ x: 1, y: 1 }, { x: 4, y: 4 }], closed: true }
    expect(countSelected(rasterizeSelection(degenerate, 8, 8))).toBe(0)
  })
})

describe('combineMasks', () => {
  const LEFT = fromRows(['##.', '##.', '##.'])
  const RIGHT = fromRows(['.##', '.##', '.##'])

  it('replaces with a copy of the second mask', () => {
    const result = combineMasks(LEFT, RIGHT, 'replace')
    expect([...result.alpha]).toEqual([...RIGHT.alpha])
    expect(result.alpha).not.toBe(RIGHT.alpha)
    result.alpha[1] = 0
    expect(RIGHT.alpha[1]).toBe(255)
  })

  it('adds as max, subtracts as a && !b, and intersects as min', () => {
    expect([...combineMasks(LEFT, RIGHT, 'add').alpha]).toEqual([...fromRows(['###', '###', '###']).alpha])
    expect([...combineMasks(LEFT, RIGHT, 'subtract').alpha]).toEqual([...fromRows(['#..', '#..', '#..']).alpha])
    expect([...combineMasks(LEFT, RIGHT, 'intersect').alpha]).toEqual([...fromRows(['.#.', '.#.', '.#.']).alpha])
  })

  it('throws on a dimension mismatch in every mode', () => {
    const small = fromRows(['#.'])
    for (const mode of ['replace', 'add', 'subtract', 'intersect'] as const) {
      expect(() => combineMasks(LEFT, small, mode)).toThrow(/mask size mismatch/)
    }
  })
})

describe('invertMask', () => {
  it('flips selected and empty pixels without mutating the source', () => {
    const mask = fromRows(['#.#', '#..'])
    const inverted = invertMask(mask)
    expect([...inverted.alpha]).toEqual([...fromRows(['.#.', '.##']).alpha])
    expect([...mask.alpha]).toEqual([...fromRows(['#.#', '#..']).alpha])
  })
})

describe('featherMask', () => {
  it('returns an independent copy at radius 0', () => {
    const mask = fromRows(['#.', '.#'])
    const feathered = featherMask(mask, 0)
    expect([...feathered.alpha]).toEqual([...mask.alpha])
    feathered.alpha[0] = 0
    expect(mask.alpha[0]).toBe(255)
  })

  it('spreads a single white pixel to its neighbours while keeping the center opaque', () => {
    const mask: MaskImage = { width: 5, height: 5, alpha: new Uint8Array(25) }
    mask.alpha[2 * 5 + 2] = 255
    const feathered = featherMask(mask, 1)
    expect(alphaAt(feathered, 2, 2)).toBe(255)
    for (const [x, y] of [[1, 2], [3, 2], [2, 1], [2, 3]] as const) {
      expect(alphaAt(feathered, x, y)).toBeGreaterThan(0)
      expect(alphaAt(feathered, x, y)).toBeLessThan(255)
    }
    expect(alphaAt(feathered, 0, 0)).toBe(0)
    expect(alphaAt(feathered, 4, 4)).toBe(0)
  })
})

describe('maskBounds', () => {
  it('reports the bounding box of an off-origin rect', () => {
    const mask = rasterizeSelection({ shape: 'rect', x: 7, y: 3, width: 6, height: 4 }, 32, 24)
    expect(maskBounds(mask)).toEqual({ x: 7, y: 3, width: 6, height: 4 })
  })

  it('reports all zeros for an empty mask', () => {
    expect(maskBounds({ width: 4, height: 4, alpha: new Uint8Array(16) })).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(maskBounds({ width: 0, height: 0, alpha: new Uint8Array(0) })).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})
