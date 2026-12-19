/**
 * 3D 导演台（Stage）契约：StageDocument 聚合、镜头、角色、关键帧轨道。
 *
 * 持久化：每个导演台一份 JSON，保存在项目目录 `stage/<stageId>.json`，
 * 由 `schemaVersion` 管理版本；项目 `project.json` 只保存 `stageIndex` 索引。
 * 本文档只含类型与常量，不含运行时逻辑；规范化与采样在 `src/stage/domain/`。
 */

import type { ArtifactId, AssetId, ProjectId } from './ids.ts'

/**
 * 导演台文档版本；字段增删必须递增并在 normalize 中提供迁移。
 *
 * v1：镜头 + 相机轨/角色轨（时间轴式导演台）。
 * v2：Blender 风格工作台（场景对象、F-Curve 动画、序列编辑器、合成器、
 * 视频重建、渲染/导出设置）；v1 全部字段保留，读盘时由 `migrateV1` 升级。
 */
export const STAGE_SCHEMA_VERSION = 2

export type StageSchemaVersion = typeof STAGE_SCHEMA_VERSION

/** 导演台 id：`stage_<body>`，与项目内其它 id 一样按前缀解析。 */
export type StageId = string & { readonly __stageId?: never }

export type StageShotId = string
export type StageActorId = string
export type StageJointId = string

/** 常用时间轴帧率预设；v2 起帧率是自由数值，这里只是 UI 预设。 */
export const STAGE_FPS_OPTIONS = [24, 25, 30] as const
export type StageFps = number

/** 一个导演台最多包含的镜头数。 */
export const STAGE_MAX_SHOTS = 30
/** v1 时间轴时长范围（秒）；v2 路径使用 {@link STAGE_V2_DURATION_RANGE}。 */
export const STAGE_DURATION_RANGE = { min: 1, max: 60 } as const
/** 焦距范围（毫米）。 */
export const STAGE_FOCAL_RANGE = { min: 18, max: 120 } as const

/** v2 时间轴可接受的帧率范围（自由数值，不再限于预设枚举）。 */
export const STAGE_FPS_RANGE = { min: 1, max: 240 } as const
/** v2 时间轴可接受的时长范围（秒）；渲染参数另见 {@link STAGE_RENDER_FRAME_LIMIT}。 */
export const STAGE_V2_DURATION_RANGE = { min: 1, max: 3600 } as const
/** v2 分辨率边长范围（像素）。 */
export const STAGE_RESOLUTION_RANGE = { min: 16, max: 8192 } as const
/** v2 帧范围上限（含首帧）。 */
export const STAGE_RENDER_FRAME_LIMIT = 1000000

export type Vec3 = readonly [number, number, number]

export type StageInterpolation = 'smooth' | 'linear' | 'hold'

/** 画幅：`W:H` 标准比例字符串或 `custom:W:H` 自定义比例。 */
export type StageAspectRatio = string

/** 时间轴设置；镜头可覆盖。 */
export interface StageTimeline {
  readonly fps: StageFps
  readonly durationSeconds: number
  readonly loopPlayback: boolean
}

export interface StageLighting {
  readonly ambientIntensity: number
  readonly keyIntensity: number
  readonly fillIntensity: number
  readonly keyAzimuth: number
  readonly keyElevation: number
  readonly exposure: number
  readonly ambientColor: string
  readonly keyColor: string
  readonly fillColor: string
}

/** 参考图叠加；图片来自 Library Asset，不内联 base64。 */
export interface StageReference {
  readonly assetId: AssetId
  readonly opacity: number
  readonly scale: number
  readonly x: number
  readonly y: number
  readonly visible: boolean
  readonly includeInExport: boolean
}

export interface StageCamera {
  readonly position: Vec3
  readonly rotation: Vec3
  readonly focalLength: number
  readonly aspectRatio: StageAspectRatio
}

