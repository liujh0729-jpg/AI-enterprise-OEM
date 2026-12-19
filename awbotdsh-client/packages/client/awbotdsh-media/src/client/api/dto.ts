/**
 * 浏览器侧 DTO：宿主 `/api/drama` 兼容适配器实际返回的形状。
 *
 * 领域模型以 `src/contract` 为唯一事实来源（ARCHITECTURE.md §5）；这里只：
 * - 直接复用契约类型（`ModelRef`、`Job`、`JobStatus`、`ToolResult` 等），不另立同义类型；
 * - 声明旧适配器尚未对齐契约的线上形状（工具目录、模型目录、任务行、素材行）。
 * 契约迁移到 `/api/creation/v1` 后，这些线上形状应换成对应的契约 DTO。
 */
import type { ModelRef } from '../../contract/model.js'

/**
 * 契约层的领域类型可直接引用；宿主新旧接口都按同一语义解释它们。
 * `Job` 是规范任务模型，旧适配器的任务行见 {@link ToolTask}。
 */
export type {
  Job,
  JobError,
  JobStatus,
  ModelRef,
  ToolResult,
} from '../../contract/index.js'

/** 一次上传到宿主工作区的文件。 */
export interface UploadedFile {
  readonly relative: string
  readonly url: string
  readonly name: string
  readonly bytes: number
}

/** 模型目录里的一项：`id` 提交给宿主，`name` 展示。 */
export interface ToolModelOption {
  readonly id: string
  readonly name: string
  /** 提供商路由与展示名；媒体选择器列出时才有。 */
  readonly provider?: string
  readonly channel?: string
  /** 宿主声明的模型细节：描述、输入模态、上下文、输出上限。 */
  readonly description?: string
  readonly inputModalities?: readonly string[]
  readonly contextWindow?: number
  readonly maxTokens?: number
}

/** 模型目录按能力分组。 */
export const TOOL_MODEL_KINDS = ['text', 'image', 'video', 'audio', 'music', 'asr', 'vision'] as const

export type ToolModelKind = (typeof TOOL_MODEL_KINDS)[number]

/** 每种能力都有一组可选模型；缺失即空列表。 */
export type ToolModelOptionsByKind = { readonly [K in ToolModelKind]: readonly ToolModelOption[] }

/** 工具页与编辑器共用的模型目录。 */
export interface ToolModelCatalog extends ToolModelOptionsByKind {
  /** 宿主文本默认；没有文本服务时为 `null`。 */
  readonly defaultText: ModelRef | null
  /** 设置里按能力配置的默认模型；缺省即没有配置。 */
  readonly defaults?: Partial<Record<ToolModelKind, string>>
  /** 模型服务不可用时的可见告警；不是请求失败。 */
  readonly error?: string
}

/** 编辑器只关心图片能力与默认值；目录项可以缺失（面板显示空选择器）。 */
export type ImageModelCatalog = Pick<ToolModelCatalog, 'defaults' | 'error'> & {
  readonly image?: readonly ToolModelOption[]
}

/** 编辑器继承的图像模型默认：创作设置与宿主默认。 */
export interface ImageModelDefaults {
  /** 创作设置里的图像模型；空表示“由宿主继承”。 */
  readonly creation: string
  /** 设置 → 模型 发布的宿主默认。 */
  readonly host: string
}

/** 状态接口不可用时的默认值：不猜模型，让编辑器显式报错。 */
export const NO_MODEL_DEFAULTS: ImageModelDefaults = { creation: '', host: '' }

/** 宿主模型目录里的一个渠道及其模型。 */
export interface HostModelProvider {
  readonly id: string
  readonly name: string
  readonly models: readonly ToolModelOption[]
}

/** 宿主模型目录（`/api/drama/models`）。 */
export interface HostModelCatalog {
  readonly providers: readonly HostModelProvider[]
  readonly defaultSelection: ModelRef | null
}

/** 工具目录里的一个表单字段。 */
export interface ToolField {
  readonly key: string
  readonly type: 'text' | 'textarea' | 'number' | 'select' | 'switch' | 'model' | 'upload' | 'box'
  readonly label: LocalizedText
  readonly hint?: LocalizedText
  readonly placeholder?: LocalizedText
  readonly options?: ReadonlyArray<{ readonly value: string; readonly label: LocalizedText }>
  readonly accept?: 'image' | 'video' | 'audio' | 'video-or-image' | 'audio-or-video'
  readonly required?: boolean
  readonly multiple?: boolean
  readonly maxFiles?: number
  readonly modelKind?: ToolModelKind
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly defaultValue?: unknown
  readonly when?: { readonly key: string; readonly equals?: unknown; readonly in?: readonly unknown[] }
  readonly section?: LocalizedText
}

/** 中英成对的文案；语言由页面选择。 */
export interface LocalizedText {
  readonly zh: string
  readonly en: string
}

/** 工具目录里的一项能力。 */
export interface CatalogTool {
  readonly kind: string
  readonly titleKey: string
  readonly descKey: string
  readonly group?: string
  readonly category?: 'image'
  readonly available: boolean
  readonly fields: readonly ToolField[]
}

/** 工具目录里的一个工具组。 */
export interface CatalogGroup {
  readonly id: string
  readonly titleKey: string
  readonly descKey: string
  readonly typeLabelKey: string
  readonly defaultKind: string
}

/** 侧栏导航项：单个工具或一个组。 */
export type CatalogNav =
  | { readonly type: 'tool'; readonly kind: string; readonly titleKey: string }
  | { readonly type: 'group'; readonly id: string; readonly titleKey: string; readonly members: readonly string[] }

/** 工具页读到的执行器目录。 */
export interface ToolCatalog {
  readonly tools: readonly CatalogTool[]
  readonly groups: Readonly<Record<string, CatalogGroup>>
  readonly nav: readonly CatalogNav[]
}

/** 任务状态；`done` 对应契约 {@link JobStatus} 的 `succeeded`。 */
export type ToolTaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

/** 任务进度。 */
export interface ToolTaskProgress {
  readonly done: number
  readonly total: number
  readonly label: string
}

/** 旧适配器的一条工具任务（`/api/drama/tools/tasks` 的元素）。 */
export interface ToolTask {
  readonly id: string
  readonly projectId: string
  readonly kind: string
  readonly taskType: string
  readonly status: ToolTaskStatus
  readonly createdAt: string
  readonly updatedAt: string
  readonly input: Readonly<Record<string, unknown>>
  readonly progress: ToolTaskProgress
  readonly result?: unknown
  readonly error?: string
  readonly log: readonly string[]
}

/** 一个可保存进资产库的创作项目。 */
export interface ProjectOption {
  readonly id: string
  readonly title: string
}

/** 状态接口里本客户端读取的字段；其余字段不解释。 */
export interface ProjectStatePayload {
  readonly projects?: unknown
  readonly settings?: unknown
  readonly modelDefaults?: unknown
}

/** 项目资产库里的一张图片。 */
export interface ProjectAssetImage {
  readonly id: string
  readonly name: string
  readonly relative: string
  readonly kind: string
}

/** 已保存进项目资产库的文档。 */
export interface SavedProjectAsset {
  readonly id: string
  readonly name: string
  readonly relative: string
  readonly bytes: number
  readonly channel: string
}

/** 原始二进制上传请求（宿主只收原始 body，不收 multipart）。 */
export interface AssetUploadRequest {
  readonly url: string
  readonly init: RequestInit
}
