/**
 * SEO 优化：站点体检、关键词、排名、外链、竞品、本地、程序化页面、结构化数据与收录。
 *
 * 字段与枚举对齐平台 `packages/contracts/src/seo.ts`；插件独立运行，不能引用该包，
 * 因此在这里保留同名同义的本地定义。数据分三层来源：
 * - 自有抓取（直接 fetch 站点页面）免费；
 * - DataForSEO（用户自带 Key）付费；
 * - 系统 AI（宿主模型网关）分析。
 * 没有 Key 时如实说明并只做免费部分，不伪造指标。
 */
import type {
  SeoAudit,
  SeoAuditIssue,
  SeoAuditPage,
  SeoFetchStatus,
  SeoKeyword,
  SeoKeywordCluster,
  SeoKeywordSource,
  SeoLinkProspect,
  SeoProgrammaticPage,
  SeoProgrammaticRun,
  SeoProject,
  SeoRankKeyword,
  SeoRankSnapshot,
  SeoRankTracker,
  SeoReport,
  SeoSchemaResult,
  SeoSeverity,
} from './types.ts'

export const SEO_AUDIT_STATUSES = ['PENDING', 'RUNNING', 'DONE', 'FAILED'] as const
export const SEO_SEVERITIES = ['CRITICAL', 'WARNING', 'INFO'] as const
export const SEO_SEVERITY_LABELS: Record<string, string> = {
  CRITICAL: '严重',
  WARNING: '警告',
  INFO: '提示',
}
export const SEO_FETCH_STATUSES = ['OK', 'BLOCKED', 'TIMEOUT', 'NON_HTML', 'ERROR'] as const
export const SEO_DEVICES = ['MOBILE', 'DESKTOP'] as const
export const SEO_DEVICE_LABELS: Record<string, string> = { MOBILE: '移动端', DESKTOP: '桌面端' }
export const SEO_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const
export const SEO_FREQUENCY_LABELS: Record<string, string> = { DAILY: '每天', WEEKLY: '每周', MONTHLY: '每月' }
export const SEO_KEYWORD_SOURCES = ['DATAFORSEO', 'AI', 'GSC'] as const
export const SEO_KEYWORD_SOURCE_LABELS: Record<string, string> = {
  DATAFORSEO: 'DataForSEO',
  AI: 'AI 分析',
  GSC: 'Search Console',
}
export const SEO_KEY_PAGE_ROLES = ['HUB', 'CONTENT', 'MONEY', 'OTHER'] as const
export const SEO_KEY_PAGE_ROLE_LABELS: Record<string, string> = {
  HUB: '枢纽页',
  CONTENT: '内容页',
  MONEY: '成交页',
  OTHER: '其它',
}
export const SEO_RUN_STATUSES = ['PENDING', 'RUNNING', 'DONE', 'FAILED'] as const
export const SEO_PROSPECT_STATUSES = [
  'NEW', 'CONTACTED', 'REPLIED', 'WON', 'REJECTED',
] as const
export const SEO_PROSPECT_STATUS_LABELS: Record<string, string> = {
  NEW: '新线索',
  CONTACTED: '已联系',
  REPLIED: '已回复',
  WON: '已获得',
  REJECTED: '已放弃',
}
export const SEO_SCHEMA_TYPES = ['ARTICLE', 'PRODUCT', 'FAQ', 'ORGANIZATION', 'BREADCRUMB'] as const
export const SEO_SCHEMA_TYPE_LABELS: Record<string, string> = {
  ARTICLE: '文章',
  PRODUCT: '产品',
  FAQ: '常见问题',
  ORGANIZATION: '组织',
  BREADCRUMB: '面包屑',
}

export const SEO_AUDIT_MAX_PAGES = 200
export const SEO_AUDIT_DEFAULT_PAGES = 30

