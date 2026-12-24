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
  const match = clean.match(/(-?\d+(?:\.\d+)?)\s*(亿|万)?/)
  if (!match) return null
  const base = Number(match[1])
  // 金额不能为负：负值说明抽取错了，宁可不计也不把 "-5万" 当成 +5。
  if (!Number.isFinite(base) || base < 0) return null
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
    budget: row.budget,
    announce_at: row.announceAt,
    deadline: row.deadline,
    source_name: row.sourceName,
    source_url: row.sourceUrl,
    summary: row.summary,
    contact: row.contact,
  }
}

/** 企业信息：用于给招标行打契合度分。留空的项不参与评分。 */
export interface CompanyProfile {
  /** 企业名称。 */
  name?: string
  /** 主营业务 / 擅长领域，如「智慧交通 软件运维」。 */
  business?: string
  /** 地区，如「江苏」。 */
  region?: string
  /** 项目金额下限（万元）。 */
  minBudget?: number
  /** 项目金额上限（万元）。 */
  maxBudget?: number
  /** 资质 / 关键词要求，如「信息系统 集成」。 */
  qualifications?: string
}

export interface MatchedTenderRow extends TenderRow {
  /** 0-100 分。 */
  fitScore: number
  /** 命中说明，逐条可核对。 */
  reasons: string[]
  /** 需要人工核实的点。 */
  toVerify: string[]
}

function splitTerms(value: string): string[] {
  return value.split(/[\s,，、;；/]+/).map(term => term.trim()).filter(term => term.length >= 2)
}

function hitTerms(haystack: string, terms: string[]): string[] {
  const lower = haystack.toLowerCase()
  return terms.filter(term => lower.includes(term.toLowerCase()))
}

/**
 * 按企业信息给招标行打契合度分（纯规则，可解释）：
 * 业务关键词 40、资质关键词 20、地区 20、金额区间 20，满分 100。
 * 未提供的企业项不扣分，按已提供项的总分折算成百分制。
 */
export function matchTenderRow(row: TenderRow, profile: CompanyProfile): MatchedTenderRow {
  const business = splitTerms(profile.business ?? '')
  const qualifications = splitTerms(profile.qualifications ?? '')
  const text = [row.projectName, row.category, row.summary].join(' ')
  let score = 0
  let total = 0
  const reasons: string[] = []
  const toVerify: string[] = []

  if (business.length) {
    total += 40
    const hits = hitTerms(text, business)
    if (hits.length) {
      score += 40 * Math.min(1, hits.length / Math.min(3, business.length))
      reasons.push(`业务匹配：${hits.join('、')}`)
    }
  }
  if (qualifications.length) {
    total += 20
    const hits = hitTerms(text, qualifications)
    if (hits.length) {
      score += 20 * Math.min(1, hits.length / Math.min(2, qualifications.length))
      reasons.push(`资质关键词：${hits.join('、')}`)
    } else {
      toVerify.push('未在公告中看到资质关键词，需核对资格条件')
    }
  }
  if (profile.region) {
    total += 20
    if (row.region && row.region.includes(profile.region.trim())) {
      score += 20
      reasons.push(`地区匹配：${row.region}`)
    }
  }
  if (profile.minBudget !== undefined || profile.maxBudget !== undefined) {
    total += 20
    const min = profile.minBudget ?? 0
    const max = profile.maxBudget ?? Number.POSITIVE_INFINITY
    if (row.budget !== null && row.budget >= min && row.budget <= max) {
      score += 20
      reasons.push(`金额匹配：${row.budget} 万元在期望区间`)
    }
  }
  if (row.budget === null) toVerify.push('公告未给出预算，需进入详情核对')
  const fitScore = total ? Math.round(score / total * 100) : 0
  if (!row.deadline) toVerify.push('未识别投标截止时间，需核对公告原文')
  return { ...row, fitScore, reasons, toVerify }
}

/** 批量匹配并按契合度降序；同分保持原顺序。 */
export function matchTenderRows(rows: TenderRow[], profile: CompanyProfile): MatchedTenderRow[] {
  return rows
    .map(row => matchTenderRow(row, profile))
    .sort((a, b) => b.fitScore - a.fitScore)
}

/**
 * 企业中标画像：把检索到的行按企业名过滤（中标方/项目名包含企业名），
 * 生成时间、地区、行业、金额段分布。纯统计，不调用模型。
 */
