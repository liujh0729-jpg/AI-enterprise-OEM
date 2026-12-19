/**
 * 关键帧选择与增量式重建编排。
 *
 * 两视图初始化：共享轨迹在两帧的观测 → 归一化坐标 → RANSAC 本质矩阵 →
 * 分解并消歧 → 三角化。增量阶段：新关键帧用 PnP 注册，新点三角化并筛除
 * 高重投影误差，最后交给稀疏光束法平差统一收敛。
 */

import type { CameraIntrinsics, CameraPose, FrameCamera, Mat3, ReconstructionResult, SparsePoint, Track, Vec2, Vec3 } from './types.ts'
import { estimateEssential, choosePose, decomposeEssential, normalizePixel } from './essential.ts'
import { ransac } from './ransac.ts'
import { projectionMatrix, reprojectionError, triangulatePoint } from './triangulate.ts'
import { solvePnPRansac } from './pnp.ts'
import { bundleAdjust, type BundleObservation } from './bundle.ts'

/** 关键帧选择参数。 */
export interface KeyframeOptions {
  /** 与当前关键帧的最小轨迹重叠率（0..1），默认 0.6。 */
  readonly minOverlap?: number
  /** 距离上一关键帧的最小间隔，默认 1。 */
  readonly minGap?: number
}

/** 轨迹重叠率：两帧共同观测的轨迹数 / 两帧轨迹数较小者。 */
export function trackOverlap(tracks: readonly Track[], frameA: number, frameB: number): number {
  let seenA = 0
  let seenB = 0
  let shared = 0
  for (const track of tracks) {
    const a = track.observations.some(o => o.frame === frameA)
    const b = track.observations.some(o => o.frame === frameB)
    if (a) seenA += 1
    if (b) seenB += 1
    if (a && b) shared += 1
  }
  if (seenA === 0 || seenB === 0) return 0
  return shared / Math.min(seenA, seenB)
}

/**
 * 选择下一个关键帧：从候选帧里取重叠率达标且最靠前的一帧。
 *
 * @param tracks 当前轨迹集合
 * @param frames 候选帧号（升序）
 * @param currentFrame 当前关键帧号
 * @param options 重叠率阈值与最小间隔
 * @returns 选中的帧号；没有达标候选时返回 undefined
 */
export function selectKeyframe(tracks: readonly Track[], frames: readonly number[], currentFrame: number, options: KeyframeOptions = {}): number | undefined {
  const minOverlap = options.minOverlap ?? 0.6
  const minGap = Math.max(1, options.minGap ?? 1)
  for (const frame of frames) {
    if (frame - currentFrame < minGap) continue
    if (trackOverlap(tracks, currentFrame, frame) >= minOverlap) return frame
  }
  return undefined
}

/** 两视图初始化的输出。 */
export interface TwoViewResult {
  readonly pose: CameraPose
  readonly inliers: number[]
  readonly points: Vec3[]
  readonly pointTrackIds: number[]
}

/**
 * 两视图初始化：共享轨迹 → RANSAC 本质矩阵 → 位姿 → 三角化。
 *
 * @param tracks 轨迹
 * @param frameA 第一帧
 * @param frameB 第二帧
 * @param intrinsics 内参
 * @param threshold 极线距离阈值（归一化坐标），默认 0.002
 * @returns 相对位姿与三角化的点；共享轨迹不足 8 条时返回 undefined
 */
export function initializeTwoView(
  tracks: readonly Track[],
  frameA: number,
  frameB: number,
  intrinsics: CameraIntrinsics,
  threshold = 0.002,
): TwoViewResult | undefined {
  const shared = tracks.filter(track => track.observations.some(o => o.frame === frameA) && track.observations.some(o => o.frame === frameB))
  if (shared.length < 8) return undefined
  const pointsA: Vec2[] = shared.map(track => normalizePixel(observationOf(track, frameA) as Vec2, intrinsics))
  const pointsB: Vec2[] = shared.map(track => normalizePixel(observationOf(track, frameB) as Vec2, intrinsics))
  const result = ransac<Mat3>(
    shared.length,
    8,
    sample => estimateEssential(sample.map(i => pointsA[i] as Vec2), sample.map(i => pointsB[i] as Vec2)),
    model => {
      const inliers: number[] = []
      let error = 0
      for (let i = 0; i < shared.length; i += 1) {
        const distance = sampsonDistance(model, pointsA[i] as Vec2, pointsB[i] as Vec2)
        if (distance <= threshold) {
          inliers.push(i)
          error += distance
        }
      }
      return { inliers, error }
    },
    { seed: 3 },
  )
  if (!result.model) return undefined
  const inlierA = result.inliers.map(i => pointsA[i] as Vec2)
  const inlierB = result.inliers.map(i => pointsB[i] as Vec2)
  const pose = choosePose(decomposeEssential(result.model), inlierA, inlierB)
  if (!pose) return undefined
  const p1 = projectionMatrix([1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0], intrinsics)
  const p2 = projectionMatrix(pose.rotation, pose.translation, intrinsics)
  const points: Vec3[] = []
  const pointTrackIds: number[] = []
  result.inliers.forEach(index => {
    const track = shared[index]
    if (!track) return
    const a = observationOf(track, frameA)
    const b = observationOf(track, frameB)
    if (!a || !b) return
    const point = triangulatePoint([p1, p2], [a, b])
    if (!point) return
    points.push(point)
    pointTrackIds.push(track.id)
  })
  return { pose, inliers: result.inliers, points, pointTrackIds }
}

