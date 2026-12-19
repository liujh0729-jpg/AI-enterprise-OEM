/**
 * 归一化八点法本质矩阵、位姿分解与四解消歧。
 *
 * 输入先按内参归一化（x' = (x - cx) / f），再用 Hartley 归一化提升条件数；
 * E 强制奇异值 (σ, σ, 0)。分解用经典 S = [t]× R 构造：
 * W = [[0,-1,0],[1,0,0],[0,0,1]]，两个旋转 × 两个平移方向共四解。
 */

import type { CameraIntrinsics, CameraPose, Mat3, Vec2 } from './types.ts'
import { normalizationTransform, symmetricEigen, svd } from './homography.ts'

/** 像素坐标 → 归一化相机坐标（含内参，忽略畸变）。 */
export function normalizePixel(point: Vec2, intrinsics: CameraIntrinsics): Vec2 {
  return [(point[0] - intrinsics.cx) / intrinsics.focal, (point[1] - intrinsics.cy) / intrinsics.focal]
}

/** 由归一化点对估计 E（八点法最小二乘 + 秩 2 约束）。 */
export function estimateEssential(normalizedA: readonly Vec2[], normalizedB: readonly Vec2[]): Mat3 | undefined {
  const n = Math.min(normalizedA.length, normalizedB.length)
  if (n < 8) return undefined
  const tA = normalizationTransform(normalizedA.slice(0, n))
  const tB = normalizationTransform(normalizedB.slice(0, n))
  const rows: number[][] = []
  for (let i = 0; i < n; i += 1) {
    const a = normalizedA[i] as Vec2
    const b = normalizedB[i] as Vec2
    const x = tA[0] * a[0] + tA[1] * a[1] + tA[2]
    const y = tA[3] * a[0] + tA[4] * a[1] + tA[5]
    const u = tB[0] * b[0] + tB[1] * b[1] + tB[2]
    const v = tB[3] * b[0] + tB[4] * b[1] + tB[5]
    rows.push([u * x, u * y, u, v * x, v * y, v, x, y, 1])
  }
  const { vt } = svd(rows)
  const candidate = vt[vt.length - 1] ?? []
  const raw: Mat3 = [candidate[0] ?? 0, candidate[1] ?? 0, candidate[2] ?? 0, candidate[3] ?? 0, candidate[4] ?? 0, candidate[5] ?? 0, candidate[6] ?? 0, candidate[7] ?? 0, candidate[8] ?? 0]
  // 去归一化：E = Tᵀ F T。
  const e = new Array<number>(9).fill(0)
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      let sum = 0
      for (let k = 0; k < 3; k += 1) {
        for (let l = 0; l < 3; l += 1) {
          sum += (tB[k * 3 + row] ?? 0) * (raw[k * 3 + l] ?? 0) * (tA[l * 3 + col] ?? 0)
        }
      }
      e[row * 3 + col] = sum
    }
  }
  return enforceEssentialRank(e)
}

/** 强制奇异值 (σ, σ, 0)：E = U diag(1,1,0) Vᵀ × (σ1+σ2)/2。 */
export function enforceEssentialRank(values: readonly number[]): Mat3 | undefined {
  const symmetric = buildSymmetricFromMatrix(values)
  if (!symmetric) return undefined
  // EᵀE 的特征分解给出 V 与 σ²；E 的 U 由 E V / σ 得到。
  const eigen = symmetricEigen(symmetric)
  const sigma = (Math.sqrt(Math.max(0, eigen.values[0] ?? 0)) + Math.sqrt(Math.max(0, eigen.values[1] ?? 0))) / 2
  if (!(sigma > 1e-12)) return undefined
  const v0 = eigen.vectors[0] ?? []
  const v1 = eigen.vectors[1] ?? []
  const e: number[][] = [0, 1, 2].map(row => [values[row * 3] ?? 0, values[row * 3 + 1] ?? 0, values[row * 3 + 2] ?? 0])
  const u0 = matVec(e, v0, sigma)
  const u1 = matVec(e, v1, sigma)
  const out: number[] = []
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      // 秩 2：只保留两个非零奇异值 σ。
      out.push(sigma * ((u0[row] ?? 0) * (v0[col] ?? 0) + (u1[row] ?? 0) * (v1[col] ?? 0)))
    }
  }
  const norm = Math.hypot(out[0] ?? 0, out[1] ?? 0, out[2] ?? 0, out[3] ?? 0, out[4] ?? 0, out[5] ?? 0, out[6] ?? 0, out[7] ?? 0, out[8] ?? 0) || 1
  return out.map(value => value / norm) as unknown as Mat3
}

