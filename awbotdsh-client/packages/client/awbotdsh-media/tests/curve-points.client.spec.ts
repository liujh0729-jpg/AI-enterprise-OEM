import { describe, expect, it } from 'vitest'
import {
  addCurvePoint,
  moveCurvePoint,
  nearestCurvePoint,
  normalizeCurvePoints,
  removeCurvePoint,
  withCurveEndpoints,
  type CurvePoint,
} from '../src/client/editor/curve-points.ts'

const LINEAR: CurvePoint[] = [{ x: 0, y: 0 }, { x: 255, y: 255 }]

function snapshot(points: CurvePoint[]): string {
  return JSON.stringify(points)
}

function expectUnchanged(input: CurvePoint[], before: string): void {
  expect(snapshot(input)).toBe(before)
}

describe('normalizeCurvePoints', () => {
  it('clamps, rounds, sorts, and keeps the last point of a duplicate x', () => {
    const input: CurvePoint[] = [
      { x: 300, y: -5 },
      { x: 10.6, y: 20.6 },
      { x: 10, y: 99 },
      { x: 200.5, y: 128 },
    ]
    const before = snapshot(input)
    expect(normalizeCurvePoints(input)).toEqual([
      { x: 10, y: 99 },
      { x: 11, y: 21 },
      { x: 201, y: 128 },
      { x: 255, y: 0 },
    ])
    expectUnchanged(input, before)
  })

  it('returns a new array, even for an already normalized input', () => {
    const input = [...LINEAR]
    const out = normalizeCurvePoints(input)
    expect(out).toEqual(LINEAR)
    expect(out).not.toBe(input)
    expect(out[0]).not.toBe(input[0])
  })

  it('rounds a half level upward through Math.round', () => {
    expect(normalizeCurvePoints([{ x: 0.5, y: 254.5 }])).toEqual([{ x: 1, y: 255 }])
  })
})

describe('withCurveEndpoints', () => {
  it('adds both endpoints when they are missing', () => {
    expect(withCurveEndpoints([{ x: 128, y: 200 }])).toEqual([
      { x: 0, y: 0 },
      { x: 128, y: 200 },
      { x: 255, y: 255 },
    ])
  })

  it('adds only the missing endpoint and keeps the present one', () => {
    expect(withCurveEndpoints([{ x: 0, y: 40 }])).toEqual([{ x: 0, y: 40 }, { x: 255, y: 255 }])
    expect(withCurveEndpoints([{ x: 255, y: 210 }])).toEqual([{ x: 0, y: 0 }, { x: 255, y: 210 }])
  })

  it('does not duplicate endpoints that are already present', () => {
    const input = [{ x: 255, y: 255 }, { x: 0, y: 0 }]
    expect(withCurveEndpoints(input)).toEqual(LINEAR)
  })

  it('returns both endpoints for an empty curve and does not mutate the input', () => {
    expect(withCurveEndpoints([])).toEqual(LINEAR)
    const input: CurvePoint[] = [{ x: 64, y: 32 }]
    const before = snapshot(input)
    withCurveEndpoints(input)
    expectUnchanged(input, before)
  })
})

describe('addCurvePoint', () => {
  it('inserts a new point in x order', () => {
    expect(addCurvePoint(LINEAR, 128, 200)).toEqual([
      { x: 0, y: 0 },
      { x: 128, y: 200 },
      { x: 255, y: 255 },
    ])
  })

  it('replaces the y of an existing x instead of adding a second point', () => {
    const input: CurvePoint[] = [{ x: 0, y: 0 }, { x: 128, y: 20 }, { x: 255, y: 255 }]
    const out = addCurvePoint(input, 128, 240)
    expect(out).toEqual([{ x: 0, y: 0 }, { x: 128, y: 240 }, { x: 255, y: 255 }])
    expect(out).toHaveLength(3)
    expect(input[1]?.y).toBe(20)
  })

  it('clamps the new coordinates and leaves the input untouched', () => {
    const input: CurvePoint[] = [{ x: 0, y: 0 }]
    const before = snapshot(input)
    expect(addCurvePoint(input, 400, -20)).toEqual([{ x: 0, y: 0 }, { x: 255, y: 0 }])
    expectUnchanged(input, before)
  })
})

