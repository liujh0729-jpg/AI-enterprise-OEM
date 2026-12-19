/**
 * 视频复刻（Remake）契约：参考解析结果、复刻契约与时间轴工程。
 *
 * 持久化：每个复刻工程在项目目录 `remake/<projectId>/` 下保存
 * `replication.json`（参考解析）、`contract.json`（用户确认的复刻契约）与
 * `timeline.json`（合成时间轴）；这三份文档由 `schemaVersion` 统一管理。
 * 本文件只含类型与常量，不含运行时逻辑。
 */

/** 复刻工程文档版本；字段增删必须递增并在 normalize 中迁移。 */
export const REMAKE_SCHEMA_VERSION = 1

export type RemakeSchemaVersion = typeof REMAKE_SCHEMA_VERSION

/** 复刻工程 id：`rmk_<body>`。 */
export type RemakeId = string

/** 镜头边界来源：自动场景检测或用户手动调整。 */
export type ShotBoundarySource = 'scene-detect' | 'manual' | 'uniform'

/** 参考视频中的一个镜头。 */
export interface RemakeShot {
  readonly index: number
  readonly startSec: number
  readonly endSec: number
  readonly boundary: ShotBoundarySource
  /** 运动强度 0..1：相邻帧平均差归一化。 */
  readonly motion: number
  /** 视觉模型的画面描述。 */
  readonly visual: string
  /** 该镜头内的原片台词（来自 ASR）。 */
  readonly caption: string
}

/** 带时间戳的台词（ASR 结果）。 */
export interface RemakeSpeechLine {
  readonly startSec: number
  readonly endSec: number
  readonly speaker: string
  readonly text: string
}

/** 原片音轨构成。 */
export interface RemakeAudioProfile {
  readonly hasVoice: boolean
  readonly hasMusic: boolean
  /** 提取出的音轨相对路径（分析时生成，可删）。 */
  readonly trackFile?: string
}

/** 第 1 层产物：参考解析。 */
export interface ReplicationDocument {
  readonly schemaVersion: RemakeSchemaVersion
  readonly id: RemakeId
  readonly projectId: string
  readonly source: {
    readonly file: string
    readonly sha256: string
    readonly durationSec: number
    readonly fps: number
    readonly width: number
    readonly height: number
  }
  readonly shots: readonly RemakeShot[]
  readonly speech: readonly RemakeSpeechLine[]
  readonly rhythm: {
    readonly cuts: readonly number[]
    /** 逐镜节奏标签，与 shots 一一对应。 */
    readonly pace: readonly ('fast' | 'mid' | 'slow')[]
  }
  readonly audio: RemakeAudioProfile
  readonly analyzedAt: string
}

/** 复刻契约：用户确认保留/替换/重写的部分。 */
export interface RemakeContract {
  readonly schemaVersion: RemakeSchemaVersion
  readonly id: RemakeId
  /** 绑定到哪份解析结果（含其源文件哈希，防止对不上）。 */
  readonly replicationId: RemakeId
  readonly sourceSha256: string
  readonly keep: {
    readonly pacing: boolean
    readonly camera: boolean
    readonly composition: boolean
    readonly music: boolean
    readonly captionStyle: boolean
  }
  readonly replace: {
    /** 新主题/新文案；空表示只换画面不换台词。 */
    readonly brief: string
    readonly language: string
    readonly identityPrompt: string
  }
  /** 画幅：`W:H` 标准比例或 `custom:W:H`。 */
  readonly aspectRatio: string
  /** 用户确认契约时的时间戳。 */
  readonly confirmedAt: string
}

/** 一个分镜条目：映射后的生成计划。 */
export interface RemakeStoryboardEntry {
  readonly shotIndex: number
  readonly startSec: number
  readonly durationSec: number
  readonly camera: string
  readonly subject: string
  readonly action: string
  /** 新台词；空表示该镜无声。 */
  readonly dialogue: string
  readonly prompt: string
  /** 一致性锚点：跨镜统一的人物/产品/场景参考素材 id。 */
  readonly anchorAssetIds: readonly string[]
}

/** 时间轴中的一条媒体条目。 */
export interface RemakeTimelineItem {
  readonly id: string
  readonly kind: 'video' | 'speech' | 'music' | 'subtitle'
  /** 入点（秒）。 */
  readonly startSec: number
  /** 时长（秒）。 */
  readonly durationSec: number
  /** 项目内相对路径。 */
  readonly file: string
  /** 该条目对应的镜头编号（字幕/配音必填，音乐可空）。 */
  readonly shotIndex?: number
  readonly text?: string
  /** 裁剪区间：从源文件哪个位置开始取。 */
  readonly sourceStartSec?: number
}

/** 第 5 层产物：可编辑的合成时间轴。 */
export interface RemakeTimeline {
  readonly schemaVersion: RemakeSchemaVersion
  readonly id: RemakeId
  readonly contractId: RemakeId
  readonly durationSec: number
  readonly fps: number
  readonly items: readonly RemakeTimelineItem[]
  readonly createdAt: string
}
