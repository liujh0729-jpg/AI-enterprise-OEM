/**
 * PnP：已知 3D 点与像素观测求相机位姿。
 *
 * 主路径是 DLT（直接线性变换），再用位姿精化（Gauss-Newton）收敛；
 * 用 RANSAC 包住以抵抗错误轨迹。EPnP 需要控制点与复杂初始化，
 * 这里以 DLT + 精化达到同等目的，接口保持不变。
 */

import type { CameraIntrinsics, CameraPose, Mat3, Vec2, Vec3 } from './types.ts'
import { svd } from './homography.ts'
import { projectToRotation } from './essential.ts'
import { ransac } from './ransac.ts'
import { projectionMatrix, reprojectionError } from './triangulate.ts'

/** DLT 求 3×4 投影矩阵：P = [p00..p23]。 */
export function dltPose(objects: readonly Vec3[], images: readonly Vec2[]): number[] | undefined {
  const n = Math.min(objects.length, images.length)
  if (n < 6) return undefined
  const rows: number[][] = []
  for (let i = 0; i < n; i += 1) {
    const [x, y, z] = objects[i] as Vec3
    const [u, v] = images[i] as Vec2
    rows.push([x, y, z, 1, 0, 0, 0, 0, -u * x, -u * y, -u * z, -u])
    rows.push([0, 0, 0, 0, x, y, z, 1, -v * x, -v * y, -v * z, -v])
  }
  const { vt } = svd(rows)
  const p = vt[vt.length - 1]
  if (!p) return undefined
  const norm = Math.hypot(p[8] ?? 0, p[9] ?? 0, p[10] ?? 0) || 1
  return p.map(value => value / norm)
}

/** 从 3×4 投影矩阵与内参反解 [R|t]：M = K⁻¹ P，再极分解取旋转。 */
export function poseFromProjection(p: readonly number[], intrinsics: CameraIntrinsics): CameraPose | undefined {
  // 显式展开 M 的旋转部分：M_rot = K⁻¹ P_rot，K⁻¹ = [[1/f, 0, -cx/f], [0, 1/f, -cy/f], [0, 0, 1]]。
  const r0 = [0, 1, 2].map(c => ((p[c] ?? 0) - intrinsics.cx * (p[8 + c] ?? 0)) / intrinsics.focal)
  const r1 = [0, 1, 2].map(c => ((p[4 + c] ?? 0) - intrinsics.cy * (p[8 + c] ?? 0)) / intrinsics.focal)
  const r2 = [0, 1, 2].map(c => p[8 + c] ?? 0)
  const m = [r0, r1, r2]
  let det = m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) - m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) + m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!)
  if (Math.abs(det) < 1e-12) return undefined
  const sign = det < 0 ? -1 : 1
  const rotation = projectToRotation([...r0, ...r1, ...r2].map(value => value * sign) as unknown as Mat3)
  const tRaw = [
    ((p[3] ?? 0) - intrinsics.cx * (p[11] ?? 0)) / intrinsics.focal,
    ((p[7] ?? 0) - intrinsics.cy * (p[11] ?? 0)) / intrinsics.focal,
    p[11] ?? 0,
  ]
  const scale = sign / (Math.hypot(r2[0]!, r2[1]!, r2[2]!) || 1)
  const translation: [number, number, number] = [tRaw[0]! * scale, tRaw[1]! * scale, tRaw[2]! * scale]
  return { rotation, translation }
}

