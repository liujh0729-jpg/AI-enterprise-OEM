/**
 * 单应估计与共享线性代数内核。
 *
 * 本文件同时是本模块小型数值内核的归属地（线性方程、Jacobi 特征分解、
 * 基于 AᵀA 的 SVD），其他文件只复用、不各自手写一份。
 * 单应用于平面场景初始化与重投影校验；点的归一化（平移到质心、缩放到均方根距离 √2）
 * 是所有 DLT 的共同前提，保证数值稳定。
 */

import type { Mat3, Vec2 } from './types.ts'

/** 解 n×n 线性方程组（高斯消元 + 部分主元）；奇异时返回 undefined。 */
export function solveLinear(a: readonly number[][], b: readonly number[]): number[] | undefined {
  const n = b.length
  const m = a.map((row, i) => [...row, b[i] ?? 0])
  for (let col = 0; col < n; col += 1) {
    let pivot = col
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(m[row]?.[col] ?? 0) > Math.abs(m[pivot]?.[col] ?? 0)) pivot = row
    }
    const pivotValue = m[pivot]?.[col] ?? 0
    if (Math.abs(pivotValue) < 1e-12) return undefined
    if (pivot !== col) {
      const tmp = m[col]
      m[col] = m[pivot] as number[]
      m[pivot] = tmp as number[]
    }
    const pivotRow = m[col] as number[]
    for (let row = col + 1; row < n; row += 1) {
      const rowData = m[row] as number[]
      const factor = (rowData[col] ?? 0) / (pivotRow[col] ?? 1)
      if (factor === 0) continue
      for (let k = col; k <= n; k += 1) rowData[k] = (rowData[k] ?? 0) - factor * (pivotRow[k] ?? 0)
    }
  }
  const x = new Array<number>(n).fill(0)
  for (let row = n - 1; row >= 0; row -= 1) {
    const rowData = m[row] as number[]
    let sum = rowData[n] ?? 0
    for (let k = row + 1; k < n; k += 1) sum -= (rowData[k] ?? 0) * (x[k] ?? 0)
    x[row] = sum / (rowData[row] ?? 1)
  }
  return x
}

/**
 * 对称矩阵的 Jacobi 特征分解。
 *
 * @param matrix 对称方阵（只读取下三角）
 * @returns 特征值（降序）与对应特征向量（列为向量）
 */
export function symmetricEigen(matrix: readonly number[][]): { values: number[]; vectors: number[][] } {
  const n = matrix.length
  const a = matrix.map(row => [...row])
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)))
  for (let sweep = 0; sweep < 50; sweep += 1) {
    let off = 0
    for (let p = 0; p < n; p += 1) for (let q = p + 1; q < n; q += 1) off += ((a[p]?.[q] ?? 0) as number) ** 2
    if (off < 1e-24) break
    for (let p = 0; p < n; p += 1) {
      for (let q = p + 1; q < n; q += 1) {
        const apq = a[p]?.[q] ?? 0
        if (Math.abs(apq) < 1e-18) continue
        const app = a[p]?.[p] ?? 0
        const aqq = a[q]?.[q] ?? 0
        const theta = (aqq - app) / (2 * apq)
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
        const c = 1 / Math.sqrt(t * t + 1)
        const s = t * c
        for (let k = 0; k < n; k += 1) {
          const akp = a[k]?.[p] ?? 0
          const akq = a[k]?.[q] ?? 0
          ;(a[k] as number[])[p] = c * akp - s * akq
          ;(a[k] as number[])[q] = s * akp + c * akq
        }
        for (let k = 0; k < n; k += 1) {
          const apk = a[p]?.[k] ?? 0
          const aqk = a[q]?.[k] ?? 0
          ;(a[p] as number[])[k] = c * apk - s * aqk
          ;(a[q] as number[])[k] = s * apk + c * aqk
        }
        for (let k = 0; k < n; k += 1) {
          const vkp = v[k]?.[p] ?? 0
          const vkq = v[k]?.[q] ?? 0
          ;(v[k] as number[])[p] = c * vkp - s * vkq
          ;(v[k] as number[])[q] = s * vkp + c * vkq
        }
      }
    }
  }
  const pairs = Array.from({ length: n }, (_, i) => ({ value: a[i]?.[i] ?? 0, vector: v.map(row => row[i] ?? 0) }))
  pairs.sort((left, right) => right.value - left.value)
  return { values: pairs.map(pair => pair.value), vectors: pairs.map(pair => pair.vector) }
}

/**
 * 一般 m×n（m ≥ n）矩阵的薄 SVD：A = U S Vᵀ。
 *
 * 通过 AᵀA 的 Jacobi 特征分解得到 V 与奇异值，再 u_i = A v_i / s_i。
 * @param matrix 行数组
 * @returns U（m×n 列向量）、奇异值（降序）、Vᵀ（n×n）
 */
