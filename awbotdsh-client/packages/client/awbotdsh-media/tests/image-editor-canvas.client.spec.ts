import { describe, expect, it } from 'vitest'
import { canvasOffset } from '../src/client/editor/ImageEditor.tsx'

describe('canvasOffset', () => {
  it('anchors at the top-left', () => {
    expect(canvasOffset('top-left', 100, 100, 200, 150)).toEqual({ x: 0, y: 0 })
  })

  it('anchors at the center', () => {
    expect(canvasOffset('center', 100, 100, 200, 150)).toEqual({ x: 50, y: 25 })
  })

  it('anchors at the bottom-right', () => {
    expect(canvasOffset('bottom-right', 100, 100, 200, 150)).toEqual({ x: 100, y: 50 })
  })
})
