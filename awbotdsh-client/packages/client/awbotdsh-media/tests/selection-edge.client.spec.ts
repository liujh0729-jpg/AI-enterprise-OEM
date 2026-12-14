import { describe, expect, it } from 'vitest'
import {
  contractMask,
  expandMask,
  invertSelectionMask,
  maskCoverage,
  refineMask,
  shiftMaskEdge,
} from '../src/client/editor/selection-edge.ts'
import type { MaskImage } from '../src/client/editor/selection-mask.ts'

function alphaAt(mask: MaskImage, x: number, y: number): number {
  return mask.alpha[y * mask.width + x] ?? 0
}

function countSelected(mask: MaskImage): number {
  let total = 0
  for (const value of mask.alpha) if (value !== 0) total += 1
  return total
}

function singlePixelMask(size: number): MaskImage {
  const alpha = new Uint8Array(size * size)
  const center = Math.floor(size / 2)
  alpha[center * size + center] = 255
  return { width: size, height: size, alpha }
}

function uniformMask(size: number, value: number): MaskImage {
  const alpha = new Uint8Array(size * size)
  alpha.fill(value)
  return { width: size, height: size, alpha }
}

function bounds(mask: MaskImage): { x: number; y: number; width: number; height: number } {
  let minX = Infinity
  let minY = Infinity
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < mask.height; y += 1) {
    for (let x = 0; x < mask.width; x += 1) {
      if (alphaAt(mask, x, y) === 0) continue
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
  }
  if (maxX < 0) return { x: 0, y: 0, width: 0, height: 0 }
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
}

const EMPTY: MaskImage = { width: 0, height: 0, alpha: new Uint8Array(0) }

describe('expandMask', () => {
  it('grows a single pixel into its full 3x3 neighbourhood at radius 1', () => {
    const mask = singlePixelMask(5)
    const grown = expandMask(mask, 1)
    expect(bounds(grown)).toEqual({ x: 1, y: 1, width: 3, height: 3 })
    expect(countSelected(grown)).toBe(9)
    expect(alphaAt(grown, 2, 2)).toBe(255)
    expect(alphaAt(grown, 0, 0)).toBe(0)
  })

  it('composes doubling stages to exact odd radii', () => {
    for (const radius of [2, 3, 4, 5]) {
      const grown = expandMask(singlePixelMask(13), radius)
      const span = radius * 2 + 1
      expect(bounds(grown)).toEqual({ x: 6 - radius, y: 6 - radius, width: span, height: span })
      expect(countSelected(grown)).toBe(span * span)
    }
  })

  it('clips at the mask border and keeps a uniform selection uniform', () => {
    const corner = expandMask({ width: 3, height: 3, alpha: Uint8Array.from([255, 0, 0, 0, 0, 0, 0, 0, 0]) }, 2)
    expect(countSelected(corner)).toBe(9)
    expect(bounds(expandMask(singlePixelMask(2), 8))).toEqual({ x: 0, y: 0, width: 2, height: 2 })
    const uniform = expandMask(uniformMask(4, 255), 3)
    expect([...uniform.alpha]).toEqual([...uniformMask(4, 255).alpha])
  })

  it('copies instead of growing for zero, negative, and non-finite radii', () => {
    const mask = singlePixelMask(5)
    for (const radius of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = expandMask(mask, radius)
      expect([...result.alpha]).toEqual([...mask.alpha])
      expect(result.alpha).not.toBe(mask.alpha)
    }
  })

  it('raises intermediate alpha to the local maximum', () => {
    const mask: MaskImage = { width: 3, height: 1, alpha: Uint8Array.from([0, 80, 200]) }
    expect([...expandMask(mask, 1).alpha]).toEqual([80, 200, 200])
  })
})

describe('contractMask', () => {
  it('shrinks a uniform block inward by exactly the radius', () => {
    const mask = uniformMask(7, 255)
    expect(bounds(contractMask(mask, 1))).toEqual({ x: 1, y: 1, width: 5, height: 5 })
    expect(bounds(contractMask(mask, 2))).toEqual({ x: 2, y: 2, width: 3, height: 3 })
    expect(bounds(contractMask(mask, 3))).toEqual({ x: 3, y: 3, width: 1, height: 1 })
    expect(countSelected(contractMask(mask, 4))).toBe(0)
  })

  it('erodes a single pixel away and clears an empty mask', () => {
    expect(countSelected(contractMask(singlePixelMask(5), 1))).toBe(0)
    const empty = contractMask(uniformMask(4, 0), 2)
    expect(countSelected(empty)).toBe(0)
    expect([...empty.alpha]).toEqual([...uniformMask(4, 0).alpha])
  })

  it('is undone by expanding the eroded block back', () => {
    const mask = uniformMask(9, 255)
    const restored = expandMask(contractMask(mask, 2), 2)
    expect(bounds(restored)).toEqual({ x: 0, y: 0, width: 9, height: 9 })
    expect(countSelected(restored)).toBe(81)
    expect(countSelected(expandMask(mask, 2))).toBe(81)
  })
})