/** 位姿精化：Gauss-Newton 最小化重投影误差（只优化旋转与平移）。 */
export function refinePose(
  pose: CameraPose,
  objects: readonly Vec3[],
  images: readonly Vec2[],
  intrinsics: CameraIntrinsics,
  iterations = 5,
): CameraPose {
  let rotation = [...pose.rotation] as number[]
  let translation = [...pose.translation] as number[]
  const n = Math.min(objects.length, images.length)
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const normal: number[][] = Array.from({ length: 6 }, () => new Array<number>(6).fill(0))
    const gradient = new Array<number>(6).fill(0)
    for (let i = 0; i < n; i += 1) {
      const object = objects[i] as Vec3
      const observed = images[i] as Vec2
      const projected = project(rotation, translation, intrinsics, object)
      if (!projected) continue
      const residual = [projected[0] - observed[0], projected[1] - observed[1]]
      const jacobian = jacobianOf(rotation, translation, intrinsics, object)
      if (!jacobian) continue
      for (let r = 0; r < 6; r += 1) {
        gradient[r] = (gradient[r] ?? 0) + (jacobian[0][r]! * residual[0]! + jacobian[1][r]! * residual[1]!)
        for (let c = 0; c < 6; c += 1) {
          ;(normal[r] as number[])[c] = (normal[r]?.[c] ?? 0) + (jacobian[0][r] ?? 0) * (jacobian[0][c] ?? 0) + (jacobian[1][r] ?? 0) * (jacobian[1][c] ?? 0)
        }
      }
    }
    // 阻尼保证可解。
    for (let r = 0; r < 6; r += 1) (normal[r] as number[])[r] = (normal[r]?.[r] ?? 0) + 1e-9
    const delta = solve6(normal, gradient.map(value => -value))
    if (!delta) break
    // 小角度更新：R ← (I + [δω]×) R，t ← t + δt。
    const omega = delta.slice(0, 3)
    const updated = multiply3(rodrigues(omega), rotation)
    rotation = updated
    translation = translation.map((value, index) => value + (delta[3 + index] ?? 0))
    const step = Math.hypot(...delta)
    if (step < 1e-10) break
  }
  const rotationOut = projectToRotation(rotation as unknown as Mat3)
  return { rotation: rotationOut, translation: translation as [number, number, number] }
}

function project(rotation: readonly number[], translation: readonly number[], intrinsics: CameraIntrinsics, point: Vec3): Vec2 | undefined {
  const pc = [0, 1, 2].map(r => (rotation[r * 3] ?? 0) * point[0] + (rotation[r * 3 + 1] ?? 0) * point[1] + (rotation[r * 3 + 2] ?? 0) * point[2] + (translation[r] ?? 0))
  const z = pc[2] ?? 0
  if (z <= 1e-9) return undefined
  return [((pc[0] ?? 0) / z) * intrinsics.focal + intrinsics.cx, ((pc[1] ?? 0) / z) * intrinsics.focal + intrinsics.cy]
}

function jacobianOf(rotation: readonly number[], translation: readonly number[], intrinsics: CameraIntrinsics, point: Vec3): [number[], number[]] | undefined {
  const pc = [0, 1, 2].map(r => (rotation[r * 3] ?? 0) * point[0] + (rotation[r * 3 + 1] ?? 0) * point[1] + (rotation[r * 3 + 2] ?? 0) * point[2] + (translation[r] ?? 0))
  const z = pc[2] ?? 0
  if (z <= 1e-9) return undefined
  const x = (pc[0] ?? 0) / z
  const y = (pc[1] ?? 0) / z
  const f = intrinsics.focal
  // 投影对相机坐标的导数。
  const dpx = [f / z, 0, (-f * x) / z]
  const dpy = [0, f / z, (-f * y) / z]
  // 相机坐标对 (ω, t) 的导数：∂(R X)/∂ω = -[R X]×，∂/∂t = I。
  // R X（旋转部分），平移不随旋转变化。
  const rx = [0, 1, 2].map(r => (rotation[r * 3] ?? 0) * point[0] + (rotation[r * 3 + 1] ?? 0) * point[1] + (rotation[r * 3 + 2] ?? 0) * point[2])
  // 左乘增量 R ← exp([ω]×) R 下 dXc/dω_axis = e_axis × (R X)。
  const dXc = [
    [0, -(rx[2] ?? 0), rx[1] ?? 0],
    [rx[2] ?? 0, 0, -(rx[0] ?? 0)],
    [-(rx[1] ?? 0), rx[0] ?? 0, 0],
  ]
  const combine = (d: number[]): number[] => {
    const out = new Array<number>(6).fill(0)
    for (let axis = 0; axis < 3; axis += 1) {
      // ∂(u,v)/∂ω_axis = Σ_k ∂(u,v)/∂Xc_k · ∂Xc_k/∂ω_axis。
      out[axis] = d[0]! * (dXc[axis]?.[0] ?? 0) + d[1]! * (dXc[axis]?.[1] ?? 0) + d[2]! * (dXc[axis]?.[2] ?? 0)
      out[3 + axis] = d[axis]!
    }
    return out
  }
  return [combine(dpx), combine(dpy)]
}

