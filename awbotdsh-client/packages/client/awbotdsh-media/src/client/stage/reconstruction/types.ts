/**
 * 视频 → 3D 重建管线的本地类型。
 *
 * 管线只依赖 `stage/tracking` 的纯计算与这里的输入/输出结构；
 * 最终结果由客户端转换成契约里的 `StageReconstruction`（`src/contract/stage.ts`）。
 */

import type { CameraIntrinsics, ReconstructionResult } from '../tracking/index.ts'

/** 一帧视频画面（RGBA），与视频元信息一致。 */
export interface VideoFrame {
  readonly index: number
  readonly rgba: Uint8ClampedArray
  readonly width: number
  readonly height: number
}

/** 视频元信息。 */
export interface VideoInfo {
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly frameCount: number
}

/** 管线可调参数。 */
export interface PipelineOptions {
  /** 内参；缺省按画幅与视场角估计。 */
  readonly intrinsics?: CameraIntrinsics
  /** 每帧最多角点数，默认 300。 */
  readonly maxCorners?: number
  /** 硬切直方图阈值，默认 0.35。 */
  readonly shotCutThreshold?: number
  /** 关键帧最小重叠率，默认 0.6。 */
  readonly minOverlap?: number
  /** 新点最大重投影误差（像素），默认 3。 */
  readonly maxReprojectionError?: number
  /** 平差迭代次数，默认 5。 */
  readonly bundleIterations?: number
  /** 尺度锚点，默认 1。 */
  readonly scaleAnchor?: number
}

/** 管线产物：跟踪与解算的中间结果 + 网格档位。 */
export interface PipelineResult {
  readonly segments: readonly { readonly start: number; readonly end: number }[]
  readonly keyframes: readonly number[]
  readonly reconstruction: ReconstructionResult
  readonly tiers: readonly TierMesh[]
  /** 用画面颜色给点云着色的点（xyz + 0..255 颜色）。 */
  readonly coloredPoints: readonly { readonly xyz: readonly [number, number, number]; readonly color: readonly [number, number, number] }[]
}

/** 一档代理网格：1 档最粗，4 档最细。 */
export interface TierMesh {
  readonly tier: 1 | 2 | 3 | 4
  readonly name: string
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly triangleCount: number
  readonly pointCount: number
}

/** 网格生成参数。 */
export interface MeshOptions {
  /** 体素边长（世界单位），越小越细。 */
  readonly voxelSize?: number
  /** 每档最多三角形数，用于分级。 */
  readonly maxTriangles?: number
}
