/**
 * 招标文件解析与审查：招标原文 → 结构化要点（要求清单、评分办法、时间节点）
 * → 合规性 / 歧视性 / 排他性 / 完整性 / 前后矛盾审查 → 可导出报告。
 * 只用宿主模型，不依赖外部数据 API。项目记录存 <DSH_HOME>/awbotdsh-ecosystem/tender-reviews.json。
 */
import { join } from 'node:path'
import type { LlmRunner } from '../llm.ts'
import { pluginRoot } from '../settings.ts'
import { JsonDatabase } from '../shared/json-database.ts'
import { fetchUrlIssue } from '../shared/url-policy.ts'
import type { TenderWeb } from './tender-service.ts'
import { buildDocx, paragraphsFromMarkdown } from './docx.ts'
import type { TenderFinding, TenderRequirement, TenderReview, TenderReviewProject } from './types.ts'

interface ReviewDb {
  version: 1
  nextId: number
  projects: TenderReviewProject[]
}

const MAX_PROJECTS = 200
const MAX_TEXT = 400_000

export const TENDER_REVIEW_PROMPT = [
  '你是资深招投标顾问，精通《招标投标法》《招标投标法实施条例》《政府采购法》及公平竞争审查规则。',
  '请解析并审查下面这份招标文件，输出 JSON 对象（不要任何解释）：',
  '{',
  '  "basics": { "项目名称": "", "项目编号": "", "采购人": "", "代理机构": "", "预算": "", "地区": "", "采购方式": "", "开标时间": "" },',
  '  "requirements": [ { "category": "资格条件|评分办法|技术需求|商务要求|废标条款|时间节点|其他", "text": "要求要点", "level": "强制|重要|参考" } ],',
  '  "scoring": "评分办法要点摘要（评标方法、分值构成、关键加分项）",',
  '  "timeline": "关键时间节点（公告、文件获取、答疑、投标截止、开标等，一行一个）",',
  '  "findings": [ { "kind": "合规|歧视性|排他性|评分办法|完整性|矛盾|风险", "severity": "致命|严重|提示", "location": "条款或章节", "detail": "问题说明", "suggestion": "修改或应对建议" } ],',
  '  "conclusion": "总体结论：是否影响投标、主要风险与建议"',
  '}',
  '审查要点：',
  '- 合规：是否违反招标投标法及其实施条例、政府采购法（如公告期限、答疑时限、评标专家、保证金上限）。',
  '- 歧视性 / 排他性：是否限定特定品牌、特定地区、特定所有制、不合理资质或业绩门槛、指向性参数。',
  '- 评分办法：分值设置是否合理、主观分是否过大、是否与需求不匹配、是否有明显倾向。',
  '- 完整性：资格、技术、商务、评标、合同等章节是否齐全，附件与格式要求是否明确。',
  '- 矛盾：前后口径、金额、时间、资格条件是否相互冲突。',
  '字段缺失时留空字符串，不要编造；findings 至少逐条给出有依据的问题，没有问题就输出空数组。',
].join('\n')

function reviewFile(): string {
  return join(pluginRoot(), 'tender-reviews.json')
}

function emptyDb(): ReviewDb {
  return { version: 1, nextId: 1, projects: [] }
}

function text(value: unknown, max = 2000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 来源页 HTML 转可读正文：去脚本/样式，块级标签换行，压缩空白；只需可见文本。 */
function pageHtmlToText(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table|section|article|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function basicsOf(value: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const label = text(key, 60)
    const content = text(raw, 500)
    if (label && content) out[label] = content
  }
  return out
}

function requirementsOf(value: unknown): TenderRequirement[] {
  if (!Array.isArray(value)) return []
  const list: TenderRequirement[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const content = text(row.text, 1000)
    if (!content) continue
    const level = row.level === '强制' || row.level === '参考' ? row.level : '重要'
    list.push({ category: text(row.category, 40) || '其他', text: content, level })
  }
  return list.slice(0, 300)
}

function findingsOf(value: unknown): TenderFinding[] {
  if (!Array.isArray(value)) return []
  const list: TenderFinding[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const detail = text(row.detail, 2000)
    if (!detail) continue
    const severity = row.severity === '致命' || row.severity === '提示' ? row.severity : '严重'
    list.push({
      kind: text(row.kind, 40) || '风险',
      severity,
      location: text(row.location, 200),
      detail,
      suggestion: text(row.suggestion, 1000),
    })
  }
  const rank = { 致命: 0, 严重: 1, 提示: 2 } as const
  return list.sort((a, b) => rank[a.severity] - rank[b.severity]).slice(0, 200)
}

function normalizeReview(raw: unknown): TenderReview | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  return {
    basics: basicsOf(row.basics),
    requirements: requirementsOf(row.requirements),
    scoring: text(row.scoring, 8000),
    timeline: text(row.timeline, 8000),
    findings: findingsOf(row.findings),
    conclusion: text(row.conclusion, 4000),
    createdAt: text(row.createdAt, 40),
    updatedAt: text(row.updatedAt, 40),
  }
}

