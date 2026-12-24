/**
 * 线索智能：意向词分层、可解释评分、去重、反馈学习与模型抽取。
 *
 * 思路熔炼自获客类技能包（意向词包/需求分层/评分理由/四道去重/跟进状态机/
 * 事实与分析分离），不引入它们指定的第三方数据 API：
 * - 文本与候选线索来自 AWBotDSH 自己的采集（内置 Chromium、抖音官方 CLI、网页读取）。
 * - 语义抽取与理由生成走模型网关（用户在面板选择 provider::model）。
 * - 客户池保存在本地状态库，可导出到数字资产本地仓库。
 *
 * 评分分两层：规则层（可复现、无模型）给出基础分与命中理由；
 * 模型层只在用户主动点「AI 提取」时补充 needType / angle，不改写规则分。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { HubIntelLead } from './hub-store.ts'
import type { TextSelection } from '../types.ts'

/** 意向词分层：strong 权重最高，weak 只做提示。 */
export type IntentTier = 'strong' | 'medium' | 'weak'

export const INTENT_WEIGHTS: Record<IntentTier, number> = { strong: 18, medium: 10, weak: 4 }

export interface IntentPack {
  key: string
  name: string
  strong: string[]
  medium: string[]
  weak: string[]
  /** 该行业常见的需求类型，供模型与规则归类。 */
  needTypes: string[]
}

/** 通用词包：任意行业都适用的求购/咨询信号。 */
export const GENERAL_PACK: IntentPack = {
  key: 'general',
  name: '通用',
  strong: ['怎么买', '哪里买', '报价', '多少钱', '价格', '采购', '询价', '求购', '定制', '代理', '加盟', '批发', '厂家', '供应商', '联系方式', '现货'],
  medium: ['推荐', '对比', '哪个好', '靠谱', '质量', '售后', '安装', '预算', '方案', '合作', '试用', '样品'],
  weak: ['怎么选', '了解一下', '有人吗', '求助', '攻略', '测评', '避坑'],
  needTypes: ['求购', '询价', '代理', '定制'],
}

/** 行业词包：前三层意向词 + 该行业常见需求类型。 */
export const INDUSTRY_PACKS: IntentPack[] = [
  {
    key: 'decoration', name: '装修建材',
    strong: ['装修公司', '全包半包', '报价单', '量房', '施工队', '材料采购', '包工包料'],
    medium: ['装修', '设计图', '效果图', '预算', '工期', '翻新', '改造', '软装'],
    weak: ['风格', '灵感', '案例', '晒家'],
    needTypes: ['装修施工', '设计', '材料'],
  },
  {
    key: 'education', name: '教育培训',
    strong: ['报名', '招生', '学费', '试听', '一对一', '班课', '考证'],
    medium: ['课程', '培训', '辅导', '老师', '成绩', '提分', '规划'],
    weak: ['资料', '经验', '自学', '分享'],
    needTypes: ['报班', '试听', '咨询'],
  },
  {
    key: 'manufacturing', name: '制造加工',
    strong: ['代工', '开模', '打样', '批量', '交期', 'OEM', 'ODM', '来图加工'],
    medium: ['加工', '生产', '工厂', '产能', '质检', '工艺', '材质'],
    weak: ['原理', '科普', '对比'],
    needTypes: ['代工', '打样', '批量采购'],
  },
  {
    key: 'software', name: '软件企业服务',
    strong: ['私有化部署', '定制开发', '系统对接', 'API', '报价', '实施', '运维'],
    medium: ['系统', '软件', 'SaaS', '数字化', '集成', '解决方案', 'demo'],
    weak: ['教程', '开源', '评测'],
    needTypes: ['定制开发', '采购', '集成'],
  },
  {
    key: 'foreign-trade', name: '外贸',
    strong: ['FOB', 'CIF', 'MOQ', 'lead time', 'quotation', 'inquiry', 'sample order', 'OEM'],
    medium: ['supplier', 'manufacturer', 'price list', 'catalog', 'certificate', 'shipping'],
    weak: ['trend', 'guide', 'comparison'],
    needTypes: ['询盘', '样品', '代理'],
  },
  {
    key: 'catering', name: '餐饮加盟',
    strong: ['加盟费', '开店', '选址', '供应链', '物料', '培训支持'],
    medium: ['加盟', '品牌', '门店', '菜品', '设备', '运营'],
    weak: ['探店', '测评', '攻略'],
    needTypes: ['加盟', '设备采购', '供应链'],
  },
  {
    key: 'medical', name: '医疗健康',
    strong: ['预约', '挂号', '就诊', '体检套餐', '处方', '问诊'],
    medium: ['医院', '医生', '科室', '康复', '治疗', '咨询'],
    weak: ['科普', '症状', '经验'],
    needTypes: ['预约', '咨询'],
  },
  {
    key: 'engineering', name: '工程项目',
    strong: ['招标', '投标', '中标', '标书', '资质', '总包', '分包', '监理'],
    medium: ['项目', '工程', '预算', '造价', '验收', '甲方', '乙方'],
    weak: ['案例', '规范', '学习'],
    needTypes: ['投标', '分包', '设备供应'],
  },
]