function buildSymmetricFromMatrix(values: readonly number[]): number[][] | undefined {
  if (values.length < 9) return undefined
  const m = [0, 1, 2].map(row => [values[row * 3] ?? 0, values[row * 3 + 1] ?? 0, values[row * 3 + 2] ?? 0])
  const mtm: number[][] = [0, 1, 2].map(i => [0, 1, 2].map(j => {
    let sum = 0
    for (let k = 0; k < 3; k += 1) sum += (m[k]?.[i] ?? 0) * (m[k]?.[j] ?? 0)
    return sum
  }))
  return mtm
}

function matVec(m: number[][], v: readonly number[], scale: number): number[] {
  return [0, 1, 2].map(row => ((m[row]?.[0] ?? 0) * (v[0] ?? 0) + (m[row]?.[1] ?? 0) * (v[1] ?? 0) + (m[row]?.[2] ?? 0) * (v[2] ?? 0)) / scale)
}

/** 极分解投影到旋转矩阵：R = U Vᵀ，若 det < 0 翻转最后一列。 */
export function projectToRotation(m: Mat3): Mat3 {
  const rows = [0, 1, 2].map(r => [m[r * 3] ?? 0, m[r * 3 + 1] ?? 0, m[r * 3 + 2] ?? 0])
  const mtm: number[][] = [0, 1, 2].map(i => [0, 1, 2].map(j => {
    let sum = 0
    for (let k = 0; k < 3; k += 1) sum += (rows[k]?.[i] ?? 0) * (rows[k]?.[j] ?? 0)
    return sum
  }))
  const eigen = symmetricEigen(mtm)
  // V 的列是特征向量；U = M V Σ⁻¹。
  const v = [0, 1, 2].map(col => [0, 1, 2].map(row => eigen.vectors[col]?.[row] ?? 0))
  const sigma = eigen.values.map(value => Math.sqrt(Math.max(0, value)))
  const u = [0, 1, 2].map(col => {
    const mv = applyMat(rows, v[col] as number[])
    const s = sigma[col] ?? 1
    return mv.map(value => (s > 1e-12 ? value / s : 0))
  })
  // R = U Vᵀ。
  const out: number[] = []
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      let sum = 0
      for (let k = 0; k < 3; k += 1) sum += (u[k]?.[row] ?? 0) * (v[k]?.[col] ?? 0)
      out.push(sum)
    }
  }
  const det = out[0]! * (out[4]! * out[8]! - out[5]! * out[7]!) - out[1]! * (out[3]! * out[8]! - out[5]! * out[6]!) + out[2]! * (out[3]! * out[7]! - out[4]! * out[6]!)
  if (det < 0) {
    out[2] = -out[2]!
    out[5] = -out[5]!
    out[8] = -out[8]!
  }
  return out as unknown as Mat3
}

/** 3×3 矩阵乘 3 向量。 */
export function applyMat(m: readonly number[][], v: readonly number[]): number[] {
  return [0, 1, 2].map(row => (m[row]?.[0] ?? 0) * (v[0] ?? 0) + (m[row]?.[1] ?? 0) * (v[1] ?? 0) + (m[row]?.[2] ?? 0) * (v[2] ?? 0))
}

