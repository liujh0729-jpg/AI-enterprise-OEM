/** 时尚趋势分析 AI 研判的类型定义（融合 StyleWork 的时尚情报 / 趋势企划 / 内容生成模块）。 */

/** 网页搜索/抓取通道；与 `src/collect.ts` 的 `CollectDeps['web']` 同形。 */
export interface TrendWebBridge {
  fetch(request: { url: string }, signal?: AbortSignal): Promise<{
    statusCode: number
    body: { kind: 'html' | 'text'; content: string }
    truncated: boolean
  }>
  search(request: { query: string; maxResults?: number }, signal?: AbortSignal): Promise<{
    sources: ReadonlyArray<{ url: string; title?: string; snippet?: string; summary?: string; publishedAt?: string }>
  }>
}

/** AIPDD 多模态网关（结构由调用处给出，不依赖其它插件的运行时）。 */
export interface TrendAipddMediaGateway {
  api?: {
    apiJson?: (
      ctx: unknown,
      path: string,
      request: { json?: unknown; form?: FormData; signal: AbortSignal; timeoutMs?: number },
    ) => Promise<unknown>
    apiResponse?: (
      ctx: unknown,
      path: string,
      request: { json?: unknown; form?: FormData; signal: AbortSignal; timeoutMs?: number },
    ) => Promise<Response>
    unwrapEnvelope?: (value: unknown) => unknown
    taskIdOf?: (value: unknown) => string | undefined
    pollTask?: (
      ctx: unknown,
      basePath: string,
      taskId: string,
      signal: AbortSignal,
      waitMs?: number,
    ) => Promise<{ taskId: string; status: string; url?: string; body: unknown }>
  }
}

/** 接口能力插件 `awbotdshMediaApi` 里本功能用到的调用面。 */
export interface TrendMediaApiBridge {
  status?: (refresh?: boolean) => Promise<{ enabled?: boolean; resolved?: string | null; channels?: Array<{ available?: boolean }> }>
  imageGenerate?: (
    input: { prompt: string; model?: string; size?: string; count?: number },
    signal: AbortSignal,
  ) => Promise<{ model: string; images: Array<{ url?: string; path?: string }>; taskId?: string }>
  imageEdit?: (
    input: { images: string[]; prompt: string; maskPath?: string; model?: string; size?: string; count?: number },
    signal: AbortSignal,
  ) => Promise<{ model: string; images: Array<{ url?: string; path?: string }>; taskId?: string }>
}

export interface TrendServiceDeps {
  store: {
    snapshot(): { products: readonly import('../types.ts').InsightProduct[] }
    mutate<T>(work: (db: { products: import('../types.ts').InsightProduct[] }) => T | Promise<T>): Promise<T>
  }
  llm: import('../llm.ts').LlmRunner
  web?: TrendWebBridge | undefined
  aipddMedia?: TrendAipddMediaGateway | undefined
  mediaApi?: TrendMediaApiBridge | undefined
  /** AIPDD 网关请求需要宿主 Context。 */
  ctx?: unknown
  /** 平台模型默认值（只读），用于选图/视觉模型。 */
  modelDefaults?: () => Record<string, string>
  /** 读取宿主模型目录（用于挑选视觉模型）；不提供时只用模型默认值。 */
  providerModels?: () => Promise<Array<{ provider: string; models: Array<{ id: string; inputModalities?: string[] }> }>>
  logger?: { info?: (message: string) => void; warn?: (message: string) => void }
}

export interface TrendResearchSource {
  title: string
  url: string
  snippet: string
}

export interface TrendResearchResult {
  topic: string
  sources: TrendResearchSource[]
  markdown: string
  generatedAt: string
  degraded: boolean
  reason?: string
}

export interface TrendVisionDimensions {
  category: string
  silhouette: string
  fabric: string
  pattern: string
  craft: string
  colors: string[]
  length: string
  style: string
}

export interface TrendVisionResult {
  dimensions: TrendVisionDimensions
  searchPhrases: string[]
  markdown: string
  generatedAt: string
  degraded: boolean
  reason?: string
  productId?: number
  source: 'image' | 'text'
}

export interface TrendBrandProductRow {
  id: number
  title: string
  price: number | null
  sales: number | null
  reviews: number | null
  listedAt: string
  url: string
  imageUrl: string
}

export interface TrendBrandResult {
  brand: string
  shop: string
  products: number
  avgPrice: number
  totalSales: number
  newRatio: number
  topProducts: TrendBrandProductRow[]
  markdown: string
  generatedAt: string
  degraded: boolean
  reason?: string
}

export interface TrendReportDimension {
  name: string
  value: string
}

export interface TrendReportAnalysisResult {
  category: string
  dimensions: TrendReportDimension[]
  markdown: string
  generatedAt: string
}

export interface TrendSharedMetrics {
  colors: string[]
  items: string[]
  silhouettes: string[]
}

export interface TrendReportCompareResult {
  shared: TrendSharedMetrics
  productOnly: TrendSharedMetrics
  reportOnly: TrendSharedMetrics
  markdown: string
  generatedAt: string
}

export type TrendDeriveMode = 'color' | 'detail' | 'fabric' | 'silhouette' | 'fusion'

export interface TrendDeriveImage {
  url?: string
  path?: string
}

export interface TrendDeriveResult {
  mode: TrendDeriveMode
  prompt: string
  commented: string
  commentary: string
  images: TrendDeriveImage[]
  degraded: boolean
  reason?: string
  generatedAt: string
}

export interface TrendDisplayPlanResult {
  theme: string
  markdown: string
  prompt: string
  images: TrendDeriveImage[]
  degraded: boolean
  reason?: string
  generatedAt: string
}
