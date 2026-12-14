import { describe, expect, it } from 'vitest'
import {
  applyMatrix,
  composeTransform,
  identityMatrix,
  invertMatrix,
  matrixToCanvasTransform,
  multiplyMatrices,
  transformRect,
  type Matrix,
  type TransformSpec,
} from '../src/client/editor/layer-transform.ts'

const KEYS = ['a', 'b', 'c', 'd', 'e', 'f'] as const

function expectMatrixClose(actual: Matrix, expected: Matrix): void {
  for (const key of KEYS) expect(actual[key], key).toBeCloseTo(expected[key], 10)
}

function spec(overrides: Partial<TransformSpec> = {}): TransformSpec {
  return {
    centerX: 0,
    centerY: 0,
    rotationDeg: 0,
    scaleX: 1,
    scaleY: 1,
    flipX: false,
    flipY: false,
    ...overrides,
  }
}

describe('identityMatrix', () => {
  it('returns the no-op matrix and maps points unchanged', () => {
    expect(identityMatrix()).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
    expect(applyMatrix({ x: 7, y: -3 }, identityMatrix())).toEqual({ x: 7, y: -3 })
  })

  it('returns a fresh object per call', () => {
    expect(identityMatrix()).not.toBe(identityMatrix())
  })
})

describe('composeTransform rotation', () => {
  it('rotates 90 degrees around the given center', () => {
    const matrix = composeTransform(spec({ centerX: 10, centerY: 20, rotationDeg: 90 }))
    // Canvas y grows downward, so a positive angle turns (1, 0) into (0, 1).
    const point = applyMatrix({ x: 11, y: 20 }, matrix)
    expect(point.x).toBeCloseTo(10, 10)
    expect(point.y).toBeCloseTo(21, 10)
    expectMatrixClose(matrix, { a: 0, b: 1, c: -1, d: 0, e: 30, f: 10 })
  })

  it('rotates 180 degrees around the given center', () => {
    const matrix = composeTransform(spec({ centerX: 10, centerY: 20, rotationDeg: 180 }))
    const point = applyMatrix({ x: 11, y: 20 }, matrix)
    expect(point.x).toBeCloseTo(9, 10)
    expect(point.y).toBeCloseTo(20, 10)
    expectMatrixClose(matrix, { a: -1, b: 0, c: 0, d: -1, e: 20, f: 40 })
  })

  it('keeps the center fixed for an arbitrary rotation', () => {
    const matrix = composeTransform(spec({ centerX: -4, centerY: 6.5, rotationDeg: 37 }))
    const point = applyMatrix({ x: -4, y: 6.5 }, matrix)
    expect(point.x).toBeCloseTo(-4, 10)
    expect(point.y).toBeCloseTo(6.5, 10)
  })
})

describe('composeTransform scale and flip', () => {
  it('scales each axis independently', () => {
    const matrix = composeTransform(spec({ scaleX: 2, scaleY: 3 }))
    expect(applyMatrix({ x: 1, y: 1 }, matrix)).toEqual({ x: 2, y: 3 })
    expectMatrixClose(matrix, { a: 2, b: 0, c: 0, d: 3, e: 0, f: 0 })
  })

  it('flips one axis by negating its scale', () => {
    expect(applyMatrix({ x: 2, y: 3 }, composeTransform(spec({ scaleX: 2, scaleY: 3, flipX: true }))))
      .toEqual({ x: -4, y: 9 })
    expect(applyMatrix({ x: 2, y: 3 }, composeTransform(spec({ scaleX: 2, scaleY: 3, flipY: true }))))
      .toEqual({ x: 4, y: -9 })
  })

  it('flips around the center, not the origin', () => {
    const matrix = composeTransform(spec({ centerX: 5, centerY: 5, flipX: true }))
    expect(applyMatrix({ x: 7, y: 5 }, matrix).x).toBeCloseTo(3, 10)
    expect(applyMatrix({ x: 5, y: 5 }, matrix).x).toBeCloseTo(5, 10)
  })
})

describe('multiplyMatrices', () => {
  it('applies the right operand first', () => {
    const translate = { a: 1, b: 0, c: 0, d: 1, e: 10, f: 0 }
    const scale = { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }
    expect(applyMatrix({ x: 1, y: 0 }, multiplyMatrices(translate, scale))).toEqual({ x: 12, y: 0 })
    expect(applyMatrix({ x: 1, y: 0 }, multiplyMatrices(scale, translate))).toEqual({ x: 22, y: 0 })
    expect(multiplyMatrices(translate, scale)).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 10, f: 0 })
    expect(multiplyMatrices(scale, translate)).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 20, f: 0 })
  })

  it('matches sequential application of rotation then translation', () => {
    const rotate = composeTransform(spec({ rotationDeg: 90 }))
    const translate = { a: 1, b: 0, c: 0, d: 1, e: 4, f: -6 }
    const combined = multiplyMatrices(translate, rotate)
    const point = { x: 3, y: 2 }
    const direct = applyMatrix(applyMatrix(point, rotate), translate)
    expect(applyMatrix(point, combined).x).toBeCloseTo(direct.x, 10)
    expect(applyMatrix(point, combined).y).toBeCloseTo(direct.y, 10)
  })

  it('leaves both operands untouched', () => {
    const left: Matrix = Object.freeze({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 })
    const right: Matrix = Object.freeze({ a: 7, b: 8, c: 9, d: 10, e: 11, f: 12 })
    multiplyMatrices(left, right)
    expect(left).toEqual({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 })
    expect(right).toEqual({ a: 7, b: 8, c: 9, d: 10, e: 11, f: 12 })
  })
})

