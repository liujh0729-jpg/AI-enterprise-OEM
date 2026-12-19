import { describe, expect, it } from 'vitest'
import { homographyFromPoints, applyMat3, svd, solveLinear, symmetricEigen } from '../src/client/stage/tracking/homography.ts'
import {
  choosePose,
  decomposeEssential,
  estimateEssential,
  normalizePixel,
  triangulateMidpoint,
} from '../src/client/stage/tracking/essential.ts'
import { projectionMatrix, reprojectionError, triangulatePoint } from '../src/client/stage/tracking/triangulate.ts'
import { dltPose, poseFromProjection, refinePose, rodrigues, solvePnPRansac } from '../src/client/stage/tracking/pnp.ts'
import { ransac } from '../src/client/stage/tracking/ransac.ts'
import { bundleAdjust, type BundleCamera, type BundleObservation } from '../src/client/stage/tracking/bundle.ts'
import { initializeTwoView, reconstruct } from '../src/client/stage/tracking/camera-solve.ts'
import type { CameraIntrinsics, Mat3, Track, Vec2, Vec3 } from '../src/client/stage/tracking/types.ts'

const intrinsics: CameraIntrinsics = { focal: 800, cx: 320, cy: 240 }

/** 确定性伪随机数。 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/** 轴角（小角度）转旋转矩阵，复用实现里的 Rodrigues。 */
function rotationFromEuler(rx: number, ry: number, rz: number): Mat3 {
  return rodrigues([rx, ry, rz]) as unknown as Mat3
}

/** 把 3D 点用位姿投影到像素；不可见时返回 undefined。 */
function project(rotation: Mat3, translation: readonly number[], point: Vec3): Vec2 | undefined {
  const p = projectionMatrix(rotation, translation, intrinsics)
  const depth = p[2][0] * point[0] + p[2][1] * point[1] + p[2][2] * point[2] + p[2][3]
  if (depth <= 0) return undefined
  const x = p[0][0] * point[0] + p[0][1] * point[1] + p[0][2] * point[2] + p[0][3]
  const y = p[1][0] * point[0] + p[1][1] * point[1] + p[1][2] * point[2] + p[1][3]
  return [x / depth, y / depth]
}

/** 旋转矩阵之间的夹角（弧度）。 */
function rotationAngle(a: Mat3, b: Mat3): number {
  let trace = 0
  for (let r = 0; r < 3; r += 1) {
    for (let k = 0; k < 3; k += 1) trace += (a[r * 3 + k] ?? 0) * (b[r * 3 + k] ?? 0)
  }
  return Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)))
}

/** 生成合成场景：随机 3D 点 + 相机轨迹。 */
function syntheticScene(seed: number, pointCount: number): { points: Vec3[]; rotation: Mat3; translation: Vec3 } {
  const random = createRandom(seed)
  const points: Vec3[] = Array.from({ length: pointCount }, () => [
    (random() - 0.5) * 4,
    (random() - 0.5) * 3,
    6 + random() * 4,
  ])
  return { points, rotation: rotationFromEuler(0.08, -0.12, 0.03), translation: [0.8, -0.3, 0.15] }
}

describe('stage tracking: 数值内核', () => {
  it('线性方程组求解', () => {
    expect(solveLinear([[2, 1], [1, 3]], [5, 10])).toEqual([1, 3])
    expect(solveLinear([[0, 0], [0, 0]], [1, 1])).toBeUndefined()
  })

  it('对称特征分解与 SVD 重建矩阵', () => {
    const matrix = [[4, 1, 0], [1, 3, 1], [0, 1, 2]]
    const eigen = symmetricEigen(matrix)
    expect(eigen.values[0]).toBeGreaterThan(eigen.values[1]!)
    expect(eigen.values[1]).toBeGreaterThan(eigen.values[2]!)
    const a = [[1, 2, 0], [3, 1, 1], [0, 2, 4], [1, 0, 1]]
    const { u, s, vt } = svd(a)
    for (let r = 0; r < a.length; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        let sum = 0
        for (let k = 0; k < 3; k += 1) sum += (u[k]?.[r] ?? 0) * (s[k] ?? 0) * (vt[k]?.[c] ?? 0)
        expect(sum).toBeCloseTo(a[r]?.[c] ?? 0, 6)
      }
    }
  })
})