export function allPacks (): IntentPack[] {
  return [GENERAL_PACK, ...INDUSTRY_PACKS]
}

export function packByKey (key: string): IntentPack | undefined {
  return allPacks().find(pack => pack.key === key)
}

/** 命中一条意向词，记录所属包、层级与权重。 */
export interface IntentHit {
  word: string
  tier: IntentTier
  pack: string
}

/** 在文本里匹配词包；同一词只记一次，长词优先（避免「装修」吃掉「装修公司」）。 */
export function matchIntentWords (text: string, packs: IntentPack[]): IntentHit[] {
  const lower = text.toLowerCase()
  const seen = new Set<string>()
  const matched: string[] = []
  const hits: IntentHit[] = []
  for (const pack of packs) {
    const tiers: Array<[IntentTier, string[]]> = [['strong', pack.strong], ['medium', pack.medium], ['weak', pack.weak]]
    for (const [tier, words] of tiers) {
      for (const word of [...words].sort((a, b) => b.length - a.length)) {
        const key = word.toLowerCase()
        if (seen.has(key) || !lower.includes(key)) continue
        // 已被更长的命中词包含时不再重复计数（「装修公司」命中后跳过「装修」）。
        if (matched.some(longer => longer.includes(key))) continue
        seen.add(key)
        matched.push(key)
        hits.push({ word, tier, pack: pack.key })
      }
    }
  }
  return hits
}

/** 规范化文本：去空白、统一小写与全角符号，用于去重键。 */
export function normalizeText (value: string): string {
  return value
    .toLowerCase()
    .replace(/[\uff01-\uff5e]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[^0-9a-z\u4e00-\u9fff]+/g, '')
}

/** 联系方式清洗：去掉常见分隔符，保留数字/字母/邮箱字符。 */
export function normalizeContact (value: string): string {
  const trimmed = value.trim()
  const email = trimmed.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)
  if (email) return email[0].toLowerCase()
  const digits = trimmed.replace(/[^0-9a-zA-Z]/g, '')
  return digits.toLowerCase()
}

/** 去重键：有联系方式按联系方式，否则按「平台 + 名字 + 原话摘要」。 */
export function dedupeKeyOf (input: { platform?: string | undefined; name?: string | undefined; contact?: string | undefined; quote?: string | undefined }): string {
  const contact = normalizeContact(input.contact ?? '')
  if (contact.length >= 5) return 'c:' + contact
  return 'q:' + normalizeText((input.platform ?? '') + '|' + (input.name ?? '') + '|' + (input.quote ?? '').slice(0, 60))
}