describe('invertMatrix', () => {
  it('round-trips a composed transform', () => {
    const matrix = composeTransform(spec({
      centerX: 40,
      centerY: 30,
      rotationDeg: 30,
      scaleX: 1.5,
      scaleY: 0.75,
      flipY: true,
    }))
    const inverse = invertMatrix(matrix)
    expect(inverse).not.toBeNull()
    if (!inverse) return
    const point = { x: 52, y: 18 }
    const roundTrip = applyMatrix(applyMatrix(point, matrix), inverse)
    expect(roundTrip.x).toBeCloseTo(point.x, 10)
    expect(roundTrip.y).toBeCloseTo(point.y, 10)
    expectMatrixClose(multiplyMatrices(inverse, matrix), identityMatrix())
    expectMatrixClose(multiplyMatrices(matrix, inverse), identityMatrix())
  })

  it('inverts the identity to the identity', () => {
    const inverse = invertMatrix(identityMatrix())
    expect(inverse).not.toBeNull()
    if (!inverse) return
    expectMatrixClose(inverse, identityMatrix())
  })

  it('returns null for a singular matrix', () => {
    expect(invertMatrix({ a: 0, b: 0, c: 0, d: 0, e: 5, f: 5 })).toBeNull()
    expect(invertMatrix(composeTransform(spec({ scaleX: 0 })))).toBeNull()
    expect(invertMatrix(composeTransform(spec({ scaleY: 0, rotationDeg: 45 })))).toBeNull()
  })

  it('returns null for a non-finite determinant', () => {
    expect(invertMatrix({ a: Number.POSITIVE_INFINITY, b: 0, c: 0, d: 1, e: 0, f: 0 })).toBeNull()
  })
})

describe('transformRect', () => {
  it('swaps the bounds of a rect rotated 90 degrees around its center', () => {
    const rect = { x: 0, y: 0, width: 10, height: 20 }
    const matrix = composeTransform(spec({ centerX: 5, centerY: 10, rotationDeg: 90 }))
    const bounds = transformRect(rect, matrix)
    expect(bounds.x).toBeCloseTo(-5, 10)
    expect(bounds.y).toBeCloseTo(5, 10)
    expect(bounds.width).toBeCloseTo(20, 10)
    expect(bounds.height).toBeCloseTo(10, 10)
  })

  it('scales the bounds about an off-origin center', () => {
    const rect = { x: 1, y: 2, width: 4, height: 8 }
    const matrix = composeTransform(spec({ scaleX: 2, scaleY: 0.5 }))
    const bounds = transformRect(rect, matrix)
    expect(bounds.x).toBeCloseTo(2, 10)
    expect(bounds.y).toBeCloseTo(1, 10)
    expect(bounds.width).toBeCloseTo(8, 10)
    expect(bounds.height).toBeCloseTo(4, 10)
  })

  it('mirrors the bounds for a flipped axis', () => {
    const rect = { x: 1, y: 2, width: 4, height: 8 }
    const matrix = composeTransform(spec({ flipX: true }))
    expect(transformRect(rect, matrix)).toEqual({ x: -5, y: 2, width: 4, height: 8 })
  })

  it('keeps an unrotated rect in place under the identity', () => {
    const rect = { x: 3, y: 4, width: 5, height: 6 }
    expect(transformRect(rect, identityMatrix())).toEqual(rect)
  })
})

describe('matrixToCanvasTransform', () => {
  it('returns the arguments in ctx.transform(a, b, c, d, e, f) order', () => {
    const matrix: Matrix = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 }
    expect(matrixToCanvasTransform(matrix)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('returns the identity tuple for the identity matrix', () => {
    expect(matrixToCanvasTransform(identityMatrix())).toEqual([1, 0, 0, 1, 0, 0])
  })

  it('keeps composed values in a, b, c, d, e, f order', () => {
    const matrix = composeTransform(spec({ centerX: 10, centerY: 20, rotationDeg: 90 }))
    const [a, b, c, d, e, f] = matrixToCanvasTransform(matrix)
    expect(a).toBeCloseTo(matrix.a, 10)
    expect(b).toBeCloseTo(matrix.b, 10)
    expect(c).toBeCloseTo(matrix.c, 10)
    expect(d).toBeCloseTo(matrix.d, 10)
    expect(e).toBeCloseTo(matrix.e, 10)
    expect(f).toBeCloseTo(matrix.f, 10)
  })
})

describe('input immutability', () => {
  it('does not mutate the spec, point, rect, or matrix', () => {
    const transform = Object.freeze(spec({
      centerX: 3,
      centerY: 4,
      rotationDeg: 15,
      scaleX: 1.25,
      scaleY: 0.8,
      flipX: true,
    }))
    const point = Object.freeze({ x: 9, y: -2 })
    const rect = Object.freeze({ x: 1, y: 2, width: 30, height: 40 })
    const matrix = Object.freeze(composeTransform(transform))

    const specSnapshot = { ...transform }
    const pointSnapshot = { ...point }
    const rectSnapshot = { ...rect }
    const matrixSnapshot = { ...matrix }

    applyMatrix(point, matrix)
    transformRect(rect, matrix)
    invertMatrix(matrix)
    multiplyMatrices(matrix, identityMatrix())
    matrixToCanvasTransform(matrix)

    expect(transform).toEqual(specSnapshot)
    expect(point).toEqual(pointSnapshot)
    expect(rect).toEqual(rectSnapshot)
    expect(matrix).toEqual(matrixSnapshot)
  })
})
