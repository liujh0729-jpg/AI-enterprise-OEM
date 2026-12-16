/**
 * 3D 导演台（Stage）契约：StageDocument 聚合、镜头、角色、关键帧轨道。
 *
 * 持久化：每个导演台一份 JSON，保存在项目目录 `stage/<stageId>.json`，
 * 由 `schemaVersion` 管理版本；项目 `project.json` 只保存 `stageIndex` 索引。
 * 本文档只含类型与常量，不含运行时逻辑；规范化与采样在 `src/stage/domain/`。
 */

import type { ArtifactId, AssetId, ProjectId } from './ids.ts'

/** 导演台文档版本；字段增删必须递增并在 normalize 中提供迁移。 */
export const STAGE_SCHEMA_VERSION = 1

export type StageSchemaVersion = typeof STAGE_SCHEMA_VERSION

/** 导演台 id：`stage_<body>`，与项目内其它 id 一样按前缀解析。 */
export type StageId = string & { readonly __stageId?: never }

export type StageShotId = string
export type StageActorId = string
export type StageJointId = string

/** 支持的时间轴帧率。 */
export const STAGE_FPS_OPTIONS = [24, 25, 30] as const
export type StageFps = (typeof STAGE_FPS_OPTIONS)[number]

/** 一个导演台最多包含的镜头数。 */
export const STAGE_MAX_SHOTS = 30
/** 时间轴时长范围（秒）。 */
export const STAGE_DURATION_RANGE = { min: 1, max: 60 } as const
/** 焦距范围（毫米）。 */
export const STAGE_FOCAL_RANGE = { min: 18, max: 120 } as const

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
}

/** project.json 中的导演台索引项；完整文档按需从 `stage/<id>.json` 加载。 */
export interface StageIndexEntry {
  readonly id: StageId
  readonly title: string
  readonly updatedAt: string
}