describe('shiftMaskEdge', () => {
  it('expands on positive amounts and contracts on negative ones', () => {
    const mask = singlePixelMask(9)
    expect([...shiftMaskEdge(mask, 2).alpha]).toEqual([...expandMask(mask, 2).alpha])
    const block = uniformMask(9, 255)
    expect([...shiftMaskEdge(block, -2).alpha]).toEqual([...contractMask(block, 2).alpha])
    expect(bounds(shiftMaskEdge(block, -2))).toEqual({ x: 2, y: 2, width: 5, height: 5 })
  })

  it('returns an independent copy for zero and sub-pixel amounts', () => {
    const mask = singlePixelMask(4)
    for (const amount of [0, 0.4, -0.4, Number.NaN]) {
      const result = shiftMaskEdge(mask, amount)
      expect([...result.alpha]).toEqual([...mask.alpha])
      expect(result.alpha).not.toBe(mask.alpha)
    }
    const rounded = shiftMaskEdge(singlePixelMask(5), 4.6)
    expect(countSelected(rounded)).toBe(25)
  })
})

describe('refineMask', () => {
  it('returns an equal but independent copy with no options', () => {
    const mask = singlePixelMask(6)
    const refined = refineMask(mask)
    expect([...refined.alpha]).toEqual([...mask.alpha])
    refined.alpha[0] = 200
    expect(mask.alpha[0]).toBe(0)
    expect(refined.width).toBe(6)
    expect(refined.height).toBe(6)
  })

  it('feathers an edge to intermediate alpha while leaving uniform areas opaque', () => {
    const mask: MaskImage = { width: 9, height: 9, alpha: new Uint8Array(81) }
    for (let y = 3; y <= 5; y += 1) for (let x = 3; x <= 5; x += 1) mask.alpha[y * 9 + x] = 255
    const feathered = refineMask(mask, { feather: 1 })
    expect(alphaAt(feathered, 4, 4)).toBe(255)
    for (const [x, y] of [[2, 4], [6, 4], [4, 2], [4, 6]] as const) {
      expect(alphaAt(feathered, x, y)).toBeGreaterThan(0)
      expect(alphaAt(feathered, x, y)).toBeLessThan(255)
    }
    expect(alphaAt(feathered, 0, 0)).toBe(0)
  })

  it('spreads a lone pixel into a soft 3x3 neighbourhood at feather 1', () => {
    const feathered = refineMask(singlePixelMask(9), { feather: 1 })
    expect(alphaAt(feathered, 4, 4)).toBe(28)
    expect(alphaAt(feathered, 3, 3)).toBe(28)
    expect(alphaAt(feathered, 3, 4)).toBe(28)
    expect(alphaAt(feathered, 2, 4)).toBe(0)
  })

  it('keeps a fully selected mask uniform when feathering', () => {
    const uniform = refineMask(uniformMask(6, 255), { feather: 2 })
    expect([...uniform.alpha].every(value => value === 255)).toBe(true)
  })

  it('scales final alpha by density and clears at density 0', () => {
    const mask: MaskImage = { width: 3, height: 1, alpha: Uint8Array.from([255, 128, 0]) }
    expect([...refineMask(mask, { density: 50 }).alpha]).toEqual([128, 64, 0])
    expect([...refineMask(mask, { density: 0 }).alpha]).toEqual([0, 0, 0])
    expect([...refineMask(mask, { density: 100 }).alpha]).toEqual([255, 128, 0])
  })

  it('pushes alpha away from the 50% pivot with positive contrast', () => {
    const mask: MaskImage = { width: 3, height: 1, alpha: Uint8Array.from([200, 128, 50]) }
    expect([...refineMask(mask, { contrast: 100 }).alpha]).toEqual([255, 128, 0])
    const flattened = refineMask(mask, { contrast: -100 })
    expect([...flattened.alpha].every(value => value === 128)).toBe(true)
  })

  it('applies shift before feather and density before returning', () => {
    const widened = refineMask(singlePixelMask(9), { shift: 1 })
    expect(bounds(widened)).toEqual({ x: 3, y: 3, width: 3, height: 3 })
    expect(countSelected(widened)).toBe(9)
    const narrowed = refineMask(uniformMask(7, 255), { shift: -2, density: 50 })
    expect(bounds(narrowed)).toEqual({ x: 2, y: 2, width: 3, height: 3 })
    expect([...narrowed.alpha].filter(value => value !== 0).every(value => value === 128)).toBe(true)
  })

  it('clamps out-of-range options instead of extrapolating', () => {
    const mask: MaskImage = { width: 2, height: 1, alpha: Uint8Array.from([200, 60]) }
    const clamped = refineMask(mask, { feather: -5, contrast: 400, density: 500, shift: 0.2 })
    expect([...clamped.alpha]).toEqual([255, 0])
    const flat = refineMask(mask, { contrast: Number.NEGATIVE_INFINITY, density: Number.NaN })
    expect([...flat.alpha]).toEqual([200, 60])
  })

  it('never mutates the source mask', () => {
    const mask: MaskImage = { width: 5, height: 5, alpha: Uint8Array.from({ length: 25 }, (_, i) => (i * 37) % 256) }
    const before = mask.alpha.slice()
    refineMask(mask, { feather: 2, contrast: 40, shift: 1, density: 70 })
    refineMask(mask, { shift: -1 })
    expect([...mask.alpha]).toEqual([...before])
  })

  it('returns an empty mask for an empty or degenerate input', () => {
    for (const result of [refineMask(EMPTY, { feather: 3, shift: 2 }), expandMask(EMPTY, 2), contractMask(EMPTY, 2)]) {
      expect(result.width).toBe(0)
      expect(result.height).toBe(0)
      expect(result.alpha.length).toBe(0)
    }
    const negative = refineMask({ width: -3, height: 4, alpha: new Uint8Array(9) }, { feather: 1 })
    expect(negative.width).toBe(0)
    expect(negative.alpha.length).toBe(0)
  })

  it('handles a 1x1 mask through every option', () => {
    const single: MaskImage = { width: 1, height: 1, alpha: Uint8Array.from([255]) }
    expect([...refineMask(single, { feather: 2 }).alpha]).toEqual([255])
    expect([...refineMask(single, { contrast: 100, density: 60 }).alpha]).toEqual([153])
    expect([...expandMask(single, 3).alpha]).toEqual([255])
    expect([...contractMask(single, 1).alpha]).toEqual([0])
    expect([...invertSelectionMask(single).alpha]).toEqual([0])
    expect(maskCoverage(single)).toBe(1)
  })
})

