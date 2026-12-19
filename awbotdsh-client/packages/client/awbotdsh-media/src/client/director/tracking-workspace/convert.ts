/**
 * 管线结果 → `StageReconstruction`（契约 v2）的转换。
 *
 * 纯函数：把 `runPipeline` 的输出整理成可持久化的文档字段，
 * 点云 ID、逐帧相机与轨道点都在这里统一编号。
 */

import type { StageReconstruction, StageTrackPoint, StageVideoMeta } from '../../../contract/stage.ts'
import type { PipelineResult, TierMesh } from '../../stage/reconstruction/index.ts'

/** 档位名称与描述（1~4 档，对应白模精细度）。 */
const TIER_INFO = [
  { tier: 1, name: '基础代理', description: '包围盒代理，最粗，用于快速预览' },
  { tier: 2, name: '粗模', description: '体素外壳，低面数' },
  { tier: 3, name: '中模', description: '体素外壳，中等面数' },
  { tier: 4, name: '细模', description: '体素外壳，最高面数' },
] as const

/**
 * 把管线产物转成契约里的重建结果。
 *
 * @param video 源视频元信息
 * @param result 管线产物
 * @returns 可直接写入 `StageDocument.reconstruction` 的结构
 */
export function toStageReconstruction(video: StageVideoMeta, result: PipelineResult): StageReconstruction {
  const { reconstruction } = result
  const tracks: StageTrackPoint[] = []
  reconstruction.points.forEach((point, trackId) => {
    for (const observation of point.observations) {
      tracks.push({ frame: observation.frame, trackId: `track-${trackId}`, x: observation.x, y: observation.y })
    }
  })
  return {
    sourceAssetId: video.assetId,
    video,
    analysis: {
      shotCuts: result.segments.slice(1).map(segment => ({ frame: segment.start })),
      keyframes: [...result.keyframes],
      tracks,
      intrinsics: {
        focalLength: reconstruction.focal,
        principalPoint: [video.width / 2, video.height / 2],
      },
      cameraSolves: reconstruction.cameras
        .filter(camera => camera.registered)
        .map(camera => ({
          frame: camera.frame,
          position: camera.translation,
          rotation: rotationEulerOf(camera.rotation),
          focalLength: camera.focal,
          confidence: Number.isFinite(camera.reprojectionError) ? 1 / (1 + camera.reprojectionError) : 0,
        })),
      sparsePoints: reconstruction.points.map((point, index) => ({
        id: `point-${index}`,
        position: point.xyz,
        color: rgbHex(point.color),
        frames: [...new Set(point.observations.map(observation => observation.frame))],
      })),
    },
    actors: [],
    tiers: TIER_INFO.map(info => ({
      ...info,
      enabled: result.tiers.some(tier => tier.tier === info.tier),
    })),
  }
}

/** 旋转矩阵（行主序 3×3）→ 欧拉角（弧度，XYZ 顺序）。 */
export function rotationEulerOf(m: readonly number[]): [number, number, number] {
  const m00 = m[0] ?? 1
  const m10 = m[3] ?? 0
  const m11 = m[4] ?? 1
  const m12 = m[5] ?? 0
  const m20 = m[6] ?? 0
  const m21 = m[7] ?? 0
  const m22 = m[8] ?? 1
  const y = Math.asin(Math.max(-1, Math.min(1, -m20)))
  // `+ 0` 把 -0 归一成 0，避免持久化出 "-0"。
  // cos(y)=0（万向锁）时 x 与 z 退化，令 z=0。
  if (Math.abs(m20) < 0.9999) {
    return [Math.atan2(m21, m22) + 0, y + 0, Math.atan2(m10, m00) + 0]
  }
  return [Math.atan2(-m12, m11) + 0, y + 0, 0]
}

/** 0..255 的 RGB 三元组 → `#rrggbb`。 */
export function rgbHex(color: readonly [number, number, number] | readonly number[]): string {
  const channel = (value: number | undefined): string => Math.max(0, Math.min(255, Math.round(value ?? 128))).toString(16).padStart(2, '0')
  return `#${channel(color[0])}${channel(color[1])}${channel(color[2])}`
}

/** 各档三角形数，供面板展示。 */
export function tierStats(tiers: readonly TierMesh[]): { tier: number; name: string; triangleCount: number }[] {
  return tiers.map(tier => ({ tier: tier.tier, name: tier.name, triangleCount: tier.triangleCount }))
}