/** 极线距离（Sampson 近似），输入归一化坐标。 */
export function sampsonDistance(e: Mat3, a: Vec2, b: Vec2): number {
  const ex = e[0] * a[0] + e[1] * a[1] + e[2]
  const ey = e[3] * a[0] + e[4] * a[1] + e[5]
  const ez = e[6] * a[0] + e[7] * a[1] + e[8]
  const numerator = b[0] * ex + b[1] * ey + ez
  const denominator = Math.hypot(ex, ey, b[0] * e[6] + b[1] * e[7], b[0] * e[3] + b[1] * e[4])
  return Math.abs(numerator) / (denominator || 1)
}

function observationOf(track: Track, frame: number): Vec2 | undefined {
  const hit = track.observations.find(item => item.frame === frame)
  return hit ? [hit.x, hit.y] : undefined
}

/** 增量重建参数。 */
export interface ReconstructOptions {
  readonly intrinsics: CameraIntrinsics
  /** 关键帧序列（升序）。 */
  readonly keyframes: readonly number[]
  /** 新点允许的最大重投影误差（像素），默认 3。 */
  readonly maxReprojectionError?: number
  /** 每轮平差的迭代次数，默认 5。 */
  readonly bundleIterations?: number
  /** 尺度锚点，默认 1。 */
  readonly scaleAnchor?: number
  /** 镜头区间，由硬切检测给出。 */
  readonly segments?: readonly { start: number; end: number }[]
}

/**
 * 增量式稀疏重建。
 *
 * @param tracks 轨迹
 * @param options 内参、关键帧序列与过滤阈值
 * @returns 逐帧相机、点云、焦距与重投影误差；初始化失败时各帧未注册
 */