/** 人形姿态的现场状态；关键帧记录其完整快照。 */
export interface StagePose {
  /** 动作 clip 名；null 表示 T 型绑定姿态。 */
  readonly clip: string | null
  /** 动作相位 0..1。 */
  readonly phase: number
  /** 循环动作是否随时间轴连续推进。 */
  readonly continuousMotion: boolean
  /** 根节点位移偏移。 */
  readonly rigRoot: Vec3
  /** 每个关节相对绑定姿态的增量欧拉角（弧度）。 */
  readonly joints: Readonly<Record<StageJointId, Vec3>>
}

export type StageActorKind = 'humanoid' | 'model' | 'primitive'

export type StageBodyType = 'standard' | 'tall' | 'broad' | 'female' | 'male'

export type StagePrimitive = 'box' | 'sphere' | 'cylinder' | 'cone' | 'plane'

export type StageActorModelRef =
  | { readonly type: 'builtin'; readonly name: string }
  | { readonly type: 'asset'; readonly assetId: AssetId }
  /** 项目内相对路径（`stage/models/<file>`），经 `/drama-media` 提供。 */
  | { readonly type: 'file'; readonly file: string }

export interface StageActor {
  readonly id: StageActorId
  readonly name: string
  readonly kind: StageActorKind
  readonly bodyType?: StageBodyType
  readonly primitive?: StagePrimitive
  readonly modelRef?: StageActorModelRef
  readonly position: Vec3
  readonly rotation: Vec3
  readonly scale: Vec3
  readonly color: string
  readonly locked?: boolean
  readonly hidden?: boolean
  /** 人形现场姿态；非人形不出现。 */
  readonly pose?: StagePose
}

export interface StageCameraKeyframe {
  readonly frame: number
  readonly interpolation: StageInterpolation
  readonly position: Vec3
  readonly rotation: Vec3
  readonly focalLength: number
}

/** 角色关键帧：完整姿态快照 + 变换。 */
export interface StageActorKeyframe {
  readonly frame: number
  readonly interpolation: StageInterpolation
  readonly position: Vec3
  readonly rotation: Vec3
  readonly scale: Vec3
  readonly pose: string
  readonly poseTime: number
  readonly continuousMotion: boolean
  readonly rigRoot: Vec3
  readonly joints: Readonly<Record<StageJointId, Vec3>>
}

export interface StageShot {
  readonly id: StageShotId
  readonly name: string
  readonly thumbnailArtifactId?: ArtifactId
  readonly timeline: StageTimeline
  readonly camera: StageCamera
  readonly lighting: StageLighting
  readonly reference?: StageReference
  readonly actors: readonly StageActor[]
  readonly cameraTrack: readonly StageCameraKeyframe[]
  readonly actorTracks: Readonly<Record<StageActorId, readonly StageActorKeyframe[]>>
}

/* ── v2：场景（集合树 + 对象） ─────────────────────────────── */

/** 场景对象类型；`armature` 的骨骼参数复用 {@link StagePose} 语义。 */
export type StageObjectType = 'mesh' | 'camera' | 'light' | 'armature' | 'empty' | 'reference' | 'video'

/** 对象局部变换：位置、欧拉角（弧度）、缩放。 */
export interface StageTransform {
  readonly position: Vec3
  readonly rotation: Vec3
  readonly scale: Vec3
}

/** 集合（Blender 的 Collection）：可嵌套，持有对象 id。 */
export interface StageCollection {
  readonly id: string
  readonly name: string
  /** 父集合；null / 缺省为根。 */
  readonly parentId?: string | null
  readonly objectIds: readonly string[]
  readonly visible: boolean
  readonly locked?: boolean
}

/** mesh 对象的几何来源：内置几何体、Library Asset 或项目内文件。 */
export interface StageMeshParams {
  readonly primitive: StagePrimitive
  readonly color: string
  readonly assetId?: AssetId
  /** 项目内相对路径（`stage/models/<file>`）。 */
  readonly file?: string
}

/** 相机对象参数。 */
export interface StageCameraParams {
  readonly focalLength: number
  readonly aspectRatio: StageAspectRatio
  readonly near?: number
  readonly far?: number
  readonly orthographic?: boolean
}

export type StageLightKind = 'sun' | 'point' | 'spot' | 'area'

