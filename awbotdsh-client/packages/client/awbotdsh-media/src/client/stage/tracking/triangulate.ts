/**
 * 多视图三角化与重投影误差。
 *
 * 用 DLT（每观测两行）解齐次 4 维方程组，SVD 最小奇异向量即 3D 点；
 * 深度为负或条件数差时判为失败，由调用方决定丢弃还是等待更多视图。
 */

import type { CameraIntrinsics, Mat34, Vec2, Vec3, Vec4 } from './types.ts'
import { svd } from './homography.ts'

/** 像素坐标 → 归一化坐标。 */
export function undistortPixel(point: Vec2, intrinsics: CameraIntrinsics): Vec2 {
  // 简化径向模型：先线性归一化，再迭代反解 k1/k2。
  let x = (point[0] - intrinsics.cx) / intrinsics.focal
  let y = (point[1] - intrinsics.cy) / intrinsics.focal
  const k1 = intrinsics.k1 ?? 0
  const k2 = intrinsics.k2 ?? 0
  if (k1 === 0 && k2 === 0) return [x, y]
  let ux = x
  let uy = y
  for (let i = 0; i < 5; i += 1) {
    const r2 = ux * ux + uy * uy
    const radial = 1 + k1 * r2 + k2 * r2 * r2
    ux = x / radial
    uy = y / radial
  }
  x = ux
  y = uy
  return [x, y]
}

/** 由位姿与内参构造 3×4 投影矩阵 P = K [R | t]。 */
export function projectionMatrix(rotation: readonly number[], translation: readonly number[], intrinsics: CameraIntrinsics): Mat34 {
  // 直接展开，避免通用矩阵乘法的临时对象：K R 的第一行 = f * R0 + cx * R2。
  const p0: Vec4 = [
    intrinsics.focal * (rotation[0] ?? 0) + intrinsics.cx * (rotation[6] ?? 0),
    intrinsics.focal * (rotation[1] ?? 0) + intrinsics.cx * (rotation[7] ?? 0),
    intrinsics.focal * (rotation[2] ?? 0) + intrinsics.cx * (rotation[8] ?? 0),
    intrinsics.focal * (translation[0] ?? 0) + intrinsics.cx * (translation[2] ?? 0),
  ]
  const p1: Vec4 = [
    intrinsics.focal * (rotation[3] ?? 0) + intrinsics.cy * (rotation[6] ?? 0),
    intrinsics.focal * (rotation[4] ?? 0) + intrinsics.cy * (rotation[7] ?? 0),
    intrinsics.focal * (rotation[5] ?? 0) + intrinsics.cy * (rotation[8] ?? 0),
    intrinsics.focal * (translation[1] ?? 0) + intrinsics.cy * (translation[2] ?? 0),
  ]
  const p2: Vec4 = [rotation[6] ?? 0, rotation[7] ?? 0, rotation[8] ?? 0, translation[2] ?? 0]
  return [p0, p1, p2]
}

/** 把 3D 点投影到像素坐标。 */
export function projectPoint(p: Mat34, point: Vec3): Vec2 | undefined {
  const x = p[0][0] * point[0] + p[0][1] * point[1] + p[0][2] * point[2] + p[0][3]
  const y = p[1][0] * point[0] + p[1][1] * point[1] + p[1][2] * point[2] + p[1][3]
  const w = p[2][0] * point[0] + p[2][1] * point[1] + p[2][2] * point[2] + p[2][3]
  if (Math.abs(w) < 1e-12) return undefined
  return [x / w, y / w]
}

/** 重投影误差（像素）；深度为负时返回 Infinity。 */
export function reprojectionError(p: Mat34, point: Vec3, observed: Vec2): number {
  const depth = p[2][0] * point[0] + p[2][1] * point[1] + p[2][2] * point[2] + p[2][3]
  if (depth <= 0) return Number.POSITIVE_INFINITY
  const projected = projectPoint(p, point)
  if (!projected) return Number.POSITIVE_INFINITY
  return Math.hypot(projected[0] - observed[0], projected[1] - observed[1])
}

/**
 * 多视图 DLT 三角化。
 *
 * @param projections 每个观测对应的 3×4 投影矩阵
 * @param observeds 像素观测，与 projections 一一对应
 * @returns 3D 点；视图不足、解退化或任一视图深度为负时返回 undefined
 */
export function triangulatePoint(projections: readonly Mat34[], observeds: readonly Vec2[]): Vec3 | undefined {
  const n = Math.min(projections.length, observeds.length)
  if (n < 2) return undefined
  const rows: number[][] = []
  for (let i = 0; i < n; i += 1) {
    const p = projections[i] as Mat34
    const o = observeds[i] as Vec2
    rows.push([
      o[0] * p[2][0] - p[0][0], o[0] * p[2][1] - p[0][1], o[0] * p[2][2] - p[0][2], o[0] * p[2][3] - p[0][3],
    ])
    rows.push([
      o[1] * p[2][0] - p[1][0], o[1] * p[2][1] - p[1][1], o[1] * p[2][2] - p[1][2], o[1] * p[2][3] - p[1][3],
    ])
  }
  const { vt } = svd(rows)
  const h = vt[vt.length - 1] ?? []
  const w = h[3] ?? 0
  if (Math.abs(w) < 1e-12) return undefined
  const point: Vec3 = [h[0]! / w, h[1]! / w, h[2]! / w]
  for (let i = 0; i < n; i += 1) {
    const p = projections[i] as Mat34
    const depth = p[2][0] * point[0] + p[2][1] * point[1] + p[2][2] * point[2] + p[2][3]
    if (depth <= 0) return undefined
  }
  return point
}

/** 三角化后所有观测的平均重投影误差；任一项无效时返回 Infinity。 */
export function triangulationError(projections: readonly Mat34[], observeds: readonly Vec2[], point: Vec3): number {
  let sum = 0
  for (let i = 0; i < Math.min(projections.length, observeds.length); i += 1) {
    const error = reprojectionError(projections[i] as Mat34, point, observeds[i] as Vec2)
    if (!Number.isFinite(error)) return Number.POSITIVE_INFINITY
    sum += error
  }
  return sum / Math.max(1, Math.min(projections.length, observeds.length))
}