export function reconstruct(tracks: readonly Track[], options: ReconstructOptions): ReconstructionResult {
  const maxError = options.maxReprojectionError ?? 3
  const bundleIterations = options.bundleIterations ?? 5
  const frames = [...new Set(options.keyframes)].sort((a, b) => a - b)
  const intrinsics = options.intrinsics
  const cameras: FrameCamera[] = frames.map(frame => ({
    frame,
    rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    translation: [0, 0, 0],
    focal: intrinsics.focal,
    k1: intrinsics.k1 ?? 0,
    k2: intrinsics.k2 ?? 0,
    registered: false,
    reprojectionError: Number.POSITIVE_INFINITY,
  }))
  const empty: ReconstructionResult = {
    cameras,
    points: [],
    focal: intrinsics.focal,
    reprojectionError: Number.POSITIVE_INFINITY,
    scaleAnchor: options.scaleAnchor ?? 1,
    keyframes: frames,
    segments: [...(options.segments ?? [])],
  }
  const first = frames[0]
  const second = frames[1]
  if (first === undefined || second === undefined) return empty
  const init = initializeTwoView(tracks, first, second, intrinsics)
  if (!init) return empty

  const cameraList = [{ rotation: identity(), translation: [0, 0, 0] as Vec3 }]
  const pointEntries: { trackId: number; xyz: Vec3 }[] = init.pointTrackIds.map((trackId, i) => ({ trackId, xyz: init.points[i] as Vec3 }))
  cameras[0] = { ...cameras[0] as FrameCamera, registered: true }
  cameras[1] = { ...cameras[1] as FrameCamera, rotation: init.pose.rotation, translation: init.pose.translation, registered: true }
  cameraList.push({ rotation: init.pose.rotation, translation: init.pose.translation })

  const byId = new Map(tracks.map(track => [track.id, track]))
  for (let k = 2; k < frames.length; k += 1) {
    const frame = frames[k] as number
    // PnP：已在点云里、且在该帧有观测的轨迹。
    const objects: Vec3[] = []
    const images: Vec2[] = []
    const ids: number[] = []
    for (const entry of pointEntries) {
      const observation = observationOf(byId.get(entry.trackId) ?? ({ observations: [] } as unknown as Track), frame)
      if (!observation) continue
      objects.push(entry.xyz)
      images.push(observation)
      ids.push(entry.trackId)
    }
    const pnp = solvePnPRansac(objects, images, intrinsics)
    if (!pnp) continue
    cameraList.push({ rotation: pnp.pose.rotation, translation: pnp.pose.translation })
    cameras[k] = { ...cameras[k] as FrameCamera, rotation: pnp.pose.rotation, translation: pnp.pose.translation, registered: true }

    // 新点三角化：在至少两帧注册且有观测、但还不在点云里的轨迹。
    const existing = new Set(pointEntries.map(entry => entry.trackId))
    for (const track of tracks) {
      if (existing.has(track.id)) continue
      const views: { camera: number; observation: Vec2 }[] = []
      for (let c = 0; c < cameras.length; c += 1) {
        const camera = cameras[c]
        if (!camera?.registered) continue
        const observation = observationOf(track, camera.frame)
        if (observation) views.push({ camera: c, observation })
      }
      if (views.length < 2) continue
      const projections = views.map(view => {
        const camera = cameraList[view.camera] ?? cameraList[0]!
        return projectionMatrix(camera.rotation, camera.translation, intrinsics)
      })
      const point = triangulatePoint(projections, views.map(view => view.observation))
      if (!point) continue
      const error = views.reduce((sum, view, i) => sum + reprojectionError(projections[i]!, point, view.observation), 0) / views.length
      if (error > maxError) continue
      pointEntries.push({ trackId: track.id, xyz: point })
    }
  }

  // 全局稀疏平差：所有注册帧、所有点、所有可用观测。
  const registered = cameras.map((camera, index) => ({ camera, index })).filter(entry => entry.camera.registered)
  const cameraIndexMap = new Map(registered.map((entry, i) => [entry.index, i]))
  const pointIndexMap = new Map(pointEntries.map((entry, i) => [entry.trackId, i]))
  const observations: BundleObservation[] = []
  for (const entry of pointEntries) {
    const track = byId.get(entry.trackId)
    if (!track) continue
    for (const observation of track.observations) {
      const cameraSlot = cameraIndexMap.get(cameras.findIndex(camera => camera.frame === observation.frame))
      const pointSlot = pointIndexMap.get(entry.trackId)
      if (cameraSlot === undefined || pointSlot === undefined) continue
      observations.push({ camera: cameraSlot, point: pointSlot, x: observation.x, y: observation.y })
    }
  }
  const bundled = bundleAdjust(
    registered.map(entry => cameraList[cameraIndexMap.get(entry.index) ?? 0] ?? { rotation: identity(), translation: [0, 0, 0] as Vec3 }),
    pointEntries.map(entry => entry.xyz),
    observations,
    intrinsics,
    { iterations: bundleIterations },
  )

  let totalError = 0
  let errorCount = 0
  for (const entry of registered) {
    const slot = cameraIndexMap.get(entry.index) ?? 0
    const camera = bundled.cameras[slot]
    if (!camera) continue
    const p = projectionMatrix(camera.rotation, camera.translation, { ...intrinsics, focal: bundled.focal })
    let sum = 0
    let count = 0
    for (const observation of observations) {
      if (observation.camera !== slot) continue
      const point = bundled.points[observation.point]
      if (!point) continue
      const error = reprojectionError(p, point, [observation.x, observation.y])
      if (!Number.isFinite(error)) continue
      sum += error
      count += 1
    }
    const mean = count > 0 ? sum / count : Number.POSITIVE_INFINITY
    cameras[entry.index] = { ...entry.camera, rotation: camera.rotation, translation: camera.translation, focal: bundled.focal, reprojectionError: mean }
    totalError += sum
    errorCount += count
  }

  const colors = new Map<number, Vec3>()
  for (const entry of pointEntries) colors.set(entry.trackId, [128, 128, 128])
  const points: SparsePoint[] = pointEntries.map((entry, index) => {
    const track = byId.get(entry.trackId)
    return {
      xyz: bundled.points[index] ?? entry.xyz,
      color: colors.get(entry.trackId) ?? [128, 128, 128],
      observations: (track?.observations ?? []).map(o => ({ frame: o.frame, x: o.x, y: o.y })),
    }
  })

  return {
    cameras,
    points,
    focal: bundled.focal,
    reprojectionError: errorCount > 0 ? totalError / errorCount : Number.POSITIVE_INFINITY,
    scaleAnchor: options.scaleAnchor ?? 1,
    keyframes: frames,
    segments: [...(options.segments ?? [])],
  }
}

function identity(): Mat3 {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1]
}