/** 灯光对象参数。 */
export interface StageLightParams {
  readonly kind: StageLightKind
  readonly color: string
  readonly intensity: number
  /** 聚光/面光张角（弧度）。 */
  readonly angle?: number
  readonly distance?: number
  readonly shadow: boolean
}

/** 骨架对象参数：姿态沿用 {@link StagePose}，可带骨骼列表。 */
export interface StageArmatureParams {
  readonly pose: StagePose
  readonly bones?: readonly string[]
}

/** 视频/参考对象参数：画面来自 Library Asset。 */
export interface StageMediaObjectParams {
  readonly assetId: AssetId
  readonly opacity: number
  readonly loop?: boolean
  readonly muted?: boolean
}

/** 场景对象（Blender 的 Object）。 */
export interface StageObject {
  readonly id: string
  readonly name: string
  readonly type: StageObjectType
  readonly transform: StageTransform
  readonly parentId?: string | null
  readonly collectionId?: string | null
  readonly visible: boolean
  readonly locked: boolean
  readonly renderable: boolean
  readonly mesh?: StageMeshParams
  readonly camera?: StageCameraParams
  readonly light?: StageLightParams
  readonly armature?: StageArmatureParams
  readonly reference?: StageMediaObjectParams
  readonly video?: StageMediaObjectParams
}

/** 场景：集合树与对象表。 */
export interface StageScene {
  readonly collections: readonly StageCollection[]
  readonly objects: readonly StageObject[]
}

/* ── v2：动画（Action / F-Curve / NLA / 驱动器 / 标记） ─────── */

/** F-Curve 关键帧插值；与 v1 的 smooth/linear/hold 对应：bezier/linear/constant。 */
export type StageFCurveInterpolation = 'constant' | 'linear' | 'bezier'

/** 贝塞尔手柄：同坐标系的帧/值。 */
export interface StageHandle {
  readonly frame: number
  readonly value: number
}

export interface StageFCurveKeypoint {
  readonly frame: number
  readonly value: number
  readonly interpolation: StageFCurveInterpolation
  readonly handleLeft?: StageHandle
  readonly handleRight?: StageHandle
}

/** F-Curve 修改器：噪声、循环、限幅、阶梯。 */
export interface StageFCurveModifier {
  readonly type: 'noise' | 'cycles' | 'limits' | 'stepped'
  readonly params?: Readonly<Record<string, number | string | boolean>>
}

/** 首尾之外的外插方式。 */
export type StageFCurveExtrapolation = 'constant' | 'linear' | 'cyclic'

/** 单条 F-Curve：一个对象上一条数据路径（可选数组下标）的动画。 */
export interface StageFCurve {
  /** 例如 `location`、`rotation_euler`、`pose.bones.Head.rotation_quaternion`。 */
  readonly dataPath: string
  /** 数组分量下标；缺省为整体（标量或向量逐分量）。 */
  readonly index?: number
  readonly keypoints: readonly StageFCurveKeypoint[]
  readonly extrapolation: StageFCurveExtrapolation
  readonly modifiers?: readonly StageFCurveModifier[]
}

/** Action：一个对象的一组 F-Curve。 */
export interface StageAction {
  readonly id: string
  readonly name: string
  readonly objectId: string
  readonly fcurves: readonly StageFCurve[]
  readonly frameRange?: { readonly start: number; readonly end: number }
}

/** NLA 片段：引用 Action 的时间区间。 */
export interface StageNlaStrip {
  readonly id: string
  readonly actionId: string
  readonly startFrame: number
  readonly endFrame: number
  /** 片段内偏移帧。 */
  readonly offset: number
  /** 混合权重 0..1。 */
  readonly influence: number
  readonly muted?: boolean
}

export interface StageNlaTrack {
  readonly id: string
  readonly name: string
  readonly strips: readonly StageNlaStrip[]
  readonly muted: boolean
  readonly solo: boolean
}

/** 驱动器：用表达式驱动某条数据路径。 */
export interface StageDriver {
  readonly id: string
  readonly objectId: string
  readonly dataPath: string
  readonly expression: string
  readonly variables?: Readonly<Record<string, string>>
}