/** 4×4 齐次变换取前三行转 3×4。 */
export function mat3MulVec(m: Mat3, v: readonly number[]): number[] {
  return applyMat([0, 1, 2].map(r => [m[r * 3] ?? 0, m[r * 3 + 1] ?? 0, m[r * 3 + 2] ?? 0]), v)
}

/** 平移向量转反对称矩阵。 */
export function skew(t: readonly number[]): Mat3 {
  return [0, -(t[2] ?? 0), t[1] ?? 0, t[2] ?? 0, 0, -(t[0] ?? 0), -(t[1] ?? 0), t[0] ?? 0, 0]
}

/**
 * 分解本质矩阵为四个候选位姿。
 *
 * 不用经典的 U W Vᵀ 公式：E 的两个非零奇异值相等，SVD 基底在该子空间内
 * 不唯一，W 公式会随基底漂移。这里利用 E = [t]× R 的恒等式直接解 R：
 * (I - t tᵀ) R = [t]×ᵀ E 且 Rᵀ t = ±v（v 为 E 的右零向量），
 * 因此 R = [t]×ᵀ E ± t vᵀ，再投影回 SO(3)。另一组解由扭曲对
 * (2 t tᵀ - I) R 给出（它产生的 E 只差整体符号，等价）。
 *
 * @param e 本质矩阵
 * @returns 候选 [R, t]：正负两种平移方向 × 两个旋转
 */
export function decomposeEssential(e: Mat3): { rotation: Mat3; translation: number[] }[] {
  const rows = [0, 1, 2].map(r => [e[r * 3] ?? 0, e[r * 3 + 1] ?? 0, e[r * 3 + 2] ?? 0])
  const ete: number[][] = [0, 1, 2].map(i => [0, 1, 2].map(j => {
    let sum = 0
    for (let k = 0; k < 3; k += 1) sum += (rows[k]?.[i] ?? 0) * (rows[k]?.[j] ?? 0)
    return sum
  }))
  const eigen = symmetricEigen(ete)
  // 右零向量 v：最小特征值对应的特征向量。
  const v = eigen.vectors[2] ?? [0, 0, 1]
  // 先把 E 缩放到奇异值为 1（等价于 ±[t]× R），恒等式才严格成立。
  const sigma = (Math.sqrt(Math.max(0, eigen.values[0] ?? 0)) + Math.sqrt(Math.max(0, eigen.values[1] ?? 0))) / 2
  if (!(sigma > 1e-12)) return []
  const scaledRows = rows.map(row => row.map(value => value / sigma))
  // 左零向量 t：E Eᵀ 的最小特征向量（叉积两行只会得到与 v 共线的向量）。
  const eet: number[][] = [0, 1, 2].map(i => [0, 1, 2].map(j => {
    let sum = 0
    for (let k = 0; k < 3; k += 1) sum += (scaledRows[i]?.[k] ?? 0) * (scaledRows[j]?.[k] ?? 0)
    return sum
  }))
  const t = symmetricEigen(eet).vectors[2] ?? [0, 0, 1]
  const tNorm = Math.hypot(t[0] ?? 0, t[1] ?? 0, t[2] ?? 0)
  if (tNorm < 1e-12) return []
  const tn = t.map(value => value / tNorm)
  const at = skew(tn)
  const atE = [0, 1, 2].map(r => [0, 1, 2].map(c => (at[0 * 3 + r] ?? 0) * (scaledRows[0]?.[c] ?? 0) + (at[1 * 3 + r] ?? 0) * (scaledRows[1]?.[c] ?? 0) + (at[2 * 3 + r] ?? 0) * (scaledRows[2]?.[c] ?? 0)))
  const rotations: Mat3[] = [1, -1].map(sign => {
    const m = [0, 1, 2].map(r => [0, 1, 2].map(c => (atE[r]?.[c] ?? 0) + sign * (tn[r] ?? 0) * (v[c] ?? 0)))
    return projectToRotation(m.flat() as unknown as Mat3)
  })
  // 扭曲对：H = 2 t tᵀ - I，对合且 det = -1。
  const twisted: Mat3[] = rotations.map(rotation => {
    const m = [0, 1, 2].map(r => [0, 1, 2].map(c => {
      let sum = 0
      for (let k = 0; k < 3; k += 1) sum += (2 * (tn[r] ?? 0) * (tn[k] ?? 0) - (r === k ? 1 : 0)) * (rotation[k * 3 + c] ?? 0)
      return sum
    }))
    return projectToRotation(m.flat() as unknown as Mat3)
  })
  return [...rotations, ...twisted].flatMap(rotation => [
    { rotation, translation: tn },
    { rotation, translation: tn.map(value => -value) },
  ])
}

