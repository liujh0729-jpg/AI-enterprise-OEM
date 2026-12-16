/**
 * 自媒体运营（素材库 / 文案提取与 AI 拆解）的本地数据形状。
 *
 * 只描述本插件自己保存的登记与内容资产：素材原文存放在营销数据目录下的子目录，
 * 数据库里只留相对信息，不保存任何本机绝对路径。
 */

/** 素材来源：本地导入，或其它营销功能登记过来的项目素材 / 内容资产。 */
export type MaterialSource = 'UPLOAD' | 'PROJECT' | 'CONTENT'

/** 素材类型，由文件名与 MIME 归类。 */
export type MaterialKind = 'video' | 'audio' | 'image' | 'text' | 'document' | 'other'

/** 文本提取状态：尚未提取、已就绪、提取失败（失败原因可操作）。 */
export type TextStatus = 'EMPTY' | 'READY' | 'FAILED'

/** 一条登记在素材库里的素材。 */
export interface CreatorMaterial {
  id: number
  title: string
  source: MaterialSource
  kind: MaterialKind
  /** 只保留文件名，不含目录。 */
  fileName: string
  mime: string
  bytes: number
  /** 从素材里读到的文本；未提取时为空。 */
  text: string
  textStatus: TextStatus
  textError: string
  note: string
  /** 是否保存了可预览的原文件。 */
  hasFile: boolean
  createdAt: string
  updatedAt: string
}

/** 由拆解结果保存下来的内容资产。 */
export interface CreatorAsset {
  id: number
  materialId: number
  title: string
  preset: string
  presetLabel: string
  sourceText: string
  result: string
  /** 生成时实际使用的模型（provider/model）；未记录时为空。 */
  model: string
  createdAt: string
  updatedAt: string
}

/** 发布台账里的平台：只保存编码与显示名，不保存平台账号或地址配置。 */
export interface PublishPlatform {
  code: string
  label: string
}

/** 发布状态：草稿、待发布、已发布、已归档。 */
export type PublishStatus = 'draft' | 'ready' | 'published' | 'archived'

/** 一条发布台账记录：内容、平台、状态、计划时间与结果，素材 / 拆解只引用 id。 */
export interface PublishRecord {
  id: number
  title: string
  /** 内容摘要（来自拆解结果或手工填写）。 */
  summary: string
  platform: PublishPlatform
  status: PublishStatus
  /** 计划发布时间（ISO）；未排期时为空串。 */
  plannedAt: string
  /** 发布链接；未发布时为空串。 */
  url: string
  /** 结果备注：数据表现、失败原因或后续动作。 */
  note: string
  /** 关联素材 id（不复制素材内容）。 */
  materialId: number
  /** 关联拆解结果（内容资产）id。 */
  assetId: number
  createdAt: string
  updatedAt: string
}

/** 生成台账导出文件的格式。 */
export type LedgerExportFormat = 'md' | 'txt' | 'json' | 'csv'

/** 台账筛选条件。 */
export interface PublishQuery {
  status?: string
  platform?: string
  keyword?: string
  page?: number
  pageSize?: number
}

/**
 * 本插件的本地数据库（单独一个 JSON 文件，仍放在营销数据目录内）。
 *
 * `version` 是 schema 版本：v2 增加了发布台账；读入旧文件（v1）时台账按空表补齐。
 */
export interface CreatorDatabase {
  version: 2
  counters: { materials: number; assets: number; records: number }
  materials: CreatorMaterial[]
  assets: CreatorAsset[]
  records: PublishRecord[]
}

/** 一套拆解预设：名称、用途说明与提示词。 */
export interface PresetDefinition {
  key: string
  label: string
  hint: string
  system: string
  /** 用 `{text}` 与 `{extra}` 占位。 */
  template: string
}

/** 导出格式。 */
export type ExportFormat = 'txt' | 'srt' | 'md' | 'json'

/** 素材筛选条件。 */
export interface MaterialQuery {
  source?: string
  kind?: string
  /** ISO 时间下界（含）。 */
  from?: string
  /** ISO 时间上界（含）。 */
  to?: string
  keyword?: string
  page?: number
  pageSize?: number
}

/** 分页结果。 */
export interface PageResult<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
  pages: number
}