describe('stage tracking: 单应', () => {
  it('四点单应能复原已知变换', () => {
    const h: Mat3 = [1.1, 0.1, 3, -0.05, 0.95, -2, 1e-4, -2e-4, 1]
    const src: Vec2[] = [[10, 10], [80, 12], [75, 90], [5, 85]]
    const dst = src.map(point => applyMat3(h, point))
    const estimated = homographyFromPoints(src, dst)
    expect(estimated).toBeDefined()
    for (let i = 0; i < src.length; i += 1) {
      const mapped = applyMat3(estimated as Mat3, src[i] as Vec2)
      expect(mapped[0]).toBeCloseTo((dst[i] as Vec2)[0], 5)
      expect(mapped[1]).toBeCloseTo((dst[i] as Vec2)[1], 5)
    }
    // 单应只在尺度意义下唯一：按最后一元素归一后逐元素比较。
    const scale = (estimated as Mat3)[8] || 1
    for (let i = 0; i < 9; i += 1) {
      expect(((estimated as Mat3)[i] ?? 0) / scale).toBeCloseTo(h[i] ?? 0, 6)
    }
  })
})

describe('stage tracking: 本质矩阵与两视图', () => {
  it('能恢复相对位姿（角度误差阈值）', () => {
    const scene = syntheticScene(11, 60)
    const rotationA = rotationFromEuler(0, 0, 0)
    const rotationB = scene.rotation
    const translationA: number[] = [0, 0, 0]
    const translationB = scene.translation as unknown as number[]
    const pointsA: Vec2[] = []
    const pointsB: Vec2[] = []
    for (const point of scene.points) {
      const a = project(rotationA, translationA, point)
      const b = project(rotationB, translationB, point)
      if (!a || !b) continue
      pointsA.push(normalizePixel(a, intrinsics))
      pointsB.push(normalizePixel(b, intrinsics))
    }
    expect(pointsA.length).toBeGreaterThan(30)
    const e = estimateEssential(pointsA, pointsB)
    expect(e).toBeDefined()
    const candidates = decomposeEssential(e as Mat3)
    expect(candidates.length).toBeGreaterThanOrEqual(4)
    const pose = choosePose(candidates, pointsA, pointsB)
    expect(pose).toBeDefined()
    if (!pose) return
    expect(rotationAngle(pose.rotation, rotationB)).toBeLessThan(0.02)
    const direction = pose.translation as readonly number[]
    const expected = translationB.map(value => value / Math.hypot(...translationB))
    const actual = direction.map(value => value / Math.hypot(...direction))
    const cosine = expected.reduce((sum, value, i) => sum + value * (actual[i] ?? 0), 0)
    expect(Math.abs(cosine)).toBeGreaterThan(0.999)
  })

  it('中点三角化验证正深度', () => {
    const rotation = rotationFromEuler(0.05, 0.1, 0.02)
    const translation = [0.4, 0.05, 0.1]
    const point: Vec3 = [0.2, -0.1, 8]
    const p = projectionMatrix([1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0], intrinsics)
    const q = projectionMatrix(rotation, translation, intrinsics)
    const a = project([1, 0, 0, 0, 1, 0, 0, 0, 1] as unknown as Mat3, [0, 0, 0], point)!
    const b = project(rotation, translation, point)!
    expect(reprojectionError(p, point, a)).toBeLessThan(1e-6)
    expect(reprojectionError(q, point, b)).toBeLessThan(1e-6)
    const recovered = triangulatePoint([p, q], [a, b])
    expect(recovered).toBeDefined()
    expect(recovered?.[2]).toBeCloseTo(point[2], 4)
    const midpoint = triangulateMidpoint(rotation, translation, normalizePixel(a, intrinsics), normalizePixel(b, intrinsics))
    expect(midpoint?.[2]).toBeCloseTo(point[2], 2)
  })
})