/** 评分输入：原文与结构化字段。 */
export interface ScoreInput {
  quote: string
  contact?: string | undefined
  region?: string | undefined
  amount?: number | undefined
  stage?: HubIntelLead['stage'] | undefined
  hits: IntentHit[]
  /** 反馈学习得到的词权重调整（词 → 加减分），由 feedbackAdjustments 计算。 */
  adjustments?: Record<string, number> | undefined
}

export interface ScoreResult {
  score: number
  grade: HubIntelLead['grade']
  level: HubIntelLead['intentLevel']
  reasons: string[]
}

/** 采购阶段加分：越接近成交阶段越优先。 */
export const STAGE_BONUS: Record<string, number> = {
  INTENT: 6, TENDER: 10, NEGOTIATION: 12, AWARDED: 14, CONTRACT: 16,
}

const GRADES: Array<[number, HubIntelLead['grade']]> = [[70, 'A'], [45, 'B'], [0, 'C']]

export function gradeOf (score: number): HubIntelLead['grade'] {
  return (GRADES.find(([min]) => score >= min) ?? [0, 'C'])[1]
}

export function levelOf (hits: IntentHit[]): HubIntelLead['intentLevel'] {
  if (hits.some(hit => hit.tier === 'strong')) return 'HIGH'
  if (hits.some(hit => hit.tier === 'medium')) return 'MEDIUM'
  return 'LOW'
}

/**
 * 规则评分（0-100，封顶）：意向词权重 + 联系方式 + 地区 + 金额 + 采购阶段。
 * 每条加分都写进 reasons，保证分数可解释。
 */
export function scoreLead (input: ScoreInput): ScoreResult {
  let score = 0
  const reasons: string[] = []
  const seen = new Set<string>()
  for (const hit of input.hits) {
    if (seen.has(hit.word)) continue
    seen.add(hit.word)
    const base = INTENT_WEIGHTS[hit.tier]
    const adjust = input.adjustments?.[hit.word] ?? 0
    score += base + adjust
    reasons.push(`命中${hit.tier === 'strong' ? '强' : hit.tier === 'medium' ? '中' : '弱'}意向词「${hit.word}」+${base}${adjust ? `（反馈 ${adjust > 0 ? '+' : ''}${adjust}）` : ''}`)
  }
  const contact = normalizeContact(input.contact ?? '')
  if (contact.length >= 5) { score += 15; reasons.push('留有可联系的方式 +15') }
  if ((input.region ?? '').trim()) { score += 5; reasons.push('有明确地区 +5') }
  if (Number.isFinite(input.amount) && (input.amount ?? 0) > 0) { score += 10; reasons.push('有明确金额 +10') }
  const stageBonus = STAGE_BONUS[input.stage ?? '']
  if (stageBonus) { score += stageBonus; reasons.push(`采购阶段「${input.stage}」+${stageBonus}`) }
  if (!reasons.length) reasons.push('没有命中意向词：只作为线索候选保留')
  const capped = Math.max(0, Math.min(100, Math.round(score)))
  return { score: capped, grade: gradeOf(capped), level: levelOf(input.hits), reasons }
}

/**
 * 反馈学习：按词统计标注结果，GOOD 加正分、BAD 减分、MAYBE 不调。
 * 每个词最多 ±6，且至少需要 2 条同类标注才生效，避免单条噪声。
 */
export function feedbackAdjustments (
  feedback: Array<{ leadId: number; label: 'GOOD' | 'BAD' | 'MAYBE' }>,
  leads: Array<Pick<HubIntelLead, 'id' | 'intentWords'>>
): Record<string, number> {
  const byLead = new Map(leads.map(lead => [lead.id, lead]))
  const tally = new Map<string, { good: number; bad: number }>()
  for (const item of feedback) {
    const lead = byLead.get(item.leadId)
    if (!lead || item.label === 'MAYBE') continue
    for (const word of lead.intentWords) {
      const entry = tally.get(word) ?? { good: 0, bad: 0 }
      if (item.label === 'GOOD') entry.good += 1
      else entry.bad += 1
      tally.set(word, entry)
    }
  }
  const out: Record<string, number> = {}
  for (const [word, entry] of tally) {
    const total = entry.good + entry.bad
    if (total < 2) continue
    const delta = Math.round(6 * (entry.good - entry.bad) / total)
    if (delta !== 0) out[word] = delta
  }
  return out
}

