/**
 * 招标信息查询：按选中的公开数据源做网页检索，取回候选页面后用宿主模型抽取结构化行。
 * 只处理公开页面，不绕过登录；每个来源的数据都标注来源名与链接。
 */
import type { LlmRunner } from '../llm.ts'
import { fetchUrlIssue } from '../shared/url-policy.ts'
import type { TenderRow, TenderSource } from './types.ts'

export interface TenderWeb {
  fetch(request: { url: string }, signal?: AbortSignal): Promise<{
    statusCode: number
    body: { kind: 'html' | 'text'; content: string }
    truncated: boolean
  }>
  search(request: { query: string; maxResults?: number }, signal?: AbortSignal): Promise<{
    sources: ReadonlyArray<{ url: string; title?: string; snippet?: string; summary?: string; publishedAt?: string }>
  }>
}

export interface TenderDeps {
  web: TenderWeb
  llm: LlmRunner
}

/** 每个来源最多取的候选页数：控制抓取与模型成本。 */
const PAGES_PER_SOURCE = 3
const PAGE_CHARS = 12_000
const ROWS_PER_PAGE = 10

export interface TenderQuery {
  keyword: string
  sources: TenderSource[]
  region?: string
  days?: number
  limit?: number
}

export interface TenderSearchResult {
  rows: TenderRow[]
  sources: Array<{ key: string; name: string; pages: number; rows: number; error: string }>
  warnings: string[]
}

function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function money(value: unknown): number | null {
  // 数值按「元」解释并统一换算成万元（与「120万元」这类字符串同口径）。
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 ? Math.round(value / 10_000 * 100) / 100 : null
  }
  if (typeof value !== 'string') return null
  const clean = value.replace(/[,，\s]/g, '')
  const match = clean.match(/(\d+(?:\.\d+)?)\s*(亿|万)?/)
  if (!match) return null
  const base = Number(match[1])
  if (!Number.isFinite(base)) return null
  const unit = match[2]
  const amount = unit === '亿' ? base * 100_000_000 : unit === '万' ? base * 10_000 : base
  // 统一换算为「万元」，便于表格比较。
  return Math.round(amount / 10_000 * 100) / 100
}

function dateText(value: unknown): string {
  const raw = text(value, 40)
  if (!raw) return ''
  const parsed = Date.parse(raw.replace(/[年./]/g, '-').replace(/月/g, '-').replace(/日/g, ''))
  if (!Number.isFinite(parsed)) return raw
  // 按本地日期分量输出：toISOString 会把本地零点的日期倒推到前一天（UTC）。
  const date = new Date(parsed)
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 模型返回的 JSON 行统一收敛成 TenderRow；缺项目名称的行丢弃。 */
export function normalizeTenderRows(value: unknown, source: TenderSource): TenderRow[] {
  const list = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).items)
    ? (value as Record<string, unknown>).items as unknown[]
    : []
  const rows: TenderRow[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const projectName = text(row.projectName ?? row.project_name ?? row.title, 300)
    if (!projectName) continue
    rows.push({
      projectName,
      purchaser: text(row.purchaser ?? row.buyer, 200),
      agency: text(row.agency, 200),
      region: text(row.region ?? row.area, 80),
      category: text(row.category ?? row.industry, 80),
      budget: money(row.budget ?? row.amount),
      announceAt: dateText(row.announceAt ?? row.announce_at ?? row.publishDate ?? row.publishedAt),
      deadline: dateText(row.deadline ?? row.bidDeadline ?? row.endDate),
      sourceName: text(row.sourceName, 120) || source.name,
      sourceUrl: text(row.sourceUrl ?? row.url, 500),
      summary: text(row.summary ?? row.remark, 1000),
      contact: text(row.contact, 300),
    })
    if (rows.length >= ROWS_PER_PAGE) break
  }
  return rows
}

/** 招标行的表头定义：本地与云端落表共用（key 与列类型对齐平台建列口径）。 */
export const TENDER_FIELDS: Array<{ name: string; key: string; type: 'text' | 'number' | 'date' | 'url' }> = [
  { name: '项目名称', key: 'project_name', type: 'text' },
  { name: '采购人', key: 'purchaser', type: 'text' },
  { name: '代理机构', key: 'agency', type: 'text' },
  { name: '地区', key: 'region', type: 'text' },
  { name: '类别', key: 'category', type: 'text' },
  { name: '预算(万元)', key: 'budget', type: 'number' },
  { name: '发布时间', key: 'announce_at', type: 'date' },
  { name: '截止时间', key: 'deadline', type: 'date' },
  { name: '来源', key: 'source_name', type: 'text' },
  { name: '来源链接', key: 'source_url', type: 'url' },
  { name: '摘要', key: 'summary', type: 'text' },
  { name: '联系方式', key: 'contact', type: 'text' },
]

/** 把 TenderRow 映射成落表键值（与 TENDER_FIELDS 一一对应）。 */
export function tenderRowData(row: TenderRow): Record<string, unknown> {
  return {
    project_name: row.projectName,
    purchaser: row.purchaser,
    agency: row.agency,
    region: row.region,
    category: row.category,
    budget: row.budget ?? '',
    announce_at: row.announceAt,
    deadline: row.deadline,
    source_name: row.sourceName,
    source_url: row.sourceUrl,
    summary: row.summary,
    contact: row.contact,
  }
}