describe('stage tracking: PnP', () => {
  it('加点噪声下位姿误差有界', () => {
    const random = createRandom(21)
    const rotation = rotationFromEuler(-0.06, 0.04, 0.02)
    const translation = [0.2, -0.15, 0.3]
    const objects: Vec3[] = Array.from({ length: 40 }, () => [
      (random() - 0.5) * 4,
      (random() - 0.5) * 3,
      5 + random() * 5,
    ])
    const images = objects.map(point => {
      const projected = project(rotation, translation, point)!
      return [projected[0] + (random() - 0.5) * 2, projected[1] + (random() - 0.5) * 2] as Vec2
    })
    // 混入 10% 外点。
    const corrupted = images.map((image, i) => (i % 10 === 0 ? [image[0] + 60, image[1] - 40] as Vec2 : image))
    const p = dltPose(objects, images)
    expect(p).toBeDefined()
    const direct = poseFromProjection(p as number[], intrinsics)
    expect(direct).toBeDefined()
    const refined = refinePose(direct!, objects, images, intrinsics)
    expect(rotationAngle(refined.rotation, rotation)).toBeLessThan(0.05)

    const robust = solvePnPRansac(objects, corrupted, intrinsics, 6)
    expect(robust).toBeDefined()
    if (!robust) return
    expect(rotationAngle(robust.pose.rotation, rotation)).toBeLessThan(0.05)
    expect(Math.hypot(robust.pose.translation[0] - translation[0]!, robust.pose.translation[1] - translation[1]!, robust.pose.translation[2] - translation[2]!)).toBeLessThan(0.15)
    expect(robust.inliers.length).toBeGreaterThan(30)
  })

  it('RANSAC 选出最多内点的模型', () => {
    const values = [1, 1.02, 0.99, 1.01, 1.03, 50, 80, 120]
    const result = ransac<number>(
      values.length,
      2,
      sample => ((values[sample[0]!] ?? 0) + (values[sample[1]!] ?? 0)) / 2,
      model => ({ inliers: values.map((value, i) => (Math.abs(value - model) < 0.1 ? i : -1)).filter(i => i >= 0), error: 0 }),
      { maxIterations: 50, seed: 5 },
    )
    expect(result.model).toBeCloseTo(1.01, 1)
    expect(result.inliers).toHaveLength(5)
  })
})

describe('stage tracking: 稀疏光束法平差', () => {
  it('重投影误差单调不增', () => {
    const random = createRandom(31)
    const truthCamera: BundleCamera = { rotation: rotationFromEuler(0.05, -0.03, 0.02), translation: [0.1, 0.05, 0.2] }
    const points: Vec3[] = Array.from({ length: 12 }, () => [(random() - 0.5) * 2, (random() - 0.5) * 2, 6 + random() * 2])
    const identity: BundleCamera = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] }
    const observations: BundleObservation[] = []
    points.forEach((point, pointIndex) => {
      for (const [cameraIndex, camera] of [identity, truthCamera].entries()) {
        const projected = project(camera.rotation, camera.translation, point)
        if (!projected) continue
        observations.push({ camera: cameraIndex, point: pointIndex, x: projected[0], y: projected[1] })
      }
    })
    // 用带扰动的初始值：第二台相机偏移、点加噪声。
    const initialCamera: BundleCamera = { rotation: rotationFromEuler(0.08, -0.06, 0.05), translation: [0.15, 0.1, 0.3] }
    const noisyPoints = points.map(point => [point[0] + (random() - 0.5) * 0.1, point[1] + (random() - 0.5) * 0.1, point[2] + (random() - 0.5) * 0.1] as Vec3)
    const before = bundleAdjust([identity, initialCamera], noisyPoints, observations, intrinsics, { iterations: 0 })
    const after = bundleAdjust([identity, initialCamera], noisyPoints, observations, intrinsics, { iterations: 10 })
    expect(after.rms).toBeLessThanOrEqual(before.rms + 1e-9)
    expect(after.rms).toBeLessThan(before.rms)
    expect(rotationAngle(after.cameras[1]!.rotation, truthCamera.rotation)).toBeLessThan(0.02)
  })

  it('放开畸变时参数保持有界', () => {
    const random = createRandom(41)
    const camera: BundleCamera = { rotation: rotationFromEuler(0.03, 0.02, -0.01), translation: [0.05, 0.02, 0.1] }
    const identity: BundleCamera = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] }
    const points: Vec3[] = Array.from({ length: 20 }, () => [(random() - 0.5) * 3, (random() - 0.5) * 3, 5 + random() * 3])
    const observations: BundleObservation[] = []
    points.forEach((point, pointIndex) => {
      for (const [cameraIndex, cam] of [identity, camera].entries()) {
        const projected = project(cam.rotation, cam.translation, point)
        if (!projected) continue
        observations.push({ camera: cameraIndex, point: pointIndex, x: projected[0], y: projected[1] })
      }
    })
    const result = bundleAdjust([identity, camera], points, observations, { ...intrinsics, focal: 780 }, { iterations: 5, refineDistortion: true })
    expect(result.focal).toBeGreaterThan(700)
    expect(result.focal).toBeLessThan(900)
    expect(Math.abs(result.k1)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(result.k2)).toBeLessThanOrEqual(0.5)
    expect(Number.isFinite(result.rms)).toBe(true)
  })
})