describe('invertSelectionMask', () => {
  it('mirrors every alpha level and leaves the source untouched', () => {
    const mask: MaskImage = { width: 3, height: 1, alpha: Uint8Array.from([0, 128, 255]) }
    const inverted = invertSelectionMask(mask)
    expect([...inverted.alpha]).toEqual([255, 127, 0])
    expect([...mask.alpha]).toEqual([0, 128, 255])
    expect([...invertSelectionMask(inverted).alpha]).toEqual([...mask.alpha])
  })

  it('inverts cleanly across a soft edge', () => {
    const softened = refineMask(singlePixelMask(5), { feather: 2 })
    const inverted = invertSelectionMask(softened)
    expect(maskCoverage(softened) + maskCoverage(inverted)).toBeCloseTo(1, 10)
  })
})

describe('maskCoverage', () => {
  it('reports the selected fraction of total pixels', () => {
    expect(maskCoverage({ width: 2, height: 2, alpha: Uint8Array.from([255, 0, 0, 0]) })).toBe(0.25)
    expect(maskCoverage(uniformMask(4, 0))).toBe(0)
    expect(maskCoverage(uniformMask(4, 255))).toBe(1)
    expect(maskCoverage({ width: 1, height: 2, alpha: Uint8Array.from([255, 51]) })).toBeCloseTo(0.6, 10)
  })

  it('is zero for empty and degenerate masks', () => {
    expect(maskCoverage(EMPTY)).toBe(0)
    expect(maskCoverage({ width: 0, height: 5, alpha: new Uint8Array(0) })).toBe(0)
    expect(maskCoverage({ width: Number.NaN, height: 5, alpha: new Uint8Array(5) })).toBe(0)
  })
})
