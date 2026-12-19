/**
 * 稀疏光束法平差（Levenberg–Marquardt + Schur 补）。
 *
 * 未知量：每台相机 6 个（左乘旋转增量 + 平移），共享焦距（可选 k1/k2），每个点 3 个。
 * 法方程按「相机块 / 内参块 / 点块」分块，先消去点块（Schur 补）再解小规模的
 * 相机-内参稠密系统，最后回代点。首个相机固定以消除规范自由度（位姿与尺度）。
 * LM 只在代价下降时接受步长，因此重投影误差单调不增。
 */

import type { CameraIntrinsics, Mat3, Vec3 } from './types.ts'
import { solveLinear } from './homography.ts'
import { multiply3, rodrigues } from './pnp.ts'

/** 平差用的相机位姿（世界 → 相机）。 */
export interface BundleCamera {
  rotation: Mat3
  translation: Vec3
}

/** 一次 2D 观测：哪台相机看到哪个点，以及像素坐标。 */
export interface BundleObservation {
  readonly camera: number
  readonly point: number
  readonly x: number
  readonly y: number
}

/** 平差参数。 */
export interface BundleOptions {
  /** 最大迭代次数，默认 10。 */
  readonly iterations?: number
  /** 是否放开 k1/k2，默认 false（只放开焦距）。 */
  readonly refineDistortion?: boolean
  /** 初始阻尼，默认 1e-3。 */
  readonly damping?: number
}

/** 平差结果。 */
export interface BundleResult {
  readonly cameras: BundleCamera[]
  readonly points: Vec3[]
  readonly focal: number
  readonly k1: number
  readonly k2: number
  /** 每次观测的均方根重投影误差（像素）。 */
  readonly rms: number
  readonly iterations: number
}

const EPS_DEPTH = 1e-9

/** 单次观测的投影与雅可比。 */
interface Projected {
  readonly u: number
  readonly v: number
  readonly depth: number
  /** ∂(u,v)/∂(Xc,Yc,Zc)，各 3 项。 */
  readonly du: number[]
  readonly dv: number[]
  /** ∂(u,v)/∂(f, k1, k2)。 */
  readonly duIntr: number[]
  readonly dvIntr: number[]
}

function projectObserved(
  rotation: readonly number[],
  translation: readonly number[],
  point: Vec3,
  focal: number,
  cx: number,
  cy: number,
  k1: number,
  k2: number,
): Projected | undefined {
  const xc = [
    (rotation[0] ?? 0) * point[0] + (rotation[1] ?? 0) * point[1] + (rotation[2] ?? 0) * point[2] + (translation[0] ?? 0),
    (rotation[3] ?? 0) * point[0] + (rotation[4] ?? 0) * point[1] + (rotation[5] ?? 0) * point[2] + (translation[1] ?? 0),
    (rotation[6] ?? 0) * point[0] + (rotation[7] ?? 0) * point[1] + (rotation[8] ?? 0) * point[2] + (translation[2] ?? 0),
  ]
  const z = xc[2] ?? 0
  if (z <= EPS_DEPTH) return undefined
  const xn = (xc[0] ?? 0) / z
  const yn = (xc[1] ?? 0) / z
  const r2 = xn * xn + yn * yn
  const radial = 1 + k1 * r2 + k2 * r2 * r2
  const u = focal * xn * radial + cx
  const v = focal * yn * radial + cy
  const dRadial = 2 * (k1 + 2 * k2 * r2)
  const dudxn = focal * (radial + xn * dRadial * xn)
  const dudyn = focal * xn * dRadial * yn
  const dvdxn = focal * yn * dRadial * xn
  const dvdyn = focal * (radial + yn * dRadial * yn)
  const invZ = 1 / z
  const du = [dudxn * invZ, dudyn * invZ, -(dudxn * xn + dudyn * yn) * invZ]
  const dv = [dvdxn * invZ, dvdyn * invZ, -(dvdxn * xn + dvdyn * yn) * invZ]
  return {
    u,
    v,
    depth: z,
    du,
    dv,
    duIntr: [xn * radial, focal * xn * r2, focal * xn * r2 * r2],
    dvIntr: [yn * radial, focal * yn * r2, focal * yn * r2 * r2],
  }
}