/** 时间轴标记。 */
export interface StageMarker {
  readonly frame: number
  readonly name: string
  readonly color?: string
}

/** 动画：objectId → Action 的映射，加上 NLA、驱动器与标记。 */
export interface StageAnimation {
  readonly actions: Readonly<Record<string, StageAction>>
  readonly nlaTracks: readonly StageNlaTrack[]
  readonly drivers: readonly StageDriver[]
  readonly markers: readonly StageMarker[]
}

/* ── v2：序列编辑器（VSE） ─────────────────────────────────── */

export type StageStripType = 'video' | 'audio' | 'image' | 'text' | 'scene' | 'color'

export type StageBlendMode = 'replace' | 'add' | 'multiply' | 'screen' | 'alpha-over' | 'subtract'

/** 片段效果：名称 + 参数。 */
export interface StageStripEffect {
  readonly type: string
  readonly params?: Readonly<Record<string, number | string | boolean>>
}

export interface StageStrip {
  readonly id: string
  readonly type: StageStripType
  readonly name?: string
  /** 通道（层）号，越大越靠上。 */
  readonly channel: number
  readonly startFrame: number
  readonly endFrame: number
  /** 素材内偏移帧（裁剪入点）。 */
  readonly offset: number
  readonly opacity: number
  readonly blendMode: StageBlendMode
  /** 素材来源：video/audio/image 用 assetId。 */
  readonly assetId?: AssetId
  /** text 片段正文。 */
  readonly text?: string
  /** color 片段的 `#rrggbb`。 */
  readonly color?: string
  /** scene 片段引用的导演台 id。 */
  readonly sceneId?: StageId
  readonly effects?: readonly StageStripEffect[]
}

export interface StageSequencer {
  readonly strips: readonly StageStrip[]
}

/* ── v2：合成器节点图 ─────────────────────────────────────── */

export interface StageCompositorNode {
  readonly id: string
  readonly type: string
  readonly position: { readonly x: number; readonly y: number }
  readonly params?: Readonly<Record<string, number | string | boolean>>
}

export interface StageCompositorLink {
  readonly from: string
  readonly fromSocket?: string
  readonly to: string
  readonly toSocket?: string
}

export interface StageCompositor {
  readonly nodes: readonly StageCompositorNode[]
  readonly links: readonly StageCompositorLink[]
}

/* ── v2：视频导入 → 3D 场景重建 ────────────────────────────── */

/** 源视频元数据。 */
export interface StageVideoMeta {
  readonly assetId: AssetId
  readonly fileName?: string
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly durationSeconds: number
  readonly frameCount?: number
}

/** 镜头切分点。 */
export interface StageShotCut {
  readonly frame: number
  readonly confidence?: number
}

/** 2D 轨迹点：在某一帧上的屏幕坐标。 */
export interface StageTrackPoint {
  readonly frame: number
  readonly trackId: string
  readonly x: number
  readonly y: number
  readonly confidence?: number
}

/** 相机内参。 */
export interface StageIntrinsics {
  readonly focalLength: number
  readonly principalPoint: readonly [number, number]
  readonly distortion?: readonly number[]
}

/** 逐帧解算出的相机。 */
export interface StageCameraSolve {
  readonly frame: number
  readonly position: Vec3
  readonly rotation: Vec3
  readonly focalLength?: number
  readonly confidence?: number
}

/** 稀疏点云中的一个点。 */
export interface StageSparsePoint {
  readonly id: string
  readonly position: Vec3
  readonly color?: string
  readonly frames?: readonly number[]
}

/** 稠密点云/网格产物：大文件走 Library Asset 或项目内文件。 */
export interface StageDenseResult {
  readonly assetId?: AssetId
  readonly file?: string
  readonly pointCount?: number
}

/** 重建出的角色/物体聚类。 */
export interface StageReconstructionActor {
  readonly id: string
  readonly trackIds: readonly string[]
  readonly label?: string
  /** 生成到场景里对应的对象 id。 */
  readonly objectId?: string
  readonly confidence?: number
}