/** 泛词改写：把「推荐/哪个好」之类的泛词补成带场景的检索词。 */
export function rewriteQuery (raw: string, industry?: string): string {
  const text = raw.trim()
  if (!text) return ''
  const pack = industry ? packByKey(industry) : undefined
  const scene = pack?.needTypes[0] ?? '供应商'
  const vague = /^(推荐|哪个好|怎么选|求推荐|有没有)/
  return vague.test(text) ? `${text.replace(vague, '').trim() || scene} ${scene} 报价 联系方式` : `${text} ${scene}`.trim()
}

// ---------------------------------------------------------------------------
// 线索池操作：导入（去重合并）、列表、跟进状态机、反馈、导出。
// ---------------------------------------------------------------------------

const LEAD_STATUSES: Array<HubIntelLead['status']> = ['NEW', 'CONTACTED', 'REPLIED', 'QUALIFIED', 'WON', 'LOST', 'DROPPED']

/** 跟进状态机：只允许向前推进或回到丢失/搁置，避免误标回退。 */
export const STATUS_FLOW: Record<HubIntelLead['status'], HubIntelLead['status'][]> = {
  NEW: ['CONTACTED', 'DROPPED'],
  CONTACTED: ['REPLIED', 'LOST', 'DROPPED'],
  REPLIED: ['QUALIFIED', 'LOST', 'DROPPED'],
  QUALIFIED: ['WON', 'LOST', 'DROPPED'],
  WON: [],
  LOST: ['CONTACTED'],
  DROPPED: ['CONTACTED'],
}

export function canTransition (from: HubIntelLead['status'], to: HubIntelLead['status']): boolean {
  return from === to || (STATUS_FLOW[from] ?? []).includes(to)
}

function isStatus (value: unknown): value is HubIntelLead['status'] {
  return typeof value === 'string' && (LEAD_STATUSES as string[]).includes(value)
}

export interface LeadInput {
  source?: string | undefined
  platform?: string | undefined
  name?: string | undefined
  contact?: string | undefined
  region?: string | undefined
  industry?: string | undefined
  quote?: string | undefined
  stage?: HubIntelLead['stage'] | undefined
  amount?: number | undefined
  needType?: string | undefined
  angle?: string | undefined
}

/** 归一化外部输入：只用提供的字段，不编造；阶段只接受已知值。 */
export function normalizeLeadInput (raw: Record<string, unknown>, fallbackIndustry: string): LeadInput {
  const stage = typeof raw.stage === 'string' && Object.hasOwn(STAGE_BONUS, raw.stage) ? raw.stage as HubIntelLead['stage'] : ''
  const amount = Number(raw.amount)
  return {
    source: String(raw.source ?? '').trim(),
    platform: String(raw.platform ?? '').trim(),
    name: String(raw.name ?? '').trim(),
    contact: String(raw.contact ?? '').trim(),
    region: String(raw.region ?? '').trim(),
    industry: String(raw.industry ?? fallbackIndustry).trim() || fallbackIndustry,
    quote: String(raw.quote ?? raw.text ?? '').trim(),
    stage,
    amount: Number.isFinite(amount) && amount > 0 ? amount : undefined,
    needType: String(raw.needType ?? '').trim(),
    angle: String(raw.angle ?? '').trim(),
  }
}