/** 体检问题的展示名；同一 type 在列表与详情里保持一致。 */
export const SEO_ISSUE_LABELS: Record<string, string> = {
  TITLE_MISSING: '缺少标题',
  TITLE_DUPLICATE: '标题重复',
  TITLE_TOO_LONG: '标题过长',
  META_MISSING: '缺少描述',
  H1_MISSING: '缺少 H1',
  H1_MULTIPLE: '多个 H1',
  IMG_ALT_MISSING: '图片缺少 alt',
  CANONICAL_MISSING: '缺少 canonical',
  HTTP_ERROR: '页面无法抓取',
  NOINDEX: '页面被 noindex',
  SLOW_RESPONSE: '响应过慢',
}

/** 一次抓取页面的结果：体检只依赖这些可测字段。 */
export interface SeoPageFetch {
  url: string
  fetchStatus: SeoFetchStatus
  httpStatus: number
  title: string
  metaDescription: string
  canonical: string
  robots: string
  h1: string[]
  wordCount: number
  imageCount: number
  imagesMissingAlt: number
  internalLinks: number
  externalLinks: number
  hasJsonLd: boolean
  bytes: number
  blockingScripts: number
  elapsedMs: number
}

function stripTags (html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' ')
}

function matchAll (html: string, pattern: RegExp): string[] {
  const out: string[] = []
  for (let match = pattern.exec(html); match !== null; match = pattern.exec(html)) out.push(match[1] ?? '')
  return out
}

function attr (tag: string, name: string): string {
  const match = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim()
}

/**
 * 把一次 HTTP 响应原文解析成体检页字段（纯函数，便于测试）。
 * @param url - 请求地址，落库为页面 url。
 * @param httpStatus - HTTP 状态码。
 * @param contentType - 响应头 content-type。
 * @param body - 响应原文。
 * @param elapsedMs - 耗时（毫秒）。
 */