/** 重建档位（1~4 档）。 */
export interface StageReconstructionTier {
  readonly tier: 1 | 2 | 3 | 4
  readonly name: string
  readonly enabled: boolean
  readonly description?: string
}

/** 尺度锚点：两个点 + 已知真实距离（米）。 */
export interface StageScaleAnchor {
  readonly pointA: Vec3
  readonly pointB: Vec3
  readonly knownDistance: number
}

/** 视频分析结果。 */
export interface StageVideoAnalysis {
  readonly shotCuts: readonly StageShotCut[]
  /** 关键帧（用于特征与解算的帧号）。 */
  readonly keyframes: readonly number[]
  readonly tracks: readonly StageTrackPoint[]
  readonly intrinsics: StageIntrinsics
  readonly cameraSolves: readonly StageCameraSolve[]
  readonly sparsePoints: readonly StageSparsePoint[]
}

/** 重建设置与结果。 */
export interface StageReconstruction {
  readonly sourceAssetId: AssetId
  readonly video: StageVideoMeta
  readonly analysis: StageVideoAnalysis
  readonly dense?: StageDenseResult
  readonly actors: readonly StageReconstructionActor[]
  readonly tiers: readonly StageReconstructionTier[]
  readonly scaleAnchor?: StageScaleAnchor
}

/* ── v2：渲染 / 导出设置（纯用户自由设置，不做合格判定） ───── */

/** 分辨率预设；`custom` 时以 width/height 为准。 */
export type StageResolutionPreset = '1280x720' | '1920x1080' | '2560x1440' | '3840x2160' | '1080x1920' | 'custom'

export interface StageResolution {
  readonly preset: StageResolutionPreset
  readonly width: number
  readonly height: number
}

export type StageVideoCodec = 'h264' | 'h265' | 'vp9' | 'av1' | 'prores'
export type StageContainer = 'mp4' | 'webm' | 'mov'
/** 白模档位：可多选。 */
export type StageWhiteModelLevel = 'basic' | 'detail' | 'texture' | 'rig'

/** 渲染设置：分辨率、帧率、编码、码率、帧范围与附带产物。 */
export interface StageRenderSettings {
  readonly resolution: StageResolution
  /** 自由数值帧率。 */
  readonly fps: number
  readonly codec: StageVideoCodec
  readonly container: StageContainer
  readonly bitrateKbps: number
  readonly frameStart: number
  readonly frameEnd: number
  readonly whiteModelLevels: readonly StageWhiteModelLevel[]
  readonly includeBlendProject: boolean
  readonly includePrompt: boolean
  readonly includeSourceModel: boolean
  readonly fileNamePattern: string
  readonly outputDir: string
}

/** 导出格式。 */
export type StageExportFormat = 'video' | 'png-sequence' | 'glb' | 'blend' | 'json'

/** 导出设置：与渲染设置分开保存，便于一次渲染多种产物。 */
export interface StageExportSettings {
  readonly formats: readonly StageExportFormat[]
  readonly fileNamePattern: string
  readonly outputDir: string
  readonly resolution: StageResolution
  readonly fps: number
  readonly frameStart: number
  readonly frameEnd: number
  readonly codec: StageVideoCodec
  readonly container: StageContainer
}

export interface StageDocument {
  readonly schemaVersion: StageSchemaVersion
  readonly id: StageId
  readonly projectId: ProjectId
  readonly title: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly timeline: StageTimeline
  readonly lighting: StageLighting
  readonly reference?: StageReference
  readonly activeShotId: StageShotId
  readonly shots: readonly StageShot[]
  /* v2 增量字段：全部可选，v1 文档迁移后由 normalize 补齐默认。 */
  readonly scene?: StageScene
  readonly animation?: StageAnimation
  readonly sequencer?: StageSequencer
  readonly compositor?: StageCompositor
  readonly reconstruction?: StageReconstruction
  readonly renderSettings?: StageRenderSettings
  readonly exportSettings?: StageExportSettings
}

/** project.json 中的导演台索引项；完整文档按需从 `stage/<id>.json` 加载。 */
export interface StageIndexEntry {
  readonly id: StageId
  readonly title: string
  readonly updatedAt: string
}
