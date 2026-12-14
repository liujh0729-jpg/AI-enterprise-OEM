import { describe, expect, it } from 'vitest'
import { largestContour, magicWandMask, traceMaskContours } from '../src/client/editor/magic-wand.ts'
import type { PathPoint } from '../src/client/editor/magic-wand.ts'

type Rgba = readonly [number, number, number, number?]

function image(width: number, height: number, paint: (x: number, y: number) => Rgba): ImageData {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = paint(x, y)
      const offset = (y * width + x) * 4
      data[offset] = r
      data[offset + 1] = g
      data[offset + 2] = b
      data[offset + 3] = a
    }
  }
  return { width, height, data } as unknown as ImageData
}

function selectedCount(alpha: Uint8Array): number {
  let count = 0
  for (const value of alpha) {
    if (value !== 0) count += 1
  }
  return count
}

function polygonArea(points: PathPoint[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    if (!a || !b) continue
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum / 2)
}

function cornerKeys(points: PathPoint[]): string[] {
  return points.map(p => `${p.x},${p.y}`).sort()
}

const RED: Rgba = [255, 0, 0, 255]
const BLUE: Rgba = [0, 0, 255, 255]

describe('magicWandMask', () => {
  it('flood-fills only the region reachable from the seed', () => {
    const img = image(5, 3, x => (x === 2 ? BLUE : RED))
    const mask = magicWandMask(img, 0, 1, 0, true)

    expect(selectedCount(mask.alpha)).toBe(6)
    expect(mask.bounds).toEqual({ x: 0, y: 0, width: 2, height: 3 })
  })

  it('selects separated islands when contiguous is false', () => {
    const img = image(5, 3, x => (x === 2 ? BLUE : RED))
    const mask = magicWandMask(img, 0, 1, 0, false)

    expect(selectedCount(mask.alpha)).toBe(12)
    expect(mask.bounds).toEqual({ x: 0, y: 0, width: 5, height: 3 })
  })

  it('excludes colors beyond the tolerance distance', () => {
    const img = image(3, 1, x => ([[100, 0, 0], [105, 0, 0], [130, 0, 0]] as const)[x]!)

    expect(selectedCount(magicWandMask(img, 0, 0, 5, true).alpha)).toBe(2)
    expect(selectedCount(magicWandMask(img, 0, 0, 4, true).alpha)).toBe(1)
  })

  it('compares flood-filled pixels against the seed color, not their neighbours', () => {
    const img = image(6, 1, x => [x * 10, 0, 0, 255])
    const mask = magicWandMask(img, 0, 0, 10, true)

    expect(selectedCount(mask.alpha)).toBe(2)
  })

  it('returns an all-zero mask for a seed outside the image', () => {
    const img = image(4, 4, () => RED)
    const outside = magicWandMask(img, -1, 0, 0, true)
    const bottom = magicWandMask(img, 0, 4, 0, false)

    expect(outside.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(selectedCount(outside.alpha)).toBe(0)
    expect(bottom.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })

  it('reports the bounding box of the selected pixels', () => {
    const img = image(6, 6, (x, y) =>
      x >= 2 && x <= 4 && y >= 1 && y <= 3 ? RED : BLUE)
    const mask = magicWandMask(img, 3, 2, 0, true)

    expect(mask.bounds).toEqual({ x: 2, y: 1, width: 3, height: 3 })
    expect(selectedCount(mask.alpha)).toBe(9)
  })

  it('never selects transparent pixels and rejects a transparent seed', () => {
    const img = image(3, 3, x => (x === 1 ? [255, 0, 0, 0] : RED))
    const mask = magicWandMask(img, 0, 0, 255, false)
    const empty = magicWandMask(img, 1, 0, 255, true)

    expect(selectedCount(mask.alpha)).toBe(6)
    expect(mask.bounds).toEqual({ x: 0, y: 0, width: 3, height: 3 })
    expect(selectedCount(empty.alpha)).toBe(0)
    expect(empty.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})

describe('traceMaskContours', () => {
  it('traces a filled square as one simplified closed ring', () => {
    const img = image(10, 10, (x, y) =>
      x >= 2 && x <= 4 && y >= 2 && y <= 4 ? RED : BLUE)
    const mask = magicWandMask(img, 3, 3, 0, true)
    const contours = traceMaskContours(mask.alpha, mask.width, mask.height)

    expect(contours).toHaveLength(1)
    const contour = contours[0]
    expect(contour).toBeDefined()
    if (!contour) return
    expect(contour).toHaveLength(4)
    expect(cornerKeys(contour)).toEqual(['2,2', '2,5', '5,2', '5,5'])
    expect(polygonArea(contour)).toBeCloseTo(9, 10)
  })

  it('keeps diagonally touching pixels as two 4-connected components', () => {
    const img = image(2, 2, (x, y) => (x === y ? RED : BLUE))
    const mask = magicWandMask(img, 0, 0, 0, false)
    const contours = traceMaskContours(mask.alpha, mask.width, mask.height)

    expect(contours).toHaveLength(2)
    for (const contour of contours) {
      expect(polygonArea(contour)).toBeCloseTo(1, 10)
    }
  })

  it('emits only the outer boundary of a ring-shaped component', () => {
    const img = image(5, 5, (x, y) => (x === 2 && y === 2 ? BLUE : RED))
    const mask = magicWandMask(img, 0, 0, 0, true)
    const contours = traceMaskContours(mask.alpha, mask.width, mask.height)

    expect(contours).toHaveLength(1)
    const contour = contours[0]
    expect(contour).toBeDefined()
    if (!contour) return
    expect(polygonArea(contour)).toBeCloseTo(25, 10)
  })

  it('traces a concave region with an area equal to its pixel count', () => {
    const img = image(6, 6, (x, y) => (x <= 2 && y <= 4) || (x <= 4 && y <= 1) ? RED : BLUE)
    const mask = magicWandMask(img, 0, 0, 0, true)
    const contours = traceMaskContours(mask.alpha, mask.width, mask.height)

    expect(contours).toHaveLength(1)
    const contour = contours[0]
    expect(contour).toBeDefined()
    if (!contour) return
    expect(polygonArea(contour)).toBeCloseTo(selectedCount(mask.alpha), 10)
    expect(polygonArea(contour)).toBeCloseTo(19, 10)
  })

  it('returns no contours for an empty mask', () => {
    const width = 4
    const height = 4
    expect(traceMaskContours(new Uint8Array(width * height), width, height)).toEqual([])
  })
})

describe('largestContour', () => {
  it('picks the polygon with the largest area', () => {
    const img = image(12, 6, (x, y) => {
      const small = x <= 1 && y <= 1
      const large = x >= 5 && x <= 8 && y >= 1 && y <= 4
      return small || large ? RED : BLUE
    })
    const mask = magicWandMask(img, 0, 0, 0, false)
    const contours = traceMaskContours(mask.alpha, mask.width, mask.height)

    expect(contours).toHaveLength(2)
    const largest = largestContour(contours)
    expect(largest).not.toBeNull()
    if (!largest) return
    expect(polygonArea(largest)).toBeCloseTo(16, 10)
    expect(cornerKeys(largest)).toEqual(['5,1', '5,5', '9,1', '9,5'])
  })

  it('returns null when there is no polygon', () => {
    expect(largestContour([])).toBeNull()
    const img = image(4, 4, () => RED)
    const mask = magicWandMask(img, -1, -1, 0, true)
    expect(largestContour(traceMaskContours(mask.alpha, mask.width, mask.height))).toBeNull()
  })
})