function normalizeProject(raw: unknown): TenderReviewProject | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const id = Math.floor(Number(row.id) || 0)
  if (id <= 0) return null
  return {
    id,
    title: text(row.title, 200) || `招标解析 ${id}`,
    tenderText: typeof row.tenderText === 'string' ? row.tenderText.slice(0, MAX_TEXT) : '',
    review: normalizeReview(row.review),
    previousReview: normalizeReview(row.previousReview),
    model: text(row.model, 200),
    createdAt: text(row.createdAt, 40),
    updatedAt: text(row.updatedAt, 40),
  }
}

function normalizeDb(raw: unknown): ReviewDb {
  const input = raw && typeof raw === 'object' ? raw as Partial<ReviewDb> : {}
  const projects = Array.isArray(input.projects)
    ? input.projects.map(normalizeProject).filter((item): item is TenderReviewProject => Boolean(item))
    : []
  const nextId = Math.max(Number(input.nextId) || 1, projects.reduce((max, item) => Math.max(max, item.id), 0) + 1)
  return { version: 1, nextId, projects }
}

export class TenderReviewService {
  private readonly db: JsonDatabase<ReviewDb>

  constructor(private readonly deps: { llm: LlmRunner; web?: TenderWeb }, file: string = reviewFile()) {
    this.db = new JsonDatabase<ReviewDb>({
      file,
      label: '招标解析审查库',
      empty: emptyDb,
      normalize: normalizeDb,
      cap: db => {
        if (db.projects.length > MAX_PROJECTS) db.projects.splice(0, db.projects.length - MAX_PROJECTS)
      },
    })
  }

  init(): Promise<void> {
    return this.db.init()
  }

  list(): Array<Omit<TenderReviewProject, 'tenderText' | 'review'> & {
    hasReview: boolean
    requirementCount: number
    findingCount: number
    fatalCount: number
  }> {
    return this.db.get().projects
      .map(({ tenderText: _text, review, ...rest }) => ({
        ...rest,
        hasReview: Boolean(review),
        requirementCount: review?.requirements.length ?? 0,
        findingCount: review?.findings.length ?? 0,
        fatalCount: review?.findings.filter(item => item.severity === '致命').length ?? 0,
      }))
      .sort((a, b) => b.id - a.id)
  }

  get(id: number): TenderReviewProject {
    const found = this.db.get().projects.find(project => project.id === id)
    if (!found) throw new Error(`招标解析项目 #${id} 不存在`)
    return structuredClone(found)
  }

  create(input: { title?: unknown; tenderText?: unknown }): Promise<TenderReviewProject> {
    const tenderText = typeof input.tenderText === 'string' ? input.tenderText.slice(0, MAX_TEXT) : ''
    if (!tenderText.trim()) throw new Error('请先粘贴或导入招标文件原文')
    return this.db.mutate((db) => {
      const now = new Date().toISOString()
      const project: TenderReviewProject = {
        id: db.nextId++,
        title: text(input.title, 200) || `招标解析 ${db.nextId - 1}`,
        tenderText,
        review: null,
        previousReview: null,
        model: '',
        createdAt: now,
        updatedAt: now,
      }
      db.projects.push(project)
      return structuredClone(project)
    })
  }