export class TenderService {
  constructor(private readonly deps: TenderDeps) {}

  /**
   * 多源检索招标信息。
   * @param query - 关键词、选中的来源、可选地区与时间窗。
   * @returns 合并去重后的行、各来源统计与告警。
   */
  async search(query: TenderQuery, signal?: AbortSignal): Promise<TenderSearchResult> {
    const keyword = query.keyword.trim().slice(0, 120)
    if (!keyword) throw new Error('请填写查询关键词，如「智慧园区 建设」')
    if (!query.sources.length) throw new Error('请至少勾选一个数据源')
    const region = (query.region ?? '').trim()
    const cutoff = query.days && query.days > 0 ? Date.now() - query.days * 86_400_000 : 0
    const limit = Math.min(200, Math.max(1, Math.floor(query.limit ?? 60)))
    const rows: TenderRow[] = []
    const stats: TenderSearchResult['sources'] = []
    const warnings: string[] = []
    const seen = new Set<string>()
    for (const source of query.sources) {
      signal?.throwIfAborted()
      const stat = { key: source.key, name: source.name, pages: 0, rows: 0, error: '' }
      try {
        const searchQuery = `${source.name}${region ? ' ' + region : ''} ${keyword} 招标公告`
        const found = await this.deps.web.search({ query: searchQuery, maxResults: PAGES_PER_SOURCE * 2 }, signal)
        const candidates = found.sources
          .filter(item => /^https?:\/\//i.test(item.url) && fetchUrlIssue(item.url) === null)
          .slice(0, PAGES_PER_SOURCE)
        for (const candidate of candidates) {
          signal?.throwIfAborted()
          if (rows.length >= limit) break
          try {
            const page = await this.deps.web.fetch({ url: candidate.url }, signal)
            stat.pages += 1
            const body = page.body.content.slice(0, PAGE_CHARS)
            const extracted = await this.extract({ keyword, region, source, url: candidate.url, title: candidate.title ?? '', snippet: candidate.snippet ?? candidate.summary ?? '', body }, signal)
            for (const row of extracted) {
              const key = `${row.projectName}|${row.purchaser}`.toLowerCase()
              if (seen.has(key)) continue
              if (cutoff && row.announceAt) {
                const at = Date.parse(row.announceAt)
                if (Number.isFinite(at) && at < cutoff) continue
              }
              seen.add(key)
              if (!row.sourceUrl) row.sourceUrl = candidate.url
              rows.push(row)
              stat.rows += 1
            }
          } catch (error) {
            if (signal?.aborted) throw error
            warnings.push(`${source.name} 页面处理失败：${error instanceof Error ? error.message : String(error)}`)
          }
        }
      } catch (error) {
        if (signal?.aborted) throw error
        stat.error = error instanceof Error ? error.message : String(error)
      }
      stats.push(stat)
    }
    return { rows: rows.slice(0, limit), sources: stats, warnings }
  }

  private async extract(
    input: { keyword: string; region: string; source: TenderSource; url: string; title: string; snippet: string; body: string },
    signal?: AbortSignal,
  ): Promise<TenderRow[]> {
    const reply = await this.deps.llm.complete({
      system: [
        '你是招标信息抽取助手。从给定网页文本中提取招标 / 采购公告条目，输出 JSON 数组，不要任何解释。',
        '每项字段：projectName 项目名称、purchaser 采购人、agency 代理机构、region 地区、category 类别、budget 预算（原文，如「120万元」）、announceAt 发布时间、deadline 截止时间、summary 摘要、contact 联系方式、sourceUrl 该条目的详情链接（可为空）。',
        '只提取与关键词相关的条目；网页没有招标条目时输出 []。宁缺毋滥，不要编造字段值。',
      ].join('\n'),
      user: [
        `关键词：${input.keyword}${input.region ? `；地区：${input.region}` : ''}`,
        `数据源：${input.source.name}（${input.source.url}）`,
        `页面标题：${input.title}`,
        `页面链接：${input.url}`,
        input.snippet ? `检索摘要：${input.snippet}` : '',
        '网页正文：',
        input.body,
      ].filter(Boolean).join('\n'),
      maxTokens: 2400,
      signal,
    })
    return normalizeTenderRows(parseJsonArray(reply), input.source)
  }
}

/** 从模型回复中取第一个合法 JSON 数组 / 对象；失败时返回空数组而不是整次查询失败。 */
export function parseJsonArray(reply: string): unknown {
  const raw = reply.trim()
  const candidates: string[] = []
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) candidates.push(fenced[1].trim())
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start >= 0 && end > start) candidates.push(raw.slice(start, end + 1))
  const objectStart = raw.indexOf('{')
  const objectEnd = raw.lastIndexOf('}')
  if (objectStart >= 0 && objectEnd > objectStart) candidates.push(raw.slice(objectStart, objectEnd + 1))
  candidates.push(raw)
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown
    } catch {
      continue
    }
  }
  return []
}