export function svd(matrix: readonly number[][]): { u: number[][]; s: number[]; vt: number[][] } {
  const m = matrix.length
  const n = m > 0 ? (matrix[0]?.length ?? 0) : 0
  const ata: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => {
      let sum = 0
      for (let k = 0; k < m; k += 1) sum += (matrix[k]?.[i] ?? 0) * (matrix[k]?.[j] ?? 0)
      return sum
    }),
  )
  const eigen = symmetricEigen(ata)
  const s = eigen.values.map(value => Math.sqrt(Math.max(0, value)))
  // V 的列是特征向量，因此 Vᵀ 的第 i 行就是第 i 个特征向量。
  const vt = eigen.vectors.map(vector => [...vector])
  const u: number[][] = s.map((sigma, col) => {
    const v = eigen.vectors[col] ?? []
    return Array.from({ length: m }, (_, row) => {
      if (sigma < 1e-12) return 0
      let sum = 0
      for (let k = 0; k < n; k += 1) sum += (matrix[row]?.[k] ?? 0) * (v[k] ?? 0)
      return sum / sigma
    })
  })
  return { u, s, vt }
}

/** 由点集计算归一化变换：质心平移到原点，平均距离缩放到 √2。 */
export function normalizationTransform(points: readonly Vec2[]): Mat3 {
  const n = points.length
  if (n === 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
  let cx = 0
  let cy = 0
  for (const point of points) {
    cx += point[0]
    cy += point[1]
  }
  cx /= n
  cy /= n
  let meanDistance = 0
  for (const point of points) meanDistance += Math.hypot(point[0] - cx, point[1] - cy)
  meanDistance /= n
  const scale = meanDistance > 1e-12 ? Math.SQRT2 / meanDistance : 1
  return [scale, 0, -scale * cx, 0, scale, -scale * cy, 0, 0, 1]
}

/** 归一化变换的逆：缩放倒数，平移回质心。 */
export function inverseNormalizationTransform(t: Mat3): Mat3 {
  const scale = t[0] || 1
  const cx = -t[2] / scale
  const cy = -t[5] / scale
  return [1 / scale, 0, cx, 0, 1 / scale, cy, 0, 0, 1]
}

/** 3×3 矩阵乘向量（齐次坐标）。 */
export function applyMat3(matrix: Mat3, point: Vec2): Vec2 {
  const w = matrix[6] * point[0] + matrix[7] * point[1] + matrix[8]
  const safe = Math.abs(w) < 1e-12 ? 1e-12 : w
  return [
    (matrix[0] * point[0] + matrix[1] * point[1] + matrix[2]) / safe,
    (matrix[3] * point[0] + matrix[4] * point[1] + matrix[5]) / safe,
  ]
}

/** 3×3 矩阵乘法。 */
export function multiplyMat3(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9).fill(0)
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      let sum = 0
      for (let k = 0; k < 3; k += 1) sum += (a[row * 3 + k] ?? 0) * (b[k * 3 + col] ?? 0)
      out[row * 3 + col] = sum
    }
  }
  return out as unknown as Mat3
}

/** 3×3 矩阵转置。 */
export function transposeMat3(a: Mat3): Mat3 {
  return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]]
}

/**
 * 四点 DLT 求单应（带 Hartley 归一化）。
 *
 * @param src 源点（至少 4 个）
 * @param dst 目标点，与 src 一一对应
 * @returns 3×3 单应，退化配置时返回 undefined
 */
export function homographyFromPoints(src: readonly Vec2[], dst: readonly Vec2[]): Mat3 | undefined {
  const n = Math.min(src.length, dst.length)
  if (n < 4) return undefined
  const tSrc = normalizationTransform(src.slice(0, n))
  const tDst = normalizationTransform(dst.slice(0, n))
  const rows: number[][] = []
  for (let i = 0; i < n; i += 1) {
    const source = src[i] as Vec2
    const target = dst[i] as Vec2
    const [x, y] = applyMat3(tSrc, source)
    const [u, v] = applyMat3(tDst, target)
    rows.push([-x, -y, -1, 0, 0, 0, u * x, u * y, u])
    rows.push([0, 0, 0, -x, -y, -1, v * x, v * y, v])
  }
  const { vt } = svd(rows)
  const h = vt[vt.length - 1] ?? []
  const normalized: Mat3 = [h[0] ?? 0, h[1] ?? 0, h[2] ?? 0, h[3] ?? 0, h[4] ?? 0, h[5] ?? 0, h[6] ?? 0, h[7] ?? 0, h[8] ?? 0]
  // 反归一化：H = T_dst⁻¹ Hn T_src。
  const denormalized = multiplyMat3(multiplyMat3(inverseNormalizationTransform(tDst), normalized), tSrc)
  const norm = Math.hypot(denormalized[6], denormalized[7], denormalized[8]) || 1
  return denormalized.map(value => value / norm) as unknown as Mat3
}

/** 单应转移误差（像素）：点经 H 映射后与目标点的距离。 */
export function transferError(h: Mat3, src: Vec2, dst: Vec2): number {
  const mapped = applyMat3(h, src)
  return Math.hypot(mapped[0] - dst[0], mapped[1] - dst[1])
}