/** 3×3 显式求逆；奇异时返回 undefined。 */
function inverse3(m: readonly number[]): number[] | undefined {
  const a = m[0] ?? 0
  const b = m[1] ?? 0
  const c = m[2] ?? 0
  const d = m[3] ?? 0
  const e = m[4] ?? 0
  const f = m[5] ?? 0
  const g = m[6] ?? 0
  const h = m[7] ?? 0
  const i = m[8] ?? 0
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  if (Math.abs(det) < 1e-14) return undefined
  const inv = 1 / det
  return [
    (e * i - f * h) * inv, (c * h - b * i) * inv, (b * f - c * e) * inv,
    (f * g - d * i) * inv, (a * i - c * g) * inv, (c * d - a * f) * inv,
    (d * h - e * g) * inv, (b * g - a * h) * inv, (a * e - b * d) * inv,
  ]
}

/** 每个点的法方程小块。 */
interface PointBlock {
  readonly v: number[]
  readonly g: number[]
  /** 与该点耦合的相机参数偏移与 3×6 的 W 块。 */
  readonly w: { readonly offset: number; readonly matrix: number[] }[]
}

/**
 * 运行稀疏光束法平差。
 *
 * @param camerasIn 初始相机位姿；第一台固定
 * @param pointsIn 初始 3D 点
 * @param observations 观测（相机下标、点下标、像素）
 * @param intrinsics 初始内参（主点固定）
 * @param options 迭代次数与是否放开畸变
 * @returns 优化后的位姿、点、内参与 RMS 误差
 */
