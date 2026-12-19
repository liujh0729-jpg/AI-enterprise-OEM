/**
 * 跟踪与 SfM 的公共类型。
 *
 * 本目录只做纯计算：输入是 typed array（灰度图、像素、点），不依赖 DOM、
 * 网络或 WebGL，可安全放进 Worker。小矩阵用定长元组表达，索引访问不会越界。
 */

/** 二维点。 */
export type Vec2 = readonly [number, number]

/** 三维点 / 向量。 */
export type Vec3 = readonly [number, number, number]

/** 齐次四维向量。 */
export type Vec4 = readonly [number, number, number, number]

/** 行主序 3×3 矩阵。 */
export type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
]

/** 行主序 3×4 投影矩阵。 */
export type Mat34 = readonly [Vec4, Vec4, Vec4]

/** 单通道浮点灰度图，值域 0..255。 */
export interface GrayImage {
  readonly data: Float32Array
  readonly width: number
  readonly height: number
}

/** 图像金字塔；`levels[0]` 是原图，`scale` 是相邻层的缩放比。 */
export interface Pyramid {
  readonly levels: readonly GrayImage[]
  readonly scale: number
}

/** 针孔相机内参；畸变只保留径向 k1/k2，主点可固定。 */
export interface CameraIntrinsics {
  readonly focal: number
  readonly cx: number
  readonly cy: number
  readonly k1?: number
  readonly k2?: number
}

/** 相机位姿（世界 → 相机）：`Xc = R Xw + t`。 */
export interface CameraPose {
  readonly rotation: Mat3
  readonly translation: Vec3
}

/** 角点检测结果，`points` 为交错的 x/y，`scores` 为 Shi-Tomasi 响应。 */
export interface CornerSet {
  readonly points: Float32Array
  readonly scores: Float32Array
}

/** 单点光流结果；`fbError` 是前向-后向误差（像素）。 */
export interface PointTrackResult {
  readonly point: Vec2
  readonly ok: boolean
  readonly fbError: number
}

/** 轨迹状态：活动、丢失（等待确认）、已结束。 */
export type TrackStatus = 'active' | 'lost' | 'retired'

/** 轨迹上的一次观测。 */
export interface TrackObservation {
  readonly frame: number
  readonly x: number
  readonly y: number
}

/** 一条特征轨迹。 */
export interface Track {
  readonly id: number
  observations: TrackObservation[]
  misses: number
  status: TrackStatus
}

/** 轨迹管理参数。 */
export interface TrackManagerOptions {
  /** 连续丢失多少帧后判定丢失，默认 2。 */
  readonly maxMisses?: number
  /** 判定为有效轨迹的最短长度，默认 3。 */
  readonly minTrackLength?: number
  /** 新生特征与已有活动特征的最小间距（像素），默认 5。 */
  readonly birthDistance?: number
}

/** 注册成功的帧相机。 */
export interface FrameCamera {
  readonly frame: number
  rotation: Mat3
  translation: Vec3
  focal: number
  k1: number
  k2: number
  registered: boolean
  reprojectionError: number
}

/** 稀疏点云中的一个点。 */
export interface SparsePoint {
  xyz: Vec3
  color: Vec3
  observations: { frame: number; x: number; y: number }[]
}

/** 重建结果：逐帧相机、稀疏点云与尺度锚点。 */
export interface ReconstructionResult {
  /** 逐帧相机位姿；未注册的帧 `registered` 为 false。 */
  cameras: FrameCamera[]
  /** 稀疏点云（相机坐标系下的相对尺度）。 */
  points: SparsePoint[]
  /** 估计或给定的焦距（像素）。 */
  focal: number
  /** 所有观测的平均重投影误差（像素）。 */
  reprojectionError: number
  /** 尺度锚点，默认 1，由调用方按真实尺度设定。 */
  scaleAnchor: number
  /** 参与重建的关键帧序号。 */
  keyframes: number[]
  /** 按硬切分出的镜头区间。 */
  segments: { start: number; end: number }[]
}