describe('moveCurvePoint', () => {
  it('moves the indexed point without sorting the array', () => {
    const input: CurvePoint[] = [{ x: 0, y: 0 }, { x: 128, y: 128 }, { x: 255, y: 255 }]
    const before = snapshot(input)
    const out = moveCurvePoint(input, 0, 200, 40)
    expect(out).toEqual([{ x: 200, y: 40 }, { x: 128, y: 128 }, { x: 255, y: 255 }])
    expect(out[0]?.x).toBeGreaterThan(out[1]?.x ?? 0)
    expectUnchanged(input, before)
  })

  it('clamps the moved coordinates', () => {
    expect(moveCurvePoint(LINEAR, 1, -30, 600)).toEqual([{ x: 0, y: 0 }, { x: 0, y: 255 }])
  })

  it('returns an unchanged copy for an invalid index', () => {
    const input = [...LINEAR]
    for (const index of [-1, 2, 1.5, Number.NaN]) {
      const out = moveCurvePoint(input, index, 40, 60)
      expect(out).toEqual(LINEAR)
      expect(out).not.toBe(input)
    }
  })
})

describe('removeCurvePoint', () => {
  it('removes the indexed point when two distinct x values remain', () => {
    const input: CurvePoint[] = [{ x: 0, y: 0 }, { x: 128, y: 128 }, { x: 255, y: 255 }]
    const before = snapshot(input)
    expect(removeCurvePoint(input, 1)).toEqual([{ x: 0, y: 0 }, { x: 255, y: 255 }])
    expectUnchanged(input, before)
  })

  it('allows removing one of two points sharing an x', () => {
    const input: CurvePoint[] = [{ x: 0, y: 0 }, { x: 0, y: 30 }, { x: 255, y: 255 }]
    expect(removeCurvePoint(input, 0)).toEqual([{ x: 0, y: 30 }, { x: 255, y: 255 }])
  })

  it('refuses a removal that would leave fewer than two distinct x values', () => {
    const single: CurvePoint[] = [{ x: 128, y: 128 }]
    const pair: CurvePoint[] = [{ x: 0, y: 0 }, { x: 128, y: 128 }]
    for (const [input, index] of [[single, 0], [pair, 0], [pair, 1]] as const) {
      const before = snapshot(input)
      const out = removeCurvePoint(input, index)
      expect(out).toEqual(input)
      expect(out).not.toBe(input)
      expectUnchanged(input, before)
    }
  })

  it('returns an unchanged copy for an invalid index', () => {
    const input = [...LINEAR]
    for (const index of [-1, 2, 0.5]) {
      const out = removeCurvePoint(input, index)
      expect(out).toEqual(LINEAR)
      expect(out).not.toBe(input)
    }
  })
})

describe('nearestCurvePoint', () => {
  const points: CurvePoint[] = [{ x: 0, y: 0 }, { x: 128, y: 128 }, { x: 255, y: 255 }]

  it('finds the nearest point within the radius', () => {
    expect(nearestCurvePoint(points, 130, 126)).toBe(1)
    expect(nearestCurvePoint(points, 2, 1)).toBe(0)
    expect(nearestCurvePoint(points, 250, 252)).toBe(2)
  })

  it('returns -1 when no point is inside the radius', () => {
    expect(nearestCurvePoint(points, 64, 64)).toBe(-1)
    expect(nearestCurvePoint(points, 130, 126, 2)).toBe(-1)
    expect(nearestCurvePoint([], 0, 0)).toBe(-1)
  })

  it('treats the radius as inclusive on the boundary', () => {
    const horizontal: CurvePoint[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }]
    expect(nearestCurvePoint(horizontal, 8, 0, 8)).toBe(0)
    expect(nearestCurvePoint(horizontal, 8, 0, 7.99)).toBe(-1)
  })

  it('chooses the earlier index on a tie', () => {
    const horizontal: CurvePoint[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]
    expect(nearestCurvePoint(horizontal, 5, 0, 10)).toBe(0)
    expect(nearestCurvePoint(horizontal, 15, 0, 10)).toBe(1)
  })

  it('does not mutate the points', () => {
    const input = [...points]
    const before = snapshot(input)
    nearestCurvePoint(input, 130, 126)
    expectUnchanged(input, before)
  })
})
