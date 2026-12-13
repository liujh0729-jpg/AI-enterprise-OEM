import type {
  InsightFrequency,
  InsightPurpose,
  InsightRunStatus,
  InsightScope,
  InsightSourceKind,
} from './types.ts'

/** 两个工具共用一套采集模式，但配置按采集目的分治（同平台侧口径）。 */
export const SCOPES: readonly InsightScope[] = ['hotspot', 'trend']
export const SCOPE_LABELS: Record<InsightScope, string> = {
  hotspot: '全域内容热点分析',
  trend: '流行趋势分析',
}

export const PURPOSES: readonly InsightPurpose[] = [
  'hotspot',
  'trend-element',
  'trend-color',
  'trend-commercial',
]
export const PURPOSE_LABELS: Record<InsightPurpose, string> = {
  hotspot: '内容互动热度',
  'trend-element': '趋势·元素',
  'trend-color': '趋势·色彩',
  'trend-commercial': '趋势·商业选品',
}
export const PURPOSE_SCOPES: Record<InsightPurpose, InsightScope> = {
  hotspot: 'hotspot',
  'trend-element': 'trend',
  'trend-color': 'trend',
  'trend-commercial': 'trend',
}

export function purposesInScope(scope: InsightScope): InsightPurpose[] {
  return PURPOSES.filter(purpose => PURPOSE_SCOPES[purpose] === scope)
}

export function scopeOfPurpose(purpose: InsightPurpose): InsightScope {
  return PURPOSE_SCOPES[purpose]
}

export const SOURCE_KINDS: readonly InsightSourceKind[] = [
  'platformSearch',
  'topic',
  'creator',
  'ecomList',
  'shopPage',
  'customSite',
]
export const SOURCE_KIND_LABELS: Record<InsightSourceKind, string> = {
  platformSearch: '平台搜索页',
  topic: '平台话题页',
  creator: '博主主页',
  ecomList: '电商搜索列表页',
  shopPage: '电商店铺列表页',
  customSite: '自定义网站源头',
}
export const SOURCE_KIND_SCOPES: Record<InsightSourceKind, InsightScope | 'both'> = {
  platformSearch: 'hotspot',
  topic: 'hotspot',
  creator: 'hotspot',
  ecomList: 'trend',
  shopPage: 'trend',
  customSite: 'both',
}

export function kindsInScope(scope: InsightScope): InsightSourceKind[] {
  return SOURCE_KINDS.filter(kind => SOURCE_KIND_SCOPES[kind] === scope || SOURCE_KIND_SCOPES[kind] === 'both')
}

export function defaultPurposeForKind(kind: InsightSourceKind, scope: InsightScope): InsightPurpose {
  if (kind === 'ecomList' || kind === 'shopPage') return 'trend-element'
  if (kind === 'customSite') return scope === 'trend' ? 'trend-element' : 'hotspot'
  return 'hotspot'
}

export const SOCIAL_PLATFORMS = ['xiaohongshu', 'toutiao', 'douyin', 'weixin', 'shipinhao', 'weibo', 'bilibili', 'zhihu'] as const
export const ECOM_PLATFORMS = ['taobao', 'tmall', 'jd', 'pinduoduo', '1688', 'douyinxiao'] as const

export const PLATFORM_LABELS: Record<string, string> = {
  xiaohongshu: '小红书',
  toutiao: '头条',
  douyin: '抖音',
  weixin: '微信公众号',
  shipinhao: '视频号',
  weibo: '微博',
  bilibili: 'B站',
  zhihu: '知乎',
  taobao: '淘宝',
  tmall: '天猫',
  jd: '京东',
  pinduoduo: '拼多多',
  '1688': '1688',
  douyinxiao: '抖音小店',
  custom: '自定义站点',
  unknown: '未知来源',
}

export const PAGE_OBJECTS = ['search', 'topic', 'creator', 'list', 'shop', 'custom'] as const
export const PAGE_OBJECT_LABELS: Record<string, string> = {
  search: '关键词搜索页',
  topic: '话题页',
  creator: '博主主页',
  list: '搜索/类目列表页',
  shop: '店铺列表页',
  custom: '自定义页面',
}

export const FREQUENCIES: readonly InsightFrequency[] = ['manual', 'daily', 'weekly']
export const FREQUENCY_LABELS: Record<InsightFrequency, string> = {
  manual: '仅手动',
  daily: '每天一次',
  weekly: '每周一次',
}

export const RUN_STATUS_LABELS: Record<InsightRunStatus, string> = {
  RUNNING: '执行中',
  SUCCESS: '成功',
  PARTIAL: '部分成功',
  FAILED: '失败',
  SKIPPED: '跳过',
}

/** 阶段 key 的唯一来源是 contracts.generated.ts（STAGE_KEYS），这里不再自持一份。 */

/** 打分权重集中声明，便于后续按账号调整。 */
export const SCORE_DEFAULTS = {
  interaction: 45,
  growth: 25,
  crossPlatform: 15,
  contentCount: 15,
  growthUp: 0.2,
  growthSprint: 0.8,
  growthDown: -0.2,
  peakPercentile: 0.9,
} as const

export const PRICE_BANDS = [
  { band: '0-50', min: 0, max: 50 },
  { band: '50-100', min: 50, max: 100 },
  { band: '100-200', min: 100, max: 200 },
  { band: '200-500', min: 200, max: 500 },
  { band: '500-1000', min: 500, max: 1000 },
  { band: '1000+', min: 1000, max: null },
] as const

export const COLLECTION_LIMITS = {
  maxItemsPerRun: 20,
  maxItemsPerRunLimit: 50,
  fetchBytes: 120_000,
  searchMaxResults: 8,
} as const

/** 本地库保留上限：超出后按最旧记录滚动淘汰，避免快照与页面越用越慢。 */
export const STORE_LIMITS = {
  contents: 20_000,
  products: 20_000,
  runs: 2000,
  reports: 500,
} as const

export function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] || platform || '未知来源'
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 校验采集 URL 模板：只允许 http/https，替换 `{keyword}` 后必须仍是非空 URL；
 * 拒绝路径穿越与盘符写法，避免把本地路径当网址。
 */
export function validateUrlTemplate(template: string, keyword = ''): string | null {
  const raw = template.trim()
  if (!raw) return 'URL 模板不能为空'
  if (!/^https?:\/\//i.test(raw)) return 'URL 模板必须以 http:// 或 https:// 开头'
  if (raw.includes('..')) return 'URL 模板不能包含 ..'
  if (/^[a-zA-Z]:/.test(raw.replace(/^https?:\/\//i, ''))) return 'URL 模板不能包含盘符路径'
  if (raw.includes('{keyword}') && !keyword.trim()) return 'URL 模板含 {keyword}，请填写关键词'
  const resolved = raw.split('{keyword}').join(encodeURIComponent(keyword.trim()))
  return isHttpUrl(resolved) ? null : 'URL 模板替换后不是合法网址'
}

export function resolveUrlTemplate(template: string, keyword: string): string {
  return template.trim().split('{keyword}').join(encodeURIComponent(keyword.trim()))
}