/** 把一批输入评分并合并进线索池：同键合并（保留旧状态与备注，补全新字段）。 */
export function mergeLeads (
  existing: HubIntelLead[],
  incoming: LeadInput[],
  packs: IntentPack[],
  adjustments: Record<string, number>,
  nextId: () => number,
  now: string
): { created: number; merged: number; leads: HubIntelLead[] } {
  const pool = existing.map(lead => ({ ...lead }))
  const index = new Map(pool.map(lead => [lead.dedupeKey, lead]))
  let created = 0
  let merged = 0
  for (const input of incoming) {
    const hits = matchIntentWords([input.quote, input.needType].filter(Boolean).join(' '), packs)
    const result = scoreLead({
      quote: input.quote ?? '', contact: input.contact, region: input.region, amount: input.amount,
      stage: input.stage, hits, adjustments,
    })
    const key = dedupeKeyOf(input)
    const prior = index.get(key)
    if (prior) {
      merged += 1
      prior.score = Math.max(prior.score, result.score)
      prior.grade = gradeOf(prior.score)
      prior.intentLevel = result.level
      prior.intentWords = [...new Set([...prior.intentWords, ...hits.map(hit => hit.word)])]
      for (const field of ['source', 'platform', 'name', 'contact', 'region', 'industry', 'quote', 'needType', 'angle'] as const) {
        const value = input[field]
        if (value && !prior[field]) prior[field] = value
      }
      if (input.stage && !prior.stage) prior.stage = input.stage
      if (input.amount && !prior.amount) prior.amount = input.amount
      prior.scoreReasons = [...new Set([...prior.scoreReasons, ...result.reasons])].slice(0, 12)
      prior.updatedAt = now
      continue
    }
    const lead: HubIntelLead = {
      id: nextId(), source: input.source ?? '', platform: input.platform ?? '', name: input.name ?? '',
      contact: input.contact ?? '', region: input.region ?? '', industry: input.industry ?? '',
      quote: input.quote ?? '', intentWords: hits.map(hit => hit.word), intentLevel: result.level,
      needType: input.needType ?? '', score: result.score, grade: result.grade,
      scoreReasons: result.reasons, angle: input.angle ?? '', stage: input.stage ?? '',
      amount: input.amount ?? 0, dedupeKey: key, status: 'NEW', notes: '', createdAt: now, updatedAt: now,
    }
    pool.push(lead)
    index.set(key, lead)
    created += 1
  }
  return { created, merged, leads: pool }
}

/** 列表筛选：关键词、行业、等级、状态。 */
export function filterLeads (leads: HubIntelLead[], query: URLSearchParams): HubIntelLead[] {
  const keyword = (query.get('keyword') ?? '').trim().toLowerCase()
  const industry = (query.get('industry') ?? '').trim()
  const grade = (query.get('grade') ?? '').trim()
  const status = (query.get('status') ?? '').trim()
  return leads
    .filter(lead => !industry || lead.industry === industry)
    .filter(lead => !grade || lead.grade === grade)
    .filter(lead => !status || lead.status === status)
    .filter(lead => !keyword || [lead.name, lead.quote, lead.contact, lead.region, lead.needType]
      .some(value => value.toLowerCase().includes(keyword)))
    .sort((a, b) => b.score - a.score || b.id - a.id)
}

// ---------------------------------------------------------------------------
// 模型层：只做抽取与解释，不改规则分；必须由用户选择模型。
// ---------------------------------------------------------------------------

function parseSelection (value: unknown): TextSelection | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  const at = raw.indexOf('::')
  return at > 0 && at < raw.length - 2 ? { provider: raw.slice(0, at), model: raw.slice(at + 2) } : null
}

/** 模型返回的候选线索：只接受有原话或联系方式的条目，其它字段缺失留空。 */
export function normalizeExtracted (raw: unknown): LeadInput[] {
  const holder = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const list = Array.isArray(raw) ? raw : (holder.leads ?? holder.items ?? holder.list)
  if (!Array.isArray(list)) return []
  const out: LeadInput[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const quote = String(item.quote ?? item.text ?? '').trim()
    const contact = String(item.contact ?? '').trim()
    if (!quote && !contact) continue
    const stage = typeof item.stage === 'string' && Object.hasOwn(STAGE_BONUS, item.stage) ? item.stage as HubIntelLead['stage'] : ''
    const amount = Number(item.amount)
    out.push({
      source: String(item.source ?? '').trim(),
      platform: String(item.platform ?? '').trim(),
      name: String(item.name ?? '').trim(),
      contact,
      region: String(item.region ?? '').trim(),
      industry: String(item.industry ?? '').trim(),
      quote,
      stage,
      amount: Number.isFinite(amount) && amount > 0 ? amount : undefined,
      needType: String(item.needType ?? '').trim(),
      angle: String(item.angle ?? '').trim(),
    })
  }
  return out
}