export function bundleAdjust(
  camerasIn: readonly BundleCamera[],
  pointsIn: readonly Vec3[],
  observations: readonly BundleObservation[],
  intrinsics: CameraIntrinsics,
  options: BundleOptions = {},
): BundleResult {
  const iterations = Math.max(0, Math.floor(options.iterations ?? 10))
  const refineDistortion = options.refineDistortion ?? false
  const intrCount = refineDistortion ? 3 : 1
  const cameras: BundleCamera[] = camerasIn.map(camera => ({
    rotation: [...camera.rotation] as unknown as Mat3,
    translation: [...camera.translation] as unknown as [number, number, number],
  }))
  const points: Vec3[] = pointsIn.map(point => [point[0], point[1], point[2]])
  let focal = intrinsics.focal
  let k1 = intrinsics.k1 ?? 0
  let k2 = intrinsics.k2 ?? 0
  const cx = intrinsics.cx
  const cy = intrinsics.cy
  const cameraCount = cameras.length
  // 相机 0 固定：可变量从 1 号相机开始，每台 6 个。
  const cameraVars = Math.max(0, cameraCount - 1) * 6
  const globalCount = cameraVars + intrCount
  const intrOffset = cameraVars

  const evaluate = (): { cost: number; valid: Projected[] } => {
    let cost = 0
    const projected: Projected[] = []
    for (const observation of observations) {
      const camera = cameras[observation.camera]
      const point = points[observation.point]
      if (!camera || !point) {
        projected.push(undefined as unknown as Projected)
        continue
      }
      const result = projectObserved(camera.rotation, camera.translation, point, focal, cx, cy, k1, k2)
      projected.push(result as Projected)
      if (!result) {
        cost += 1e6
        continue
      }
      const ex = result.u - observation.x
      const ey = result.v - observation.y
      cost += ex * ex + ey * ey
    }
    return { cost, valid: projected }
  }

  let { cost, valid } = evaluate()
  let lambda = options.damping ?? 1e-3
  let used = 0
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    used = iteration + 1
    // 全局稠密块（相机 + 内参）与每点的 Schur 块。
    const u: number[][] = Array.from({ length: globalCount }, () => new Array<number>(globalCount).fill(0))
    const g = new Array<number>(globalCount).fill(0)
    const blocks: PointBlock[] = points.map(() => ({ v: new Array<number>(9).fill(0), g: new Array<number>(3).fill(0), w: [] }))

    for (let index = 0; index < observations.length; index += 1) {
      const observation = observations[index] as BundleObservation
      const camera = cameras[observation.camera]
      const point = points[observation.point]
      const proj = valid[index]
      if (!camera || !point || !proj) continue
      const residual = [proj.u - observation.x, proj.v - observation.y]
      const isVariable = observation.camera > 0
      const camOffset = isVariable ? (observation.camera - 1) * 6 : -1
      const block = blocks[observation.point]
      if (!block) continue

      // 相机雅可比：2×6。
      const jc0 = new Array<number>(6).fill(0)
      const jc1 = new Array<number>(6).fill(0)
      for (let axis = 0; axis < 3; axis += 1) {
        const xc = [
          (camera.rotation[0] ?? 0) * point[0] + (camera.rotation[1] ?? 0) * point[1] + (camera.rotation[2] ?? 0) * point[2] + camera.translation[0],
          (camera.rotation[3] ?? 0) * point[0] + (camera.rotation[4] ?? 0) * point[1] + (camera.rotation[5] ?? 0) * point[2] + camera.translation[1],
          (camera.rotation[6] ?? 0) * point[0] + (camera.rotation[7] ?? 0) * point[1] + (camera.rotation[8] ?? 0) * point[2] + camera.translation[2],
        ]
        // 左乘增量 R ← exp([ω]×) R 下 ∂Xc/∂ω = -[R X]× 的第 axis 列；
        // 平移不随旋转变化，所以用 Xc - t 而不是 Xc。
        const rx = [(xc[0] ?? 0) - camera.translation[0], (xc[1] ?? 0) - camera.translation[1], (xc[2] ?? 0) - camera.translation[2]]
        const dXc = axis === 0 ? [0, -(rx[2] ?? 0), rx[1] ?? 0] : axis === 1 ? [rx[2] ?? 0, 0, -(rx[0] ?? 0)] : [-(rx[1] ?? 0), rx[0] ?? 0, 0]
        for (let comp = 0; comp < 2; comp += 1) {
          const d = comp === 0 ? proj.du : proj.dv
          const target = comp === 0 ? jc0 : jc1
          target[axis] = (d[0] ?? 0) * (dXc[0] ?? 0) + (d[1] ?? 0) * (dXc[1] ?? 0) + (d[2] ?? 0) * (dXc[2] ?? 0)
          target[3 + axis] = d[axis] ?? 0
        }
      }
      // 点雅可比：2×3。
      const jp0 = new Array<number>(3).fill(0)
      const jp1 = new Array<number>(3).fill(0)
      for (let comp = 0; comp < 2; comp += 1) {
        const d = comp === 0 ? proj.du : proj.dv
        const target = comp === 0 ? jp0 : jp1
        for (let col = 0; col < 3; col += 1) {
          target[col] = (d[0] ?? 0) * (camera.rotation[col] ?? 0) + (d[1] ?? 0) * (camera.rotation[3 + col] ?? 0) + (d[2] ?? 0) * (camera.rotation[6 + col] ?? 0)
        }
      }
      // 内参雅可比：2×intrCount。
      const ji0 = new Array<number>(intrCount).fill(0)
      const ji1 = new Array<number>(intrCount).fill(0)
      for (let comp = 0; comp < 2; comp += 1) {
        const d = comp === 0 ? proj.duIntr : proj.dvIntr
        const target = comp === 0 ? ji0 : ji1
        for (let k = 0; k < intrCount; k += 1) target[k] = d[k] ?? 0
      }

      if (isVariable) {
        for (let r = 0; r < 6; r += 1) {
          for (let c = 0; c < 6; c += 1) {
            (u[camOffset + r] as number[])[camOffset + c] = (u[camOffset + r]?.[camOffset + c] ?? 0) + (jc0[r] ?? 0) * (jc0[c] ?? 0) + (jc1[r] ?? 0) * (jc1[c] ?? 0)
          }
          g[camOffset + r] = (g[camOffset + r] ?? 0) + (jc0[r] ?? 0) * residual[0]! + (jc1[r] ?? 0) * residual[1]!
          // 相机-内参耦合块。
          for (let k = 0; k < intrCount; k += 1) {
            (u[camOffset + r] as number[])[intrOffset + k] = (u[camOffset + r]?.[intrOffset + k] ?? 0) + (jc0[r] ?? 0) * (ji0[k] ?? 0) + (jc1[r] ?? 0) * (ji1[k] ?? 0)
          }
        }
      }
      for (let k = 0; k < intrCount; k += 1) {
        for (let l = 0; l < intrCount; l += 1) {
          (u[intrOffset + k] as number[])[intrOffset + l] = (u[intrOffset + k]?.[intrOffset + l] ?? 0) + (ji0[k] ?? 0) * (ji0[l] ?? 0) + (ji1[k] ?? 0) * (ji1[l] ?? 0)
        }
        g[intrOffset + k] = (g[intrOffset + k] ?? 0) + (ji0[k] ?? 0) * residual[0]! + (ji1[k] ?? 0) * residual[1]!
      }

      for (let r = 0; r < 3; r += 1) {
        for (let c = 0; c < 3; c += 1) {
          (block.v as number[])[r * 3 + c] = (block.v[r * 3 + c] ?? 0) + (jp0[r] ?? 0) * (jp0[c] ?? 0) + (jp1[r] ?? 0) * (jp1[c] ?? 0)
        }
        block.g[r] = (block.g[r] ?? 0) + (jp0[r] ?? 0) * residual[0]! + (jp1[r] ?? 0) * residual[1]!
      }
      if (isVariable) {
        let entry = block.w.find(item => item.offset === camOffset)
        if (!entry) {
          entry = { offset: camOffset, matrix: new Array<number>(18).fill(0) }
          block.w.push(entry)
        }
        for (let r = 0; r < 3; r += 1) {
          for (let c = 0; c < 6; c += 1) {
            entry.matrix[r * 6 + c] = (entry.matrix[r * 6 + c] ?? 0) + (jp0[r] ?? 0) * (jc0[c] ?? 0) + (jp1[r] ?? 0) * (jc1[c] ?? 0)
          }
        }
      }
    }

    // 对称化相机-内参块。
    for (let r = 0; r < cameraVars; r += 1) {
      for (let k = 0; k < intrCount; k += 1) {
        (u[intrOffset + k] as number[])[r] = u[r]?.[intrOffset + k] ?? 0
      }
    }
    // LM 阻尼：对角线加 λ·(diag + 1)。
    for (let r = 0; r < globalCount; r += 1) {
      (u[r] as number[])[r] = (u[r]?.[r] ?? 0) + lambda * ((u[r]?.[r] ?? 0) + 1)
    }

    // Schur 消去点块：S = U - Σ W V⁻¹ Wᵀ，rhs = g - Σ W V⁻¹ g_p。
    const s: number[][] = u.map(row => [...row])
    // 正规方程是 JᵀJ δ = -Jᵀr；这里 g 存的是 +Jᵀr，故右端取负。
    const rhs = g.map(value => -value)
    for (const block of blocks) {
      const damped = [...block.v]
      for (let r = 0; r < 3; r += 1) (damped as number[])[r * 3 + r] = (damped[r * 3 + r] ?? 0) + lambda * ((damped[r * 3 + r] ?? 0) + 1)
      const vinv = inverse3(damped)
      if (!vinv) continue
      const vg = [
        -((vinv[0] ?? 0) * (block.g[0] ?? 0) + (vinv[1] ?? 0) * (block.g[1] ?? 0) + (vinv[2] ?? 0) * (block.g[2] ?? 0)),
        -((vinv[3] ?? 0) * (block.g[0] ?? 0) + (vinv[4] ?? 0) * (block.g[1] ?? 0) + (vinv[5] ?? 0) * (block.g[2] ?? 0)),
        -((vinv[6] ?? 0) * (block.g[0] ?? 0) + (vinv[7] ?? 0) * (block.g[1] ?? 0) + (vinv[8] ?? 0) * (block.g[2] ?? 0)),
      ]
      for (const entryA of block.w) {
        for (let r = 0; r < 6; r += 1) {
          rhs[entryA.offset + r] = (rhs[entryA.offset + r] ?? 0) - (entryA.matrix[r] ?? 0) * (vg[0] ?? 0) - (entryA.matrix[6 + r] ?? 0) * (vg[1] ?? 0) - (entryA.matrix[12 + r] ?? 0) * (vg[2] ?? 0)
        }
        for (const entryB of block.w) {
          // Y_B = V⁻¹ W_Bᵀ（3×6）：W_A V⁻¹ W_Bᵀ = W_A Y_B。
          const y = new Array<number>(18).fill(0)
          for (let i = 0; i < 3; i += 1) {
            for (let c = 0; c < 6; c += 1) {
              y[i * 6 + c] = (vinv[i * 3] ?? 0) * (entryB.matrix[c] ?? 0) + (vinv[i * 3 + 1] ?? 0) * (entryB.matrix[6 + c] ?? 0) + (vinv[i * 3 + 2] ?? 0) * (entryB.matrix[12 + c] ?? 0)
            }
          }
          for (let r = 0; r < 6; r += 1) {
            for (let c = 0; c < 6; c += 1) {
              (s[entryA.offset + r] as number[])[entryB.offset + c] = (s[entryA.offset + r]?.[entryB.offset + c] ?? 0)
                - (entryA.matrix[r] ?? 0) * (y[0 * 6 + c] ?? 0)
                - (entryA.matrix[6 + r] ?? 0) * (y[1 * 6 + c] ?? 0)
                - (entryA.matrix[12 + r] ?? 0) * (y[2 * 6 + c] ?? 0)
            }
          }
        }
      }
    }

    const deltaGlobal = globalCount > 0 ? solveLinear(s, rhs) : []
    if (!deltaGlobal) {
      lambda *= 10
      continue
    }

    // 备份并试探更新。
    const backupCameras = cameras.map(camera => ({ rotation: [...camera.rotation] as Mat3, translation: [...camera.translation] as [number, number, number] }))
    const backupPoints = points.map(point => [point[0], point[1], point[2]] as Vec3)
    const backupFocal = focal
    const backupK1 = k1
    const backupK2 = k2
    for (let cameraIndex = 1; cameraIndex < cameraCount; cameraIndex += 1) {
      const camera = cameras[cameraIndex]
      if (!camera) continue
      const base = (cameraIndex - 1) * 6
      const omega = deltaGlobal.slice(base, base + 3)
      camera.rotation = multiply3(rodrigues(omega), camera.rotation) as unknown as Mat3
      camera.translation = [camera.translation[0] + (deltaGlobal[base + 3] ?? 0), camera.translation[1] + (deltaGlobal[base + 4] ?? 0), camera.translation[2] + (deltaGlobal[base + 5] ?? 0)]
    }
    focal = Math.max(1, focal + (deltaGlobal[intrOffset] ?? 0))
    if (refineDistortion) {
      k1 = Math.max(-0.5, Math.min(0.5, k1 + (deltaGlobal[intrOffset + 1] ?? 0)))
      k2 = Math.max(-0.5, Math.min(0.5, k2 + (deltaGlobal[intrOffset + 2] ?? 0)))
    }
    blocks.forEach((block, pointIndex) => {
      const damped = [...block.v]
      for (let r = 0; r < 3; r += 1) (damped as number[])[r * 3 + r] = (damped[r * 3 + r] ?? 0) + lambda * ((damped[r * 3 + r] ?? 0) + 1)
      const vinv = inverse3(damped)
      const point = points[pointIndex]
      if (!vinv || !point) return
      // 回代：δp = V⁻¹ (h_p - Wᵀ δc)，h_p = -g_p。
      const rhsPoint = [0, 1, 2].map(r => {
        let value = -(block.g[r] ?? 0)
        for (const entry of block.w) {
          for (let c = 0; c < 6; c += 1) value -= (entry.matrix[r * 6 + c] ?? 0) * (deltaGlobal[entry.offset + c] ?? 0)
        }
        return value
      })
      points[pointIndex] = [
        point[0] + (vinv[0] ?? 0) * rhsPoint[0]! + (vinv[1] ?? 0) * rhsPoint[1]! + (vinv[2] ?? 0) * rhsPoint[2]!,
        point[1] + (vinv[3] ?? 0) * rhsPoint[0]! + (vinv[4] ?? 0) * rhsPoint[1]! + (vinv[5] ?? 0) * rhsPoint[2]!,
        point[2] + (vinv[6] ?? 0) * rhsPoint[0]! + (vinv[7] ?? 0) * rhsPoint[1]! + (vinv[8] ?? 0) * rhsPoint[2]!,
      ]
    })

    const next = evaluate()
    if (next.cost < cost) {
      cost = next.cost
      valid = next.valid
      lambda = Math.max(1e-9, lambda / 10)
    } else {
      cameras.length = 0
      cameras.push(...backupCameras)
      points.length = 0
      points.push(...backupPoints)
      focal = backupFocal
      k1 = backupK1
      k2 = backupK2
      lambda *= 10
      const reverted = evaluate()
      cost = reverted.cost
      valid = reverted.valid
    }
  }

  const rms = Math.sqrt(cost / Math.max(1, observations.length * 2))
  return { cameras, points, focal, k1, k2, rms, iterations: used }
}