/**
 * 四解消歧：取使最多点落在两相机前方且视差最大的解。
 *
 * @param candidates 分解得到的候选位姿
 * @param normalizedA 第一相机下的归一化点
 * @param normalizedB 第二相机下的归一化点
 * @returns 最佳位姿（第二相机相对第一相机）
 */
export function choosePose(
  candidates: readonly { rotation: Mat3; translation: number[] }[],
  normalizedA: readonly Vec2[],
  normalizedB: readonly Vec2[],
): CameraPose | undefined {
  let best: CameraPose | undefined
  let bestScore = -1
  for (const candidate of candidates) {
    let positive = 0
    let parallax = 0
    const tNorm = Math.hypot(...candidate.translation) || 1
    for (let i = 0; i < normalizedA.length; i += 1) {
      const a = normalizedA[i] as Vec2
      const b = normalizedB[i] as Vec2
      const point = triangulateMidpoint(candidate.rotation, candidate.translation, a, b)
      if (!point) continue
      const z1 = point[2] ?? 0
      const cam2 = mat3MulVec(candidate.rotation, point)
      const z2 = (cam2[2] ?? 0) + (candidate.translation[2] ?? 0)
      if (z1 > 0 && z2 > 0) {
        positive += 1
        const depth = Math.hypot(z1, z2)
        parallax += depth / tNorm
      }
    }
    const score = positive * 1000 + parallax
    if (score > bestScore) {
      bestScore = score
      best = { rotation: candidate.rotation, translation: candidate.translation as [number, number, number] }
    }
  }
  return best
}

/** 线性三角化的中点法：返回第一相机坐标系下的 3D 点。 */
export function triangulateMidpoint(rotation: Mat3, translation: readonly number[], a: Vec2, b: Vec2): number[] | undefined {
  // 第二相机中心 C2 = -Rᵀ t；射线 1 方向 d1 = (a, 1)，射线 2 方向 d2 = Rᵀ (b, 1)。
  const rt = [0, 1, 2].map(r => [0, 1, 2].map(c => rotation[c * 3 + r] ?? 0))
  const d2 = applyMat(rt, [b[0], b[1], 1])
  const c2 = applyMat(rt, [-translation[0]!, -translation[1]!, -translation[2]!])
  const d1 = [a[0], a[1], 1]
  // 最近点：min |p1 + s d1 - (c2 + u d2)|²。
  const w0 = [-c2[0]!, -c2[1]!, -c2[2]!]
  const dot = (p: number[], q: number[]): number => p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!
  const aa = dot(d1, d1)
  const bb = dot(d1, d2 as number[])
  const cc = dot(d2 as number[], d2 as number[])
  const dd = dot(d1, w0)
  const ee = dot(d2 as number[], w0)
  const denom = aa * cc - bb * bb
  if (Math.abs(denom) < 1e-12) return undefined
  const s = (bb * ee - cc * dd) / denom
  const u = (aa * ee - bb * dd) / denom
  const p1 = [s * d1[0]!, s * d1[1]!, s * d1[2]!]
  const p2 = [c2[0]! + u * d2[0]!, c2[1]! + u * d2[1]!, c2[2]! + u * d2[2]!]
  return [(p1[0]! + p2[0]!) / 2, (p1[1]! + p2[1]!) / 2, (p1[2]! + p2[2]!) / 2]
}