function solve6(a: number[][], b: number[]): number[] | undefined {
  const m = a.map((row, i) => [...row, b[i] ?? 0])
  for (let col = 0; col < 6; col += 1) {
    let pivot = col
    for (let row = col + 1; row < 6; row += 1) if (Math.abs(m[row]?.[col] ?? 0) > Math.abs(m[pivot]?.[col] ?? 0)) pivot = row
    if (Math.abs(m[pivot]?.[col] ?? 0) < 1e-14) return undefined
    if (pivot !== col) [m[col], m[pivot]] = [m[pivot] as number[], m[col] as number[]]
    for (let row = col + 1; row < 6; row += 1) {
      const factor = (m[row]?.[col] ?? 0) / (m[col]?.[col] ?? 1)
      for (let k = col; k <= 6; k += 1) (m[row] as number[])[k] = (m[row]?.[k] ?? 0) - factor * (m[col]?.[k] ?? 0)
    }
  }
  const x = new Array<number>(6).fill(0)
  for (let row = 5; row >= 0; row -= 1) {
    let sum = m[row]?.[6] ?? 0
    for (let k = row + 1; k < 6; k += 1) sum -= (m[row]?.[k] ?? 0) * (x[k] ?? 0)
    x[row] = sum / (m[row]?.[row] ?? 1)
  }
  return x
}

/** Rodrigues 公式：旋转向量 → 3×3 旋转矩阵。 */
export function rodrigues(omega: readonly number[]): number[] {
  const theta = Math.hypot(omega[0] ?? 0, omega[1] ?? 0, omega[2] ?? 0)
  if (theta < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
  const k = omega.map(value => value / theta)
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  const v = 1 - c
  return [
    c + k[0]! * k[0]! * v, k[0]! * k[1]! * v - k[2]! * s, k[0]! * k[2]! * v + k[1]! * s,
    k[1]! * k[0]! * v + k[2]! * s, c + k[1]! * k[1]! * v, k[1]! * k[2]! * v - k[0]! * s,
    k[2]! * k[0]! * v - k[1]! * s, k[2]! * k[1]! * v + k[0]! * s, c + k[2]! * k[2]! * v,
  ]
}

/** 3×3 矩阵乘法（行主序）。 */
export function multiply3(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(9).fill(0)
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      let sum = 0
      for (let k = 0; k < 3; k += 1) sum += (a[r * 3 + k] ?? 0) * (b[k * 3 + c] ?? 0)
      out[r * 3 + c] = sum
    }
  }
  return out
}

/**
 * 带 RANSAC 的 PnP。
 *
 * @param objects 3D 点
 * @param images 对应像素
 * @param intrinsics 内参
 * @param threshold 重投影内点阈值（像素），默认 4
 * @returns 位姿与内点索引；点数不足或全退化时返回 undefined
 */
export function solvePnPRansac(
  objects: readonly Vec3[],
  images: readonly Vec2[],
  intrinsics: CameraIntrinsics,
  threshold = 4,
): { pose: CameraPose; inliers: number[] } | undefined {
  const n = Math.min(objects.length, images.length)
  if (n < 6) return undefined
  const result = ransac<CameraPose>(
    n,
    6,
    sample => {
      const p = dltPose(sample.map(i => objects[i] as Vec3), sample.map(i => images[i] as Vec2))
      if (!p) return undefined
      return poseFromProjection(p, intrinsics)
    },
    pose => {
      const p = projectionMatrix(pose.rotation, pose.translation, intrinsics)
      const inliers: number[] = []
      let error = 0
      for (let i = 0; i < n; i += 1) {
        const e = reprojectionError(p, objects[i] as Vec3, images[i] as Vec2)
        if (e <= threshold) {
          inliers.push(i)
          error += e
        }
      }
      return { inliers, error }
    },
    { threshold, seed: 7 },
  )
  if (!result.model) return undefined
  const refined = refinePose(result.model, result.inliers.map(i => objects[i] as Vec3), result.inliers.map(i => images[i] as Vec2), intrinsics)
  return { pose: refined, inliers: result.inliers }
}