async function extractWithModel (deps: HubDeps, body: Record<string, unknown>): Promise<LeadInput[]> {
  const text = String(body.text ?? '').trim()
  if (!text) throw new Error('请先粘贴要分析的文本（评论、私信、网页内容都行）')
  const selection = parseSelection(body.model)
  if (!selection) throw new Error('请先选择模型（provider::model）：在面板「模型设置」里选一个文本模型再提取')
  const industry = String(body.industry ?? 'general')
  const pack = packByKey(industry) ?? GENERAL_PACK
  const max = Math.min(30, Math.max(1, Number(body.max ?? 10) || 10))
  const clipped = text.slice(0, 12000)

  let raw: unknown
  try {
    raw = await deps.llm.json({
      system: [
        '你是 B2B 线索分析员。从给定文本中找出潜在的客户/采购/合作线索，只输出 JSON。',
        '严格只依据原文：说不清的信息留空字符串，绝不编造公司、人名、电话、金额。',
        'quote 必须是原文中的一句话（可截断）；needType 用简短名词；angle 是一句切入建议（可为空）。',
        'stage 只能是 INTENT（有意向）/TENDER（招标）/NEGOTIATION（磋商）/AWARDED（中标）/CONTRACT（合同）之一，或空字符串。',
        '输出格式：{"leads":[{"name":"","contact":"","region":"","industry":"","quote":"","needType":"","angle":"","stage":"","amount":0,"platform":"","source":""}]}。',
        `当前行业：${pack.name}；常见需求类型：${pack.needTypes.join('、')}。最多输出 ${max} 条。`,
      ].join('\n'),
      user: clipped,
      maxTokens: 3000,
      signal: AbortSignal.timeout(120_000),
    }, selection)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`AI 提取失败（模型 ${selection.provider}::${selection.model}）：${reason}。请检查模型是否可用，或换一个模型重试`)
  }
  return normalizeExtracted(raw).slice(0, max)
}

// ---------------------------------------------------------------------------
// 模块：hub/leads/*（读）与 hub/leads/*（写）。
// ---------------------------------------------------------------------------

function summaryOf (leads: HubIntelLead[]): Record<string, unknown> {
  const byGrade = { A: 0, B: 0, C: 0 }
  const byStatus: Record<string, number> = {}
  for (const lead of leads) {
    byGrade[lead.grade] += 1
    byStatus[lead.status] = (byStatus[lead.status] ?? 0) + 1
  }
  return { total: leads.length, byGrade, byStatus }
}

function readLeads (deps: HubDeps, action: string, query: URLSearchParams): unknown {
  const db = deps.store.snapshot()
  if (action === 'leads') {
    const rows = filterLeads(db.intelLeads, query)
    const page = Math.max(1, Number(query.get('page') ?? 1) || 1)
    const pageSize = Math.min(100, Math.max(1, Number(query.get('pageSize') ?? 20) || 20))
    const start = (page - 1) * pageSize
    return { rows: rows.slice(start, start + pageSize), total: rows.length, page, pageSize, summary: summaryOf(db.intelLeads) }
  }
  if (action === 'leads/packs') {
    return { packs: allPacks().map(pack => ({ key: pack.key, name: pack.name, needTypes: pack.needTypes, words: pack.strong.length + pack.medium.length + pack.weak.length })) }
  }
  if (action === 'leads/get') {
    const id = Number(query.get('id') ?? 0)
    const lead = db.intelLeads.find(item => item.id === id)
    if (!lead) throw new Error('线索不存在或已被删除')
    const feedback = db.intelFeedback.filter(item => item.leadId === id)
    return { lead, feedback }
  }
  throw new Error('接口不存在')
}

