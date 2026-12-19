/**
 * 跟踪与运动恢复（SfM）核心算法的公开入口。
 *
 * 流水线：灰度化/金字塔 → 角点 → KLT 光流与轨迹 → 硬切分段与关键帧选择 →
 * 两视图初始化和增量重建（PnP、三角化、稀疏平差）。
 * 全部为纯函数或显式状态类，输入 typed array，不依赖 DOM，可在 Worker 里运行。
 */

export type {
  CameraIntrinsics,
  CameraPose,
  CornerSet,
  FrameCamera,
  GrayImage,
  Mat3,
  Mat34,
  PointTrackResult,
  Pyramid,
  ReconstructionResult,
  SparsePoint,
  Track,
  TrackManagerOptions,
  TrackObservation,
  TrackStatus,
  Vec2,
  Vec3,
} from './types.ts'

export { blur3x3, buildPyramid, downsample, resizeBilinear, sampleGray, toGray } from './gray.ts'
export { fromLevel, levelCount, levelImage, toLevel, windowRmsDiff } from './pyramid.ts'

export { cornerResponse, detectCorners, type CornerOptions } from './corners.ts'

export { trackPoint, trackPointForwardBackward, type KlttOptions } from './klt.ts'

export { observationAt, TrackManager } from './tracks.ts'

export { detectShotCut, grayHistogram, histogramDistance, phaseCorrelationPeak, segmentShots, type ShotCutOptions, type ShotCutResult } from './shot-cut.ts'

export {
  applyMat3,
  homographyFromPoints,
  multiplyMat3,
  normalizationTransform,
  solveLinear,
  svd,
  symmetricEigen,
  transferError,
  transposeMat3,
} from './homography.ts'

export { ransac, type RansacOptions, type RansacResult } from './ransac.ts'

export {
  choosePose,
  decomposeEssential,
  enforceEssentialRank,
  estimateEssential,
  normalizePixel,
  projectToRotation,
  triangulateMidpoint,
} from './essential.ts'

export { projectionMatrix, projectPoint, reprojectionError, triangulatePoint, triangulationError, undistortPixel } from './triangulate.ts'

export { dltPose, poseFromProjection, refinePose, rodrigues, solvePnPRansac } from './pnp.ts'

export { bundleAdjust, type BundleCamera, type BundleObservation, type BundleOptions, type BundleResult } from './bundle.ts'

export {
  initializeTwoView,
  reconstruct,
  sampsonDistance,
  selectKeyframe,
  trackOverlap,
  type KeyframeOptions,
  type ReconstructOptions,
  type TwoViewResult,
} from './camera-solve.ts'