  /** 抓取公开来源页并转成招标正文；失败时上抛可行动错误，不建空项目。 */
  async importFromUrl(input: { title?: unknown; url?: unknown }): Promise<TenderReviewProject> {
    const url = typeof input.url === 'string' ? input.url.trim().slice(0, 500) : ''
    if (!/^https?:\/\//i.test(url)) throw new Error('请填写 http/https 来源链接')
    const issue = fetchUrlIssue(url)
    if (issue) throw new Error(`该链接不可抓取：${issue}`)
    if (!this.deps.web) throw new Error('当前环境没有可用的网页抓取能力')
    const page = await this.deps.web.fetch({ url })
    if (page.statusCode >= 400) throw new Error(`来源页返回 ${page.statusCode}，请打开链接确认后再试`)
    const raw = page.body.content
    const body = page.body.kind === 'html' ? pageHtmlToText(raw) : raw
    if (!body.trim()) throw new Error('来源页没有可读正文（可能需登录或由脚本渲染）')
    const project = await this.create({ title: input.title || body.split('\n')[0]?.slice(0, 80) || '导入的招标', tenderText: `${body.slice(0, MAX_TEXT)}\n\n来源：${url}` })
    return project
  }

  update(id: number, patch: { title?: unknown; text?: unknown }): Promise<TenderReviewProject> {    return this.db.mutate((db) => {
      const project = db.projects.find(item => item.id === id)
      if (!project) throw new Error(`招标解析项目 #${id} 不存在`)
      if (typeof patch.text === 'string') project.tenderText = patch.text.slice(0, MAX_TEXT)
      if (typeof patch.title === 'string' && patch.title.trim()) project.title = patch.title.trim().slice(0, 200)
      project.updatedAt = new Date().toISOString()
      return structuredClone(project)
    })
  }

  remove(id: number): Promise<{ id: number; deleted: true }> {
    return this.db.mutate((db) => {
      const index = db.projects.findIndex(item => item.id === id)
      if (index < 0) throw new Error(`招标解析项目 #${id} 不存在`)
      db.projects.splice(index, 1)
      return { id, deleted: true as const }
    })
  }

  /**
   * 解析并审查招标文件：一次模型调用同时产出要点清单与审查发现。
   * 模型回复解析失败时抛错且不改动项目已有结果。
   */
  async analyze(id: number, signal?: AbortSignal): Promise<TenderReviewProject> {
    const project = this.get(id)
    if (!project.tenderText.trim()) throw new Error('招标原文为空，无法解析')
    const reply = await this.deps.llm.complete({
      system: TENDER_REVIEW_PROMPT,
      user: ['招标文件原文：', project.tenderText.slice(0, 120_000)].join('\n'),
      maxTokens: 8000,
      signal,
    })
    const parsed = parseReview(reply)
    if (!parsed) throw new Error('模型没有返回可解析的审查结果，请重试')
    const model = (() => {
      try { return `${this.deps.llm.selection().provider}/${this.deps.llm.selection().model}` } catch { return '' }
    })()
    const now = new Date().toISOString()
    const review: TenderReview = { ...parsed, createdAt: now, updatedAt: now }
    return this.db.mutate((db) => {
      const target = db.projects.find(item => item.id === id)
      if (!target) throw new Error(`招标解析项目 #${id} 不存在`)
      // 重新解析时保留上一版，便于对比条款变化；首次解析不留空版本。
      if (target.review) target.previousReview = target.review
      target.review = review
      target.model = model
      target.updatedAt = now
      return structuredClone(target)
    })
  }

  /** 最近一次重新解析与上一版的差异；没有上一版时返回 null。 */
  diff(id: number): ReviewDiff | null {
    const project = this.get(id)
    if (!project.previousReview || !project.review) return null
    return diffReviews(project.previousReview, project.review)
  }

  /** 导出审查报告：Markdown 或 Word。 */
  export(id: number, format: string): { filename: string; type: string; body: string | Uint8Array } {
    const project = this.get(id)
    if (!project.review) throw new Error('该项目还没有审查结果，请先解析')
    const markdown = reviewMarkdown(project)
    const safe = project.title.replace(/[\\/:*?"<>|]/g, '_')
    if (format === 'word' || format === 'docx') {
      return {
        filename: `${safe}-审查报告.docx`,
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        body: buildDocx(paragraphsFromMarkdown(markdown), `${project.title} 招标文件审查报告`),
      }
    }
    return { filename: `${safe}-审查报告.md`, type: 'text/markdown; charset=utf-8', body: markdown }
  }
}

/** 从模型回复中取出第一个合法 JSON 对象并归一成 TenderReview；失败返回 null。 */
export function parseReview(reply: string): Omit<TenderReview, 'createdAt' | 'updatedAt'> | null {
  const raw = reply.trim()
  const candidates: string[] = []
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) candidates.push(fenced[1].trim())
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(raw.slice(start, end + 1))
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object') continue
      const review = normalizeReview({ ...parsed, createdAt: '', updatedAt: '' })
      if (review) {
        const { createdAt: _c, updatedAt: _u, ...rest } = review
        return rest
      }
    } catch {
      continue
    }
  }
  return null
}

