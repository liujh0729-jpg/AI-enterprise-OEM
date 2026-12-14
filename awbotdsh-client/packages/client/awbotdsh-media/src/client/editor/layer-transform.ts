/**
 * Dependency-free affine math for a future layer free-transform tool.
 * Matrices follow the Canvas 2D convention: `x' = a*x + c*y + e`,
 * `y' = b*x + d*y + f`. Nothing here touches a canvas, a DOM node, or state.
 */

/** Canvas 2D affine matrix: `x' = a*x + c*y + e`, `y' = b*x + d*y + f`. */
export interface Matrix {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

/** User-facing transform around a fixed pivot. */
export interface TransformSpec {
  centerX: number
  centerY: number
  rotationDeg: number
  scaleX: number
  scaleY: number
  flipX: boolean
  flipY: boolean
}

function translationMatrix(tx: number, ty: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty }
}

function rotationMatrix(rotationDeg: number): Matrix {
  const radians = (rotationDeg * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 }
}

function scaleMatrix(sx: number, sy: number): Matrix {
  return { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 }
}

/** The no-op matrix. */
export function identityMatrix(): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
}

/**
 * Build the matrix for `spec`: translate to the pivot, rotate, scale (a flip
 * negates its axis), then translate back, so the pivot itself stays fixed.
 */
export function composeTransform(spec: TransformSpec): Matrix {
  const scaleX = spec.flipX ? -spec.scaleX : spec.scaleX
  const scaleY = spec.flipY ? -spec.scaleY : spec.scaleY
  const aroundCenter = translationMatrix(spec.centerX, spec.centerY)
  const back = translationMatrix(-spec.centerX, -spec.centerY)
  return multiplyMatrices(
    multiplyMatrices(multiplyMatrices(aroundCenter, rotationMatrix(spec.rotationDeg)), scaleMatrix(scaleX, scaleY)),
    back,
  )
}

/** `left * right`: the returned matrix applies `right` first, then `left`. */
export function multiplyMatrices(left: Matrix, right: Matrix): Matrix {
  return {
    a: left.a * right.a + left.c * right.b,
    b: left.b * right.a + left.d * right.b,
    c: left.a * right.c + left.c * right.d,
    d: left.b * right.c + left.d * right.d,
    e: left.a * right.e + left.c * right.f + left.e,
    f: left.b * right.e + left.d * right.f + left.f,
  }
}

/** The inverse matrix, or `null` when `matrix` is singular. */
export function invertMatrix(matrix: Matrix): Matrix | null {
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c
  if (determinant === 0 || !Number.isFinite(determinant)) return null
  return {
    a: matrix.d / determinant,
    b: -matrix.b / determinant,
    c: -matrix.c / determinant,
    d: matrix.a / determinant,
    e: (matrix.c * matrix.f - matrix.d * matrix.e) / determinant,
    f: (matrix.b * matrix.e - matrix.a * matrix.f) / determinant,
  }
}

/** Map one point; the point argument is not mutated. */
export function applyMatrix(point: { x: number; y: number }, matrix: Matrix): { x: number; y: number } {
  return {
    x: matrix.a * point.x + matrix.c * point.y + matrix.e,
    y: matrix.b * point.x + matrix.d * point.y + matrix.f,
  }
}

/** Axis-aligned bounding box of the four transformed corners. */
export function transformRect(
  rect: { x: number; y: number; width: number; height: number },
  matrix: Matrix,
): { x: number; y: number; width: number; height: number } {
  const corners = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x, y: rect.y + rect.height },
    { x: rect.x + rect.width, y: rect.y + rect.height },
  ].map(corner => applyMatrix(corner, matrix))
  const xs = corners.map(corner => corner.x)
  const ys = corners.map(corner => corner.y)
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  return { x: minX, y: minY, width: Math.max(...xs) - minX, height: Math.max(...ys) - minY }
}

/** Canvas `ctx.transform(a, b, c, d, e, f)` argument order. */
export function matrixToCanvasTransform(matrix: Matrix): [number, number, number, number, number, number] {
  return [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f]
}
