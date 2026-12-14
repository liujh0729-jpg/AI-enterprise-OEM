import { describe, expect, it } from 'vitest'
import { cropFromDrag } from '../src/client/editor/ImageEditor.tsx'

describe('cropFromDrag', () => {
  it('builds a free crop from the drag direction', () => {
    expect(cropFromDrag(10, 10, 110, 60, null, 200, 100)).toEqual({
      x: 10,
      y: 10,
      width: 100,
      height: 50,
    })
  })

  it('constrains the crop to the selected aspect ratio', () => {
    const rect = cropFromDrag(10, 10, 110, 60, 1, 200, 100)
    expect(rect.width).toBeCloseTo(rect.height)
  })

  it('clamps the crop inside the document', () => {
    const rect = cropFromDrag(10, 10, 400, 400, null, 200, 100)
    expect(rect.x + rect.width).toBeLessThanOrEqual(200)
    expect(rect.y + rect.height).toBeLessThanOrEqual(100)
  })
})