describe('stage tracking: 增量重建', () => {
  it('合成轨迹上注册全部关键帧并收敛', () => {
    const random = createRandom(17)
    const cameras = [0, 1, 2, 3].map(i => ({
      rotation: rotationFromEuler(0.02 * i, -0.03 * i, 0.01),
      translation: [0.5 * i, 0.05 * i, 0.08 * i] as Vec3,
    }))
    const points: Vec3[] = Array.from({ length: 50 }, () => [(random() - 0.5) * 4, (random() - 0.5) * 3, 5 + random() * 4])
    const tracks: Track[] = points.map((point, id) => {
      const observations = cameras.flatMap((camera, frame) => {
        const projected = project(camera.rotation, camera.translation, point)
        return projected ? [{ frame, x: projected[0], y: projected[1] }] : []
      })
      return { id, observations, misses: 0, status: 'active' as const }
    })
    const init = initializeTwoView(tracks, 0, 1, intrinsics)
    expect(init).toBeDefined()
    expect(init!.points.length).toBeGreaterThan(30)
    const result = reconstruct(tracks, { intrinsics, keyframes: [0, 1, 2, 3], maxReprojectionError: 5, bundleIterations: 5, scaleAnchor: 2 })
    expect(result.cameras.every(camera => camera.registered)).toBe(true)
    expect(result.points.length).toBeGreaterThan(30)
    expect(result.reprojectionError).toBeLessThan(0.5)
    expect(result.focal).toBeCloseTo(800, 1)
    expect(result.scaleAnchor).toBe(2)
    expect(result.keyframes).toEqual([0, 1, 2, 3])
    // 相对位姿方向应与真值一致（尺度不可观测）。
    const relative = result.cameras[3]!.translation
    const truth = cameras[3]!.translation
    const cosine = [0, 1, 2].reduce((sum, k) => sum + relative[k]! * truth[k]!, 0) / (Math.hypot(...relative) * Math.hypot(...truth))
    expect(cosine).toBeGreaterThan(0.99)
  })

  it('共享轨迹不足时初始化失败但返回稳定的空结构', () => {
    const tracks: Track[] = [{ id: 0, observations: [{ frame: 0, x: 1, y: 1 }], misses: 0, status: 'active' }]
    const result = reconstruct(tracks, { intrinsics, keyframes: [0, 1] })
    expect(result.cameras).toHaveLength(2)
    expect(result.cameras.every(camera => !camera.registered)).toBe(true)
    expect(result.points).toEqual([])
    expect(result.reprojectionError).toBe(Number.POSITIVE_INFINITY)
  })
})
