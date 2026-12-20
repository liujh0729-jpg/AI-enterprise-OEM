/**
 * 工作流市场（Comfy Cloud 创意社区）的只读契约。
 *
 * 平台接口 `/enterprise/community/*` 返回的信封与字段在这里收窄成插件能用的最小形状；
 * 卡片不带工作流正文，正文只在详情里出现。
 */

/** 市场内容来源：本机 ComfyUI 已保存/官方模板，或 Comfy Cloud 创意社区。 */
export type MarketSource = 'local' | 'cloud'

/** 工作流卡片：列表页只回这些字段。 */
export interface MarketWorkflowCard {
  /** 稳定标识：本机来源是文件路径，云端来源是社区 code。 */
  readonly id: string
  readonly title: string
  readonly summary: string
  /** 分类键与显示名。 */
  readonly category: string
  readonly categoryLabel: string
  readonly groupLabel: string
  readonly tags: readonly string[]
  /** image / video / audio / 3d / llm 等媒体类型。 */
  readonly mediaType: string
  /** 是否能直接在本机运行（云端 api 格式）。 */
  readonly runnable: boolean
  /** 封面地址（可能有多个）；空数组表示没有封面。 */
  readonly covers: readonly string[]
  readonly author: string
  readonly runCount: number
  readonly likeCount: number
  readonly updatedAt: string
}

/** 详情：卡片字段加上完整说明与工作流正文。 */
export interface MarketWorkflowDetail extends MarketWorkflowCard {
  readonly description: string
  /** ComfyUI UI/save 格式的工作流 JSON。 */
  readonly workflow: Record<string, unknown>
  /** 可调参数槽位说明（云端来源才有）。 */
  readonly slots: readonly MarketSlot[]
}

/** 一个可覆盖的参数槽位。 */
export interface MarketSlot {
  readonly key: string
  readonly label: string
  readonly type: string
  readonly defaultValue: string | number | null
  readonly options: readonly string[]
  readonly required: boolean
}

/** 市场列表查询。 */
export interface MarketQuery {
  readonly source: MarketSource
  readonly keyword: string
  readonly category: string
  readonly sort: MarketSort
  readonly page: number
  readonly pageSize: number
}

/** 排序：推荐 / 热门 / 最新。 */
export type MarketSort = 'recommend' | 'hot' | 'new'

/** 分页结果。 */
export interface MarketPage {
  readonly items: readonly MarketWorkflowCard[]
  readonly total: number
  readonly page: number
}

/** Comfy Cloud Key 的状态：只回掩码与是否已设置。 */
export interface CloudKeyStatus {
  readonly configured: boolean
  readonly masked: string
}

/** 市场标签页：全部/分类/已下载。 */
export interface MarketTab {
  readonly key: string
  readonly label: string
  readonly count: number
}

/** 下载结果：写到 ComfyUI 的哪个相对路径，是否覆盖了同名文件。 */
export interface MarketDownloadResult {
  readonly path: string
  readonly overwritten: boolean
}

/** 没有封面时使用的默认封面文案：黑底白字。 */
export const MARKET_DEFAULT_COVER_TEXT = 'AIPDD'