async function writeLeads (deps: HubDeps, action: string, body: Record<string, unknown>): Promise<unknown> {
  if (action === 'leads/extract') {
    const industry = String(body.industry ?? 'general')
    const extracted = await extractWithModel(deps, body)
    if (!extracted.length) throw new Error('AI 没有从文本里找到可用线索：换一段更具体的文本，或换一个模型重试')
    return importLeads(deps, extracted, industry, 'AI 提取')
  }
  if (action === 'leads/import') {
    const list = Array.isArray(body.leads) ? body.leads : []
    if (!list.length) throw new Error('没有可导入的线索：请先粘贴文本并用 AI 提取，或提供线索数组')
    const industry = String(body.industry ?? 'general')
    const inputs = list
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map(item => normalizeLeadInput(item, industry))
    return importLeads(deps, inputs, industry, String(body.source ?? '手动导入'))
  }
  if (action === 'leads/import-rows') {
    const rows = Array.isArray(body.rows) ? body.rows : []
    if (!rows.length) throw new Error('没有可导入的表格行：请先提供 rows（对象数组）')
    const industry = String(body.industry ?? 'general')
    const inputs = rows
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map(item => normalizeLeadInput(leadFieldsOf(item), industry))
    return importLeads(deps, inputs, industry, String(body.source ?? '外贸线索'))
  }
  if (action === 'leads/update') {
    const id = Number(body.id ?? 0)
    const status = body.status
    const notes = body.notes === undefined ? undefined : String(body.notes)
    return deps.store.mutate((db) => {
      const lead = db.intelLeads.find(item => item.id === id)
      if (!lead) throw new Error('线索不存在或已被删除')
      if (status !== undefined) {
        if (!isStatus(status)) throw new Error('未知的跟进状态')
        if (!canTransition(lead.status, status)) throw new Error(`不能从「${lead.status}」直接改成「${status}」：请按跟进流程推进`)
        lead.status = status
      }
      if (notes !== undefined) lead.notes = notes
      lead.updatedAt = new Date().toISOString()
      return { id: lead.id, status: lead.status }
    })
  }
  if (action === 'leads/feedback') {
    const leadId = Number(body.leadId ?? 0)
    const label = body.label
    if (label !== 'GOOD' && label !== 'BAD' && label !== 'MAYBE') throw new Error('标注只能是 GOOD / BAD / MAYBE')
    return deps.store.mutate((db) => {
      if (!db.intelLeads.some(lead => lead.id === leadId)) throw new Error('线索不存在或已被删除')
      db.intelFeedback.push({
        id: deps.store.nextId(db, 'intelFeedback'), leadId, label,
        reason: String(body.reason ?? ''), at: new Date().toISOString(),
      })
      const adjustments = feedbackAdjustments(db.intelFeedback, db.intelLeads)
      return { saved: true, adjustments }
    })
  }
  if (action === 'leads/delete') {
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Number.isFinite) : []
    if (!ids.length) throw new Error('请先选择要删除的线索')
    return deps.store.mutate((db) => {
      const before = db.intelLeads.length
      db.intelLeads = db.intelLeads.filter(lead => !ids.includes(lead.id))
      db.intelFeedback = db.intelFeedback.filter(item => !ids.includes(item.leadId))
      return { deleted: before - db.intelLeads.length }
    })
  }
  if (action === 'leads/export') {
    const csv = exportCsv(deps.store.snapshot().intelLeads)
    return { csv, fileName: `leads-${new Date().toISOString().slice(0, 10)}.csv` }
  }
  throw new Error('接口不存在')
}

