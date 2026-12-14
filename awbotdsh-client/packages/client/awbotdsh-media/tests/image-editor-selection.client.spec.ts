import { describe, expect, it } from 'vitest'
import { selectionBounds } from '../src/client/editor/types.ts'

describe('selectionBounds', () => {
  it('returns rect bounds', () => {
    expect(selectionBounds({ shape: 'rect', x: 1, y: 2, width: 3, height: 4 })).toEqual({
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    })
  })

  it('returns the bounding box of a lasso path', () => {
    expect(selectionBounds({
      shape: 'path',
      points: [{ x: 10, y: 20 }, { x: 40, y: 10 }, { x: 30, y: 50 }],
      closed: true,
    })).toEqual({ x: 10, y: 10, width: 30, height: 40 })
  })

  it('returns zero bounds for an empty path', () => {
    expect(selectionBounds({ shape: 'path', points: [], closed: false })).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    })
  })
})
