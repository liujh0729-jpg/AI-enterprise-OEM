/**
 * 项目领域契约：Project / Source / Style / Episode / Beat / CanvasGraph / NodeConfig。
 *
 * 身份规则：Beat 使用稳定 beatId；index 只表达顺序，重排或插入不得改变身份。
 * 绑定规则：Beat 只保存 groupId / primaryArtifactId，不保存任何文件路径。
 */

import type { Binding } from './artifact.ts'
import type { ArtifactGroupId, AssetId, BeatId, EpisodeId, ProjectId } from './ids.ts'

/** 持久化文档版本；project.json / canvas.json / node-configs.json 共用同一版本号。 */
export const SCHEMA_VERSION = 1

export type SchemaVersion = typeof SCHEMA_VERSION

export type SourceKind = 'novel' | 'text' | 'outline'

/** 源文：可移植项目聚合内的文本，不引用宿主绝对路径。 */
export interface Source {
  readonly kind: SourceKind
  readonly title: string
  readonly text: string
  readonly importedAt: string
}

export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9'

/** 创作风格；参考素材按 id 引用，便于移动项目。 */
export interface Style {
  readonly presetId: string
  readonly name: string
  readonly prompt: string
  readonly negativePrompt?: string
  readonly aspectRatio: AspectRatio
  readonly referenceAssetIds: readonly AssetId[]
}

export const PROJECT_STAGES = [
  'source',
  'breakdown',
  'beats',
  'frames',
  'videos',
  'audio',
  'compose',
  'export',
] as const

export type ProjectStage = (typeof PROJECT_STAGES)[number]

export type StageState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export type StageStatus = Readonly<Record<ProjectStage, StageState>>

export type ScriptStatus = 'draft' | 'generating' | 'ready' | 'failed'

/** 节点/调用的显式参数；生成参数解析顺序的第一级。 */
export type NodeParams = Readonly<Record<string, string | number | boolean>>

export type CanvasNodeKind =
  | 'source'
  | 'episode'
  | 'beat'
  | 'prompt'
  | 'frame'
  | 'video'
  | 'audio'
  | 'music'
  | 'enhance'
  | 'export'

export interface CanvasNode {
  readonly nodeId: string
  readonly kind: CanvasNodeKind
  readonly label?: string
  readonly x: number
  readonly y: number
  readonly configId?: string
}

export interface CanvasEdge {
  readonly edgeId: string
  readonly from: string
  readonly to: string
}

export interface CanvasViewport {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

export interface CanvasGraph {
  readonly schemaVersion: SchemaVersion
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
  readonly viewport?: CanvasViewport
}

/** 画布节点配置：显式参数优先于项目覆盖与默认值。 */
export interface NodeConfig {
  readonly nodeId: string
  readonly kind: CanvasNodeKind
  readonly params: NodeParams
  readonly updatedAt: string
}

export interface PromptOverride {
  readonly prompt?: string
  readonly negativePrompt?: string
  readonly params?: NodeParams
}

/** Beat 绑定槽：只引用候选组与主选，不引用文件。 */
export interface BeatBindings {
  readonly firstFrame?: Binding
  readonly video?: Binding
  readonly audio?: Binding
  readonly music?: Binding
}

export interface Beat {
  /** 稳定标识：重排、插入、移动集内位置都不改变它。 */
  readonly beatId: BeatId
  /** 集内顺序，仅用于排序；不得作为身份或绑定键。 */
  readonly index: number
  readonly dialogue?: string
  readonly narration?: string
  readonly scene: string
  readonly durationMs: number
  readonly promptOverride?: PromptOverride
  readonly bindings: BeatBindings
}

export interface Episode {
  readonly episodeId: EpisodeId
  readonly index: number
  readonly title: string
  readonly story: string
  readonly scriptStatus: ScriptStatus
  readonly beats: readonly Beat[]
}

/** 可移植聚合；`project.json` 为权威文档，按 schemaVersion 原子替换写入。 */
export interface Project {
  readonly schemaVersion: SchemaVersion
  readonly projectId: ProjectId
  readonly title: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly source: Source
  readonly style: Style
  readonly stages: StageStatus
  readonly episodes: readonly Episode[]
  readonly canvas: CanvasGraph
  readonly assetIds: readonly AssetId[]
  readonly artifactGroupIds: readonly ArtifactGroupId[]
}