export interface AwardOverview {
  company: string
  total: number
  totalAmount: number
  byYear: Record<string, number>
  byRegion: Array<{ name: string; count: number }>
  byCategory: Array<{ name: string; count: number }>
  byAmount: Array<{ band: string; count: number }>
  topProjects: TenderRow[]
}

export function awardOverview(company: string, rows: TenderRow[]): AwardOverview {
  const key = company.trim()
  const hit = rows.filter(row => key && (row.purchaser.includes(key) || row.projectName.includes(key) || row.summary.includes(key)))
  const byYear: Record<string, number> = {}
  const regions: string[] = []
  const categories: string[] = []
  let totalAmount = 0
  const bands = { '100 万以下': 0, '100~500 万': 0, '500~1000 万': 0, '1000~5000 万': 0, '5000 万以上': 0, 未给出: 0 }
  for (const row of hit) {
    const year = row.announceAt.slice(0, 4)
    if (year) byYear[year] = (byYear[year] ?? 0) + 1
    if (row.region) regions.push(row.region)
    if (row.category) categories.push(row.category)
    const amount = row.budget
    if (amount === null) bands.未给出 += 1
    else {
      totalAmount += amount
      if (amount < 100) bands['100 万以下'] += 1
      else if (amount < 500) bands['100~500 万'] += 1
      else if (amount < 1000) bands['500~1000 万'] += 1
      else if (amount < 5000) bands['1000~5000 万'] += 1
      else bands['5000 万以上'] += 1
    }
  }
  const toPairs = (values: string[]): Array<{ name: string; count: number }> => {
    const counts = new Map<string, number>()
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }))
  }
  return {
    company: key,
    total: hit.length,
    totalAmount: Math.round(totalAmount * 100) / 100,
    byYear,
    byRegion: toPairs(regions),
    byCategory: toPairs(categories),
    byAmount: Object.entries(bands).filter(([, count]) => count > 0).map(([band, count]) => ({ band, count })),
    topProjects: [...hit].sort((a, b) => (b.budget ?? 0) - (a.budget ?? 0)).slice(0, 10),
  }
}
export interface AwardRecord {
  projectName: string
  /** 行业或类别。 */
  category?: string
  /** 金额（万元）。 */
  amount?: number | null
  /** 地区。 */
  region?: string
}

export interface InferredProfile {
  profile: CompanyProfile
  /** 推断依据，逐条可核对。 */
  evidence: string[]
  /** 数据量等限制说明。 */
  caveats: string[]
}

function topValues(values: string[], limit = 3): string[] {
  const counts = new Map<string, number>()
  for (const value of values) {
    const key = value.trim()
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([key]) => key)
}

function median(values: number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] ?? 0 : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2)
}

/**
 * 从历史中标记录推断企业画像（纯规则）：主营业务取高频类别/项目关键词，
 * 地区取高频，金额区间取中位数的 0.5~2 倍。记录不足时如实给出 caveat。
 */
export function inferProfile(name: string, records: AwardRecord[]): InferredProfile {
  const evidence: string[] = []
  const caveats: string[] = []
  const categories = records.map(record => record.category ?? '').filter(Boolean)
  const fromNames = records.flatMap(record => record.projectName.split(/[\s，,、]+/)).filter(token => token.length >= 2)
  const business = [...new Set([...topValues(categories), ...topValues(fromNames, 2)])].slice(0, 4).join(' ')
  if (business) evidence.push(`主营业务来自 ${records.length} 条记录的类别与项目名高频词`)
  const region = topValues(records.map(record => record.region ?? ''), 1)[0] ?? ''
  if (region) evidence.push(`主要地区：${region}`)
  const amounts = records.map(record => record.amount).filter((amount): amount is number => typeof amount === 'number' && amount > 0)
  const profile: CompanyProfile = { name }
  if (business) profile.business = business
  if (region) profile.region = region
  if (amounts.length) {
    const mid = median(amounts)
    profile.minBudget = Math.round(mid * 0.5)
    profile.maxBudget = Math.round(mid * 2)
    evidence.push(`金额区间按中标中位数 ${mid} 万元的 0.5~2 倍推算`)
  }
  if (records.length < 3) caveats.push('记录少于 3 条，画像仅供参考，建议补充更多中标记录')
  if (!amounts.length) caveats.push('没有金额数据，未推断金额区间')
  return { profile, evidence, caveats }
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