/** 导入：评分合并，返回新增/合并数量与最新摘要。 */
async function importLeads (deps: HubDeps, inputs: LeadInput[], industry: string, source: string): Promise<unknown> {  const normalized = inputs.map(input => ({ ...input, industry: input.industry || industry, source: input.source || source }))
  return deps.store.mutate((db) => {
    const adjustments = feedbackAdjustments(db.intelFeedback, db.intelLeads)
    const result = mergeLeads(db.intelLeads, normalized, allPacks(), adjustments,
      () => deps.store.nextId(db, 'intelLeads'), new Date().toISOString())
    db.intelLeads = result.leads
    return { created: result.created, merged: result.merged, summary: summaryOf(db.intelLeads) }
  })
}

/** 外贸 / 通用表格行 → 线索字段：中英文表头都认，未识别的列不强行塞进原话。 */
export function leadFieldsOf (row: Record<string, unknown>): Record<string, unknown> {
  const pick = (...names: string[]): string => {
    for (const name of names) {
      const value = row[name]
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value).trim()
    }
    return ''
  }
  const needType = pick('产品', 'Product', '需求', '需求类型', 'needType')
  const note = pick('备注', 'Note', '说明')
  const stageText = pick('阶段', 'Stage', '采购阶段')
  const stage = /意向|INTENT/iu.test(stageText) ? 'INTENT'
    : /招标|TENDER/iu.test(stageText) ? 'TENDER'
      : /谈判|磋商|NEGOTIATION/iu.test(stageText) ? 'NEGOTIATION'
        : /中标|AWARDED/iu.test(stageText) ? 'AWARDED'
          : /签约|合同|CONTRACT/iu.test(stageText) ? 'CONTRACT' : ''
  const amount = Number(pick('金额', 'Amount', '项目金额', 'unitPrice', '单价').replace(/[^\d.]/gu, ''))
  return {
    source: pick('来源', 'Source'),
    platform: pick('平台', 'Platform'),
    name: pick('公司名称', 'Company', '公司', '名称', 'Name'),
    contact: pick('邮箱', 'Email', '电话', 'Phone', '联系方式', 'Contact'),
    region: [pick('国家', 'Country'), pick('地区', 'Region')].filter(Boolean).join(' '),
    quote: [needType, note].filter(Boolean).join('：'),
    needType,
    stage,
    amount: Number.isFinite(amount) && amount > 0 ? amount : undefined,
    angle: '',
  }
}

const CSV_COLUMNS: Array<[string, (lead: HubIntelLead) => string]> = [
  ['id', lead => String(lead.id)],
  ['等级', lead => lead.grade],
  ['分数', lead => String(lead.score)],
  ['意向', lead => lead.intentLevel],
  ['状态', lead => lead.status],
  ['名称', lead => lead.name],
  ['联系方式', lead => lead.contact],
  ['地区', lead => lead.region],
  ['行业', lead => lead.industry],
  ['需求类型', lead => lead.needType],
  ['采购阶段', lead => lead.stage],
  ['金额', lead => lead.amount ? String(lead.amount) : ''],
  ['原话', lead => lead.quote],
  ['切入建议', lead => lead.angle],
  ['理由', lead => lead.scoreReasons.join('；')],
  ['备注', lead => lead.notes],
  ['来源', lead => lead.source],
  ['平台', lead => lead.platform],
  ['创建时间', lead => lead.createdAt],
]

function csvCell (value: string): string {
  let text = value.replace(/\r?\n/g, ' ')
  // Fields are scraped from external sources: a leading = + - @ (or tab/CR) makes
  // Excel/Sheets run the cell as a formula, so neutralize it with a leading quote.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** 导出 CSV：只导出事实与分析字段，不带内部去重键。 */
export function exportCsv (leads: HubIntelLead[]): string {
  const header = CSV_COLUMNS.map(([name]) => name).join(',')
  const body = leads.map(lead => CSV_COLUMNS.map(([, pick]) => csvCell(pick(lead))).join(','))
  return [header, ...body].join('\r\n')
}

export function createLeadIntelModule (): HubModule {
  return {
    name: 'leads',
    actions: ['leads'],
    read: (deps, action, query) => readLeads(deps, action, query),
    write: (deps, action, body) => writeLeads(deps, action, body),
  }
}