const SEVERITY_MARK: Record<string, string> = { 致命: '🔴', 严重: '🟠', 提示: '🔵' }

/** 两次解析结果的变化：新增/消失的要求与审查发现，按文本比对。 */
export interface ReviewDiff {
  requirements: { added: string[]; removed: string[] }
  findings: { added: string[]; removed: string[] }
  scoringChanged: boolean
  timelineChanged: boolean
}

export function diffReviews(before: TenderReview | null, after: TenderReview | null): ReviewDiff {
  const names = (review: TenderReview | null, pick: (review: TenderReview) => string[]): Set<string> =>
    new Set(review ? pick(review) : [])
  const delta = (left: Set<string>, right: Set<string>): { added: string[]; removed: string[] } => ({
    added: [...right].filter(item => !left.has(item)),
    removed: [...left].filter(item => !right.has(item)),
  })
  return {
    requirements: delta(names(before, r => r.requirements.map(item => item.text)), names(after, r => r.requirements.map(item => item.text))),
    findings: delta(names(before, r => r.findings.map(item => `${item.kind}｜${item.detail}`)), names(after, r => r.findings.map(item => `${item.kind}｜${item.detail}`))),
    scoringChanged: (before?.scoring ?? '') !== (after?.scoring ?? ''),
    timelineChanged: (before?.timeline ?? '') !== (after?.timeline ?? ''),
  }
}

/** 审查报告的 Markdown 全文。 */
export function reviewMarkdown(project: TenderReviewProject): string {
  const review = project.review
  if (!review) return `# ${project.title}\n\n（尚无审查结果）`
  const basics = Object.entries(review.basics).map(([key, value]) => `- **${key}**：${value}`)
  const groups = new Map<string, TenderRequirement[]>()
  for (const item of review.requirements) {
    groups.set(item.category, [...(groups.get(item.category) ?? []), item])
  }
  const requirementBlocks: string[] = []
  for (const [category, items] of groups) {
    requirementBlocks.push(`### ${category}`, ...items.map(item => `- [${item.level}] ${item.text}`), '')
  }
  const findingBlocks = review.findings.map(item => [
    `### ${SEVERITY_MARK[item.severity] ?? ''} ${item.severity}｜${item.kind}${item.location ? `｜${item.location}` : ''}`,
    item.detail,
    item.suggestion ? `> 建议：${item.suggestion}` : '',
    '',
  ].filter(Boolean).join('\n'))
  return [
    `# ${project.title} · 招标文件审查报告`,
    '',
    `- 生成时间：${review.createdAt || ''}`,
    project.model ? `- 使用模型：${project.model}` : '',
    '',
    '## 一、项目基本信息',
    basics.length ? basics.join('\n') : '（未识别到）',
    '',
    '## 二、评分办法要点',
    review.scoring || '（未识别到）',
    '',
    '## 三、关键时间节点',
    review.timeline || '（未识别到）',
    '',
    '## 四、要求清单',
    requirementBlocks.length ? requirementBlocks.join('\n') : '（未识别到）',
    '## 五、审查发现',
    findingBlocks.length ? findingBlocks.join('\n') : '（未发现问题）',
    '## 六、总体结论',
    review.conclusion || '（未给出）',
    '',
  ].filter(part => part !== '').join('\n')
}
