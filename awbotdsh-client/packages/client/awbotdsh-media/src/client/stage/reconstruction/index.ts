/**
 * 视频 → 3D 重建模块的公开入口。
 *
 * 管线只做纯计算，可放进 Worker；界面层 `src/client/director/tracking-workspace/`
 * 负责解码、展示与把结果写回 `StageDocument.reconstruction`。
 */

export { buildTiers, boundingBoxMesh, voxelSurface } from './mesh.ts'
export { defaultIntrinsics, grayFrames, runPipeline, selectKeyframes, shotSegments, trackSequence } from './pipeline.ts'
export type { MeshOptions, PipelineOptions, PipelineResult, TierMesh, VideoFrame, VideoInfo } from './types.ts'