export function parseSeoPage (
  url: string,
  httpStatus: number,
  contentType: string,
  body: string,
  elapsedMs: number,
): SeoPageFetch {
  const isHtml = /html/i.test(contentType) || /<html[\s>]/i.test(body.slice(0, 2000))
  const fetchStatus: SeoFetchStatus = httpStatus === 0
    ? 'ERROR'
    : httpStatus === 403 || httpStatus === 429
      ? 'BLOCKED'
      : httpStatus >= 400
        ? 'ERROR'
        : isHtml
          ? 'OK'
          : 'NON_HTML'
  const html = isHtml ? body : ''
  const head = /<head[\s\S]*?<\/head>/i.exec(html)?.[0] ?? html
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? '').trim()
  const metaTag = /<meta[^>]+name\s*=\s*["']description["'][^>]*>/i.exec(head)?.[0]
    ?? /<meta[^>]+content\s*=\s*["'][^"']*["'][^>]+name\s*=\s*["']description["'][^>]*>/i.exec(head)?.[0]
    ?? ''
  const metaDescription = metaTag ? attr(metaTag, 'content') : ''
  const canonicalTag = /<link[^>]+rel\s*=\s*["']canonical["'][^>]*>/i.exec(head)?.[0] ?? ''
  const canonical = canonicalTag ? attr(canonicalTag, 'href') : ''
  const robotsTag = /<meta[^>]+name\s*=\s*["']robots["'][^>]*>/i.exec(head)?.[0] ?? ''
  const robots = robotsTag ? attr(robotsTag, 'content') : ''
  const h1 = matchAll(html, /<h1[^>]*>([\s\S]*?)<\/h1>/gi).map(item => stripTags(item).replace(/\s+/g, ' ').trim()).filter(Boolean)
  const bodyHtml = /<body[\s\S]*?<\/body>/i.exec(html)?.[0] ?? html
  const text = stripTags(bodyHtml).replace(/\s+/g, ' ').trim()
  const imgTags = matchAll(html, /(<img\b[^>]*>)/gi)
  const imagesMissingAlt = imgTags.filter(tag => !attr(tag, 'alt')).length
  const links = matchAll(html, /(<a\b[^>]*>)/gi).map(tag => attr(tag, 'href')).filter(Boolean)
  const origin = (() => { try { return new URL(url).origin } catch { return '' } })()
  const externalLinks = links.filter(href => /^https?:\/\//i.test(href) && !href.startsWith(origin)).length
  const internalLinks = links.length - externalLinks
  const blockingScripts = matchAll(html, /(<script\b[^>]*>)/gi).filter(tag => !/\b(async|defer|type\s*=\s*["']module)/i.test(tag)).length
  const hasJsonLd = /application\/ld\+json/i.test(html)
  return {
    url,
    fetchStatus,
    httpStatus,
    title,
    metaDescription,
    canonical,
    robots,
    h1,
    wordCount: text.split(/\s+/).filter(Boolean).length,
    imageCount: imgTags.length,
    imagesMissingAlt,
    internalLinks,
    externalLinks,
    hasJsonLd,
    bytes: body.length,
    blockingScripts,
    elapsedMs,
  }
}

/** 单条体检问题：类型、严重度、说明与修复建议。 */
export interface SeoIssue {
  type: string
  severity: SeoSeverity
  detail: string
  fixHint: string
}

/** 从页面字段推导体检问题（纯函数）。 */
export function seoIssuesOf (page: SeoPageFetch, seenTitles: Map<string, string>): SeoIssue[] {
  const issues: SeoIssue[] = []
  if (page.fetchStatus !== 'OK') {
    issues.push({ type: 'HTTP_ERROR', severity: 'CRITICAL', detail: `抓取状态 ${page.fetchStatus}，HTTP ${page.httpStatus}`, fixHint: '确认页面可公开访问、未被防火墙拦截。' })
    return issues
  }
  if (!page.title) issues.push({ type: 'TITLE_MISSING', severity: 'CRITICAL', detail: '页面没有 title', fixHint: '为每个页面写唯一、包含主关键词的标题（≤60 字符）。' })
  else if (page.title.length > 60) issues.push({ type: 'TITLE_TOO_LONG', severity: 'WARNING', detail: `标题 ${page.title.length} 字符`, fixHint: '把标题压到 60 字符内，关键词放前面。' })
  else if (seenTitles.has(page.title)) issues.push({ type: 'TITLE_DUPLICATE', severity: 'WARNING', detail: `与 ${seenTitles.get(page.title)} 标题相同`, fixHint: '每个页面使用不同标题。' })
  else seenTitles.set(page.title, page.url)
  if (!page.metaDescription) issues.push({ type: 'META_MISSING', severity: 'WARNING', detail: '缺少 meta description', fixHint: '补 120~160 字符的描述，突出价值与行动。' })
  if (!page.h1.length) issues.push({ type: 'H1_MISSING', severity: 'WARNING', detail: '页面没有 H1', fixHint: '每页一个 H1，概括页面主题。' })
  if (page.h1.length > 1) issues.push({ type: 'H1_MULTIPLE', severity: 'INFO', detail: `发现 ${page.h1.length} 个 H1`, fixHint: '只保留一个 H1，其余降为 H2。' })
  if (page.imagesMissingAlt) issues.push({ type: 'IMG_ALT_MISSING', severity: 'INFO', detail: `${page.imagesMissingAlt} 张图片缺少 alt`, fixHint: '为图片补描述性的 alt。' })
  if (!page.canonical) issues.push({ type: 'CANONICAL_MISSING', severity: 'INFO', detail: '缺少 canonical', fixHint: '为页面指定 canonical，避免重复内容分散权重。' })
  if (/noindex/i.test(page.robots)) issues.push({ type: 'NOINDEX', severity: 'WARNING', detail: '页面带 noindex', fixHint: '若页面需要被收录，移除 noindex。' })
  if (page.elapsedMs > 3000) issues.push({ type: 'SLOW_RESPONSE', severity: 'WARNING', detail: `响应 ${page.elapsedMs}ms`, fixHint: '优化首屏与后端响应，考虑缓存/CDN。' })
  return issues
}

/** 健康分：从 100 起按问题严重度扣分，最低 0。 */
export function seoHealthScore (issues: Array<{ severity: SeoSeverity }>): number {
  const penalty = issues.reduce((sum, item) => sum + (item.severity === 'CRITICAL' ? 8 : item.severity === 'WARNING' ? 3 : 1), 0)
  return Math.max(0, 100 - penalty)
}

/** 关键词机会分：搜索量越大、难度越低，机会越高（0~100）。 */
export function keywordOpportunity (volume: number | null, difficulty: number | null): number {
  const v = Math.max(0, volume ?? 0)
  const d = Math.max(0, Math.min(100, difficulty ?? 50))
  const demand = Math.min(60, Math.log10(v + 1) * 20)
  return Math.round(Math.min(100, demand + (100 - d) * 0.4))
}

/** 按意图关键词分组：question/transactional/navigational/informational 前缀规则。 */
export function classifyIntent (keyword: string): string {
  const text = keyword.toLowerCase()
  if (/^(怎么|如何|为什么|是什么|how|what|why|does|is)\b/.test(text) || /[?？]/.test(text)) return 'informational'
  if (/(购买|价格|多少钱|buy|price|cheap|deal|优惠)/.test(text)) return 'transactional'
  if (/(官网|下载|登录|login|download|official)/.test(text)) return 'navigational'
  return 'informational'
}

/** 关键词聚类：按意图分组，组名取最高频的首词。 */
export function clusterKeywords (
  rows: Array<{ keyword: string; intent: string }>,
): Array<{ name: string; intent: string; keywords: string[] }> {
  const groups = new Map<string, string[]>()
  for (const row of rows) {
    const intent = row.intent || classifyIntent(row.keyword)
    const list = groups.get(intent) ?? []
    list.push(row.keyword)
    groups.set(intent, list)
  }
  return [...groups.entries()].map(([intent, keywords]) => ({ name: `${intent}（${keywords.length}）`, intent, keywords }))
}

/** 生成结构化数据 JSON-LD（规则式；AI 可再改写）。 */
export function buildJsonLd (type: string, data: { name: string; url: string; description?: string }): string {
  const base: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': type === 'BREADCRUMB' ? 'BreadcrumbList' : type === 'FAQ' ? 'FAQPage' : type.charAt(0) + type.slice(1).toLowerCase(),
    name: data.name,
    url: data.url,
  }
  if (data.description) base.description = data.description
  if (type === 'FAQ') base.mainEntity = []
  return JSON.stringify(base, null, 2)
}

/** 校验 JSON-LD 字符串：必须能解析且带 @context 与 @type。 */
export function validateJsonLd (raw: string): { valid: boolean; issues: string[] } {
  const issues: string[] = []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { valid: false, issues: ['不是合法 JSON'] }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { valid: false, issues: ['JSON-LD 必须是对象'] }
  const row = parsed as Record<string, unknown>
  if (!row['@context']) issues.push('缺少 @context')
  if (!row['@type']) issues.push('缺少 @type')
  return { valid: issues.length === 0, issues }
}

/** 关键词压缩展示：列表只保留前 N 个。 */
export function topKeywords (rows: string[], count = 5): string[] {
  return rows.slice(0, count)
}

/** SEO 子视图集合：与平台 seo-tab 的页签一致（去掉依赖平台 CRM 的部分）。 */
export const SEO_VIEWS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'overview', label: '概览' },
  { value: 'audit', label: '站点体检' },
  { value: 'keywords', label: '关键词' },
  { value: 'rank', label: '排名跟踪' },
  { value: 'competitors', label: '竞品洞察' },
  { value: 'backlinks', label: '外链' },
  { value: 'local', label: '本地 SEO' },
  { value: 'programmatic', label: '程序化页面' },
  { value: 'schema', label: '结构化与收录' },
  { value: 'reports', label: 'SEO 报告' },
]

/** 仅用于类型可达性的导出引用，避免未使用告警把契约字段从构建里删掉。 */
export type SeoEntity =
  | SeoProject
  | SeoAudit
  | SeoAuditPage
  | SeoAuditIssue
  | SeoKeyword
  | SeoKeywordCluster
  | SeoRankTracker
  | SeoRankKeyword
  | SeoRankSnapshot
  | SeoLinkProspect
  | SeoProgrammaticRun
  | SeoProgrammaticPage
  | SeoReport
  | SeoSchemaResult

export type SeoKeywordSourceName = SeoKeywordSource
