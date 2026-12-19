/**
 * 视频 → 3D 重建管线编排。
 *
 * 步骤：抽帧灰度化与金字塔 → 硬切分段 → 全序列 KLT 跟踪 →
 * 每段内按重叠率选关键帧 → 增量重建（两视图 + PnP + 平差）→
 * 稀疏点云 → 1~4 档代理网格。
 *
 * 只做纯计算；解码视频、绘制界面与持久化在外层完成。
 */

import {
  buildPyramid,
  detectCorners,
  segmentShots,
  toGray,
  TrackManager,
  trackPointForwardBackward,
  reconstruct,
  type CameraIntrinsics,
  type GrayImage,
  type ReconstructionResult,
  type Track,
} from '../tracking/index.ts'
import { buildTiers } from './mesh.ts'
import type { PipelineOptions, PipelineResult, VideoFrame, VideoInfo } from './types.ts'

/** 缺省内参：按画幅与约 50° 水平视场角估计。 */
export function defaultIntrinsics(info: VideoInfo): CameraIntrinsics {
  const focal = info.width / 2 / Math.tan((50 * Math.PI) / 360)
  return { focal, cx: info.width / 2, cy: info.height / 2 }
}

/** 帧序列 → 灰度图。 */
export function grayFrames(frames: readonly VideoFrame[]): GrayImage[] {
  return frames.map(frame => toGray(frame.rgba, frame.width, frame.height))
}

/**
 * 全序列跟踪：对相邻帧做前向-后向 KLT，轨迹由 TrackManager 维护。
 *
 * @param grays 灰度帧
 * @param options 角点上限与光流参数
 * @returns 有效轨迹
 */
export function trackSequence(grays: readonly GrayImage[], options: PipelineOptions = {}): Track[] {
  const manager = new TrackManager({ minTrackLength: 3 })
  const maxCorners = options.maxCorners ?? 300
  const pyramids = grays.map(gray => buildPyramid(gray))
  const firstPyramid = pyramids[0]
  if (!firstPyramid) return []
  const firstCorners = detectCorners(grays[0] as GrayImage, { maxCorners })
  manager.step(0, [], firstCorners)
  for (let frame = 1; frame < pyramids.length; frame += 1) {
    const previous = pyramids[frame - 1] as (typeof pyramids)[number]
    const current = pyramids[frame] as (typeof pyramids)[number]
    const active = manager.tracks.filter(track => track.status === 'active')
    const updated = active.map(track => {
      const last = track.observations[track.observations.length - 1]
      if (!last) return { ok: false, point: [0, 0] as const }
      const result = trackPointForwardBackward(previous, current, [last.x, last.y])
      return { ok: result.ok, point: result.point }
    })
    const corners = detectCorners(grays[frame] as GrayImage, { maxCorners })
    manager.step(frame, updated, corners)
  }
  return manager.goodTracks()
}

/** 硬切分段（帧号区间）。 */
export function shotSegments(grays: readonly GrayImage[], options: PipelineOptions = {}): { start: number; end: number }[] {
  return segmentShots(grays, options.shotCutThreshold === undefined ? {} : { histogramThreshold: options.shotCutThreshold })
}

/**
 * 每段选关键帧：段首必选，之后按重叠率阈值贪心推进。
 *
 * @param tracks 轨迹
 * @param segments 镜头区间
 * @param minOverlap 最小重叠率
 */
export function selectKeyframes(tracks: readonly Track[], segments: readonly { start: number; end: number }[], minOverlap = 0.6): number[] {
  const keys: number[] = []
  const framesWithTracks = new Set<number>()
  for (const track of tracks) for (const observation of track.observations) framesWithTracks.add(observation.frame)
  for (const segment of segments) {
    const candidates = [...framesWithTracks].filter(frame => frame >= segment.start && frame <= segment.end).sort((a, b) => a - b)
    const first = candidates[0]
    if (first === undefined) continue
    keys.push(first)
    let current = first
    while (true) {
      const next = candidates.find(frame => frame > current && overlap(tracks, current, frame) >= minOverlap)
      if (next === undefined) break
      keys.push(next)
      current = next
    }
  }
  return keys
}

/** 两帧的轨迹重叠率。 */
function overlap(tracks: readonly Track[], a: number, b: number): number {
  let seenA = 0
  let seenB = 0
  let shared = 0
  for (const track of tracks) {
    const hasA = track.observations.some(o => o.frame === a)
    const hasB = track.observations.some(o => o.frame === b)
    if (hasA) seenA += 1
    if (hasB) seenB += 1
    if (hasA && hasB) shared += 1
  }
  if (seenA === 0 || seenB === 0) return 0
  return shared / Math.min(seenA, seenB)
}

/** 用对应帧的像素颜色给点云着色（取观测位置的中位色调）。 */
function colorPoints(
  reconstruction: ReconstructionResult,
  grays: readonly GrayImage[],
  frames: readonly VideoFrame[],
): PipelineResult['coloredPoints'] {
  return reconstruction.points.map(point => {
    const colors: [number, number, number][] = []
    for (const observation of point.observations) {
      const frame = frames[observation.frame]
      if (!frame) continue
      const x = Math.round(observation.x)
      const y = Math.round(observation.y)
      if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) continue
      const offset = (y * frame.width + x) * 4
      colors.push([frame.rgba[offset] ?? 128, frame.rgba[offset + 1] ?? 128, frame.rgba[offset + 2] ?? 128])
    }
    const count = Math.max(1, colors.length)
    const average = (channel: 0 | 1 | 2): number =>
      Math.round(colors.reduce((sum, color) => sum + color[channel], 0) / count)
    void grays
    return { xyz: point.xyz, color: [average(0), average(1), average(2)] as const }
  })
}

/**
 * 跑完整条管线。
 *
 * @param frames 帧序列（RGBA，尺寸一致）
 * @param info 视频元信息
 * @param options 参数
 * @returns 分段、关键帧、解算结果、着色点云与四档网格
 */
export function runPipeline(frames: readonly VideoFrame[], info: VideoInfo, options: PipelineOptions = {}): PipelineResult {
  const grays = grayFrames(frames)
  const segments = shotSegments(grays, options)
  const tracks = trackSequence(grays, options)
  const keyframes = selectKeyframes(tracks, segments, options.minOverlap ?? 0.6)
  const intrinsics = options.intrinsics ?? defaultIntrinsics(info)
  const reconstruction = reconstruct(tracks, {
    intrinsics,
    keyframes,
    maxReprojectionError: options.maxReprojectionError ?? 3,
    bundleIterations: options.bundleIterations ?? 5,
    scaleAnchor: options.scaleAnchor ?? 1,
    segments,
  })
  const points = reconstruction.points.map(point => point.xyz)
  return {
    segments,
    keyframes,
    reconstruction,
    tiers: buildTiers(points),
    coloredPoints: colorPoints(reconstruction, grays, frames),
  }
}

export { buildTiers } from './mesh.ts'
export type { MeshOptions, PipelineOptions, PipelineResult, TierMesh, VideoFrame, VideoInfo } from './types.ts'
