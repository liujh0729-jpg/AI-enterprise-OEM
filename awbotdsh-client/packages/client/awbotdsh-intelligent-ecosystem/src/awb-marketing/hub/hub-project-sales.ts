/**
 * 项目型销售：百分制商机评分、招采阶段优先级、甲方画像、五段式战报、跟进标签与状态机。
 *
 * 思路移植自项目销售技能包（评分表 / 招采阶段 / 甲方画像 / 战报模板 / 跟进标签），
 * 只保留纯逻辑，不接第三方数据源：
 * - 评分固定权重：需求 35、阶段 20、时效 15、金额 10、区域 10、联系人 10，合计 100。
 * - 甲方画像只从原文明确写出的内容里提取，没写的一律留空，不猜。
 * - 联系人来源逐条隔离（谁说的、从哪里来），不做合并。
 * - 战报固定五段，缺的部分显式写 TODO，而不是编造。
 */
import type { HubModule } from './hub.ts'

/** 评分维度：dim 是内部键，max 是该维上限，合计必须为 100。 */
export interface ScoreDimension {
  dim: string
  name: string
  max: number
}

/** 固定权重：顺序即面板展示顺序。 */
export const OPPORTUNITY_WEIGHTS: ScoreDimension[] = [
  { dim: 'need', name: '需求', max: 35 },
  { dim: 'stage', name: '阶段', max: 20 },
  { dim: 'timeliness', name: '时效', max: 15 },
  { dim: 'amount', name: '金额', max: 10 },
  { dim: 'region', name: '区域', max: 10 },
  { dim: 'contact', name: '联系人', max: 10 },
]

/** 一维的得分明细：给出得分、上限和可读的理由。 */
export interface ScoreBreakdown {
  dim: string
  points: number
  max: number
  reason: string
}

/** 商机评分结果：A 级可直接推进，C 级只作储备。 */
export interface OpportunityScore {
  score: number
  grade: 'A' | 'B' | 'C'
  breakdown: ScoreBreakdown[]
}

/** 打分输入：字段都可缺省，缺什么就少给什么分，理由里写明缺什么。 */
export interface OpportunityFacts {
  /** 需求描述（原文）。 */
  need?: string
  /** 是否有明确预算。 */
  hasBudget?: boolean
  /** 是否有明确用途 / 场景。 */
  hasUsage?: boolean
  /** 采购阶段：INTENT / TENDER / NEGOTIATION / AWARDED / CONTRACT。 */
  stage?: string
  /** 需求发布日期（ISO 日期或可解析的日期字符串）。 */
  publishedAt?: string
  /** 项目金额（元）。 */
  amount?: number
  /** 项目地区。 */
  region?: string
  /** 甲方所在地。 */
  buyerRegion?: string
  /** 是否已找到关键联系人。 */
  hasContact?: boolean
  /** 联系人角色，如「采购经理」。 */
  contactRole?: string
  /** 是否有联系方式（电话 / 邮箱 / 微信）。 */
  hasContactInfo?: boolean
}

/** 招采阶段：priority 越小越靠前，strategy 是这一阶段的跟进策略。 */
export interface ProcurementStage {
  key: 'INTENT' | 'TENDER' | 'NEGOTIATION' | 'AWARDED' | 'CONTRACT'
  name: string
  priority: number
  strategy: string
}

/** 阶段优先级：意向 > 招标 > 谈判 > 中标 > 签约。 */
export const PROCUREMENT_STAGES: ProcurementStage[] = [
  { key: 'INTENT', name: '意向', priority: 1, strategy: '尽早介入：摸清需求与预算，帮甲方梳理方案，争取写进招标文件的技术要求' },
  { key: 'TENDER', name: '招标', priority: 2, strategy: '对标书逐条应答：确认资质与保证金，准备好偏离表与业绩证明，按时递交' },
  { key: 'NEGOTIATION', name: '谈判', priority: 3, strategy: '守住价格与条款底线：明确交付节点、验收标准和付款方式，避免反复让价' },
  { key: 'AWARDED', name: '中标', priority: 4, strategy: '尽快确认中标通知与合同草案：核对金额、工期与违约条款，锁定签约时间' },
  { key: 'CONTRACT', name: '签约', priority: 5, strategy: '盯执行与回款：建立节点台账，按期交付验收，为后续增购和复购铺路' },
]

/** 甲方画像：每个字段都记录它是从原文哪句话来的；没写就是空串。 */
export interface BuyerProfile {
  industry: string
  scaleHints: string[]
  upstreamHints: string[]
  downstreamHints: string[]
  evidence: Record<string, string[]>
}

/** 一条联系人来源：谁说的、从哪里来，逐条保留不合并。 */
export interface ContactSource {
  person: string
  origin: string
  role: string
  detail: string
  evidence: string
}

/** 战报的五段（固定顺序，不可增删）。 */
export const BATTLE_REPORT_SECTIONS = ['项目概况', '关键节点', '竞争态势', '风险与对策', '下一步计划'] as const

/** 跟进标签：决定下一步动作。 */
export type FollowUpLabel = '跟进有效' | '无意向' | '已流失' | '需再跟进' | '已成交'

/** 一条允许的标签流转。 */
export interface LabelTransition {
  from: FollowUpLabel
  to: FollowUpLabel[]
}

/** 哪些标签还需要继续跟进（不结束）。 */
export const ACTIVE_LABELS: FollowUpLabel[] = ['跟进有效', '需再跟进']

/** 终态标签：不再有下一步，除非重新激活。 */
export const CLOSED_LABELS: FollowUpLabel[] = ['已成交', '无意向', '已流失']

/** 标签状态机：已成交、无意向、已流失可从任意状态进入；终态只能回到「需再跟进」重新激活。 */
export const LABEL_TRANSITIONS: LabelTransition[] = [
  { from: '跟进有效', to: ['需再跟进', '已成交', '无意向', '已流失'] },
  { from: '需再跟进', to: ['跟进有效', '已成交', '无意向', '已流失'] },
  { from: '已成交', to: ['需再跟进'] },
  { from: '无意向', to: ['需再跟进'] },
  { from: '已流失', to: ['需再跟进'] },
]

/** 模块元信息：权重、阶段、标签，供面板直接渲染。 */
export const PROJECT_SALES_META = {
  weights: OPPORTUNITY_WEIGHTS,
  totalWeight: OPPORTUNITY_WEIGHTS.reduce((sum, item) => sum + item.max, 0),
  stages: PROCUREMENT_STAGES,
  labels: [...ACTIVE_LABELS, ...CLOSED_LABELS],
  transitions: LABEL_TRANSITIONS,
  reportSections: BATTLE_REPORT_SECTIONS,
}

function clamp (value: number, max: number): number {
  return Math.max(0, Math.min(max, value))
}

function daysSince (value: string | undefined, now: Date): number | null {
  if (!value) return null
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return null
  return Math.max(0, Math.floor((now.getTime() - time) / 86_400_000))
}

function stageOf (key: string | undefined): ProcurementStage | undefined {
  return PROCUREMENT_STAGES.find(stage => stage.key === key)
}

/** 需求维度（35）：明确需求 + 预算 + 用途各占一份，需求写得越具体分越高。 */
function scoreNeed (facts: OpportunityFacts): ScoreBreakdown {
  const max = 35
  const need = (facts.need ?? '').trim()
  let points = 0
  if (need.length >= 10) points += 15
  else if (need.length > 0) points += 8
  if (facts.hasBudget) points += 10
  if (facts.hasUsage) points += 10
  const notes: string[] = []
  if (need.length >= 10) notes.push('需求描述明确')
  else if (need) notes.push('需求描述偏简短')
  else notes.push('缺少需求描述')
  notes.push(facts.hasBudget ? '有预算' : '预算未知')
  notes.push(facts.hasUsage ? '用途明确' : '用途未知')
  return { dim: 'need', points: clamp(points, max), max, reason: notes.join('，') }
}

/** 阶段维度（20）：越靠前的招采阶段分越高，签约阶段对销售的价值最低。 */
function scoreStage (facts: OpportunityFacts): ScoreBreakdown {
  const max = 20
  const stage = stageOf(facts.stage)
  const table: Record<string, number> = { INTENT: 20, TENDER: 16, NEGOTIATION: 12, AWARDED: 6, CONTRACT: 3 }
  return {
    dim: 'stage', points: stage ? table[stage.key] ?? 0 : 0, max,
    reason: stage ? `阶段「${stage.name}」：${stage.strategy}` : '未提供采购阶段（INTENT / TENDER / NEGOTIATION / AWARDED / CONTRACT）',
  }
}

/** 时效维度（15）：7 天内 15 分，30 天内 10 分，90 天内 5 分，更久或未知 0 分。 */
function scoreTimeliness (facts: OpportunityFacts, now: Date): ScoreBreakdown {
  const max = 15
  const days = daysSince(facts.publishedAt, now)
  if (days === null) return { dim: 'timeliness', points: 0, max, reason: '缺少发布日期，无法判断时效' }
  const points = days <= 7 ? 15 : days <= 30 ? 10 : days <= 90 ? 5 : 0
  return { dim: 'timeliness', points, max, reason: `发布于 ${days} 天前${points === 0 ? '，时效已过' : ''}` }
}

/** 金额维度（10）：百万级以上满分，逐档递减。 */
function scoreAmount (facts: OpportunityFacts): ScoreBreakdown {
  const max = 10
  const amount = Number(facts.amount ?? 0)
  if (!Number.isFinite(amount) || amount <= 0) return { dim: 'amount', points: 0, max, reason: '项目金额未知' }
  const points = amount >= 1_000_000 ? 10 : amount >= 300_000 ? 7 : amount >= 100_000 ? 5 : amount >= 30_000 ? 3 : 1
  return { dim: 'amount', points, max, reason: `项目金额 ${amount} 元` }
}

/** 区域维度（10）：项目地区与甲方同城满分，有地区信息 6 分。 */
function scoreRegion (facts: OpportunityFacts): ScoreBreakdown {
  const max = 10
  const region = (facts.region ?? '').trim()
  const buyer = (facts.buyerRegion ?? '').trim()
  if (!region) return { dim: 'region', points: 0, max, reason: '项目地区未知' }
  if (buyer && region === buyer) return { dim: 'region', points: 10, max, reason: `项目与甲方同在「${region}」，可就近服务` }
  if (buyer) return { dim: 'region', points: 6, max, reason: `项目在「${region}」，甲方在「${buyer}」，需异地支持` }
  return { dim: 'region', points: 6, max, reason: `项目地区「${region}」，甲方所在地未知` }
}

/** 联系人维度（10）：关键人 5 分、有联系方式 3 分、角色明确 2 分。 */
function scoreContact (facts: OpportunityFacts): ScoreBreakdown {
  const max = 10
  let points = 0
  if (facts.hasContact) points += 5
  if (facts.hasContactInfo) points += 3
  if ((facts.contactRole ?? '').trim()) points += 2
  const notes = [
    facts.hasContact ? '已找到关键联系人' : '未找到关键联系人',
    facts.hasContactInfo ? '有联系方式' : '缺联系方式',
    (facts.contactRole ?? '').trim() ? `角色：${facts.contactRole}` : '角色未知',
  ]
  return { dim: 'contact', points: clamp(points, max), max, reason: notes.join('，') }
}

/** 等级阈值：70 分以上 A，45 分以上 B，其余 C。 */
export function opportunityGrade (score: number): 'A' | 'B' | 'C' {
  return score >= 70 ? 'A' : score >= 45 ? 'B' : 'C'
}

/** 百分制商机评分：每维独立计分并给出理由，总分等于各维之和。 */
export function scoreOpportunity (facts: OpportunityFacts, now: Date = new Date()): OpportunityScore {
  const breakdown = [
    scoreNeed(facts),
    scoreStage(facts),
    scoreTimeliness(facts, now),
    scoreAmount(facts),
    scoreRegion(facts),
    scoreContact(facts),
  ]
  const score = clamp(breakdown.reduce((sum, item) => sum + item.points, 0), 100)
  return { score, grade: opportunityGrade(score), breakdown }
}

/** 阶段优先排序：按 priority 升序，未知阶段排最后。 */
export function rankStages (stages: string[] = PROCUREMENT_STAGES.map(stage => stage.key)): ProcurementStage[] {
  return [...PROCUREMENT_STAGES]
    .filter(stage => stages.includes(stage.key))
    .sort((a, b) => a.priority - b.priority)
}

const INDUSTRY_RULES: Array<{ pattern: RegExp, label: string }> = [
  { pattern: /(?:医院|医疗|卫健|卫生院)/, label: '医疗' },
  { pattern: /(?:学校|教育|大学|学院|教育局)/, label: '教育' },
  { pattern: /(?:政府|局|管委会|街道|事业单位|财政局)/, label: '政府/事业单位' },
  { pattern: /(?:银行|证券|保险|金融)/, label: '金融' },
  { pattern: /(?:集团|制造|工厂|园区|公司|企业)/, label: '企业/制造' },
]
const SCALE_RULES: Array<{ pattern: RegExp, hint: string }> = [
  { pattern: /(?:注册资本\s*[\d.,]+\s*(?:亿元|万元))/, hint: '注册资本（原文）' },
  { pattern: /(?:员工\s*[\d.,]+\s*(?:人|余人))/, hint: '员工规模（原文）' },  { pattern: /(?:年营收\s*[\d.,]+\s*(?:亿元|万元))/, hint: '营收规模（原文）' },
  { pattern: /(?:分支机构|子公司|分公司|园区)/, hint: '多分支 / 园区（原文）' },
]
const UPSTREAM_RULES = /(?:供应商|上游|原料|原材料|采购方|供应链)/
const DOWNSTREAM_RULES = /(?:下游|经销商|客户群|终端|渠道|销售商)/

function sentencesOf (text: string): string[] {
  return text.split(/[。；;！!？?\n]+/).map(item => item.trim()).filter(Boolean)
}

/** 甲方画像：只从原文明确写出的内容里提取，没写的一律留空，并保留出处句子。 */
export function extractBuyerProfile (text: string): BuyerProfile {
  const content = text.trim()
  const evidence: Record<string, string[]> = { industry: [], scale: [], upstream: [], downstream: [] }
  const profile: BuyerProfile = { industry: '', scaleHints: [], upstreamHints: [], downstreamHints: [], evidence }
  if (!content) return profile
  const sentences = sentencesOf(content)
  for (const sentence of sentences) {
    if (!profile.industry) {
      const hit = INDUSTRY_RULES.find(rule => rule.pattern.test(sentence))
      if (hit) {
        profile.industry = hit.label
        evidence.industry!.push(sentence)
      }
    }
    for (const rule of SCALE_RULES) {
      const hit = rule.pattern.exec(sentence)?.[0]
      if (hit && !profile.scaleHints.includes(hit)) {
        profile.scaleHints.push(hit)
        evidence.scale!.push(sentence)
      }
    }
    if (UPSTREAM_RULES.test(sentence)) {
      profile.upstreamHints.push(sentence)
      evidence.upstream!.push(sentence)
    }
    if (DOWNSTREAM_RULES.test(sentence)) {
      profile.downstreamHints.push(sentence)
      evidence.downstream!.push(sentence)
    }
  }
  return profile
}

/** 联系人来源：把「谁说的、从哪里来」逐条记录，永不合并成一条。 */
export function collectContactSources (entries: Array<{ person?: string, origin?: string, role?: string, detail?: string, evidence?: string }>): ContactSource[] {
  return entries
    .filter(entry => (entry.person ?? '').trim() || (entry.origin ?? '').trim())
    .map(entry => ({
      person: (entry.person ?? '').trim(),
      origin: (entry.origin ?? '').trim(),
      role: (entry.role ?? '').trim(),
      detail: (entry.detail ?? '').trim(),
      evidence: (entry.evidence ?? '').trim(),
    }))
}

/** 战报填充用的结构化事实：没有的字段由模板写成 TODO。 */
export interface BattleReportFacts {
  projectName?: string
  buyer?: string
  amount?: number
  stage?: string
  region?: string
  milestones?: Array<{ date: string, event: string }>
  competitors?: Array<{ name: string, stance?: string, price?: string }>
  risks?: Array<{ risk: string, counter: string }>
  nextSteps?: Array<{ action: string, owner?: string, due?: string }>
}

const TODO = '[TODO：待补充]'

function linesSection (title: string, lines: string[]): string {
  return `## ${title}\n${lines.join('\n')}`
}

/** 五段式战报：固定五段，能填的从事实里填，缺的显式写 TODO。 */
export function buildBattleReport (facts: BattleReportFacts): { sections: string[], markdown: string, todos: number } {
  const todo = (value: unknown): string => value === undefined || value === null || value === '' ? TODO : String(value)
  const overview = [
    `- 项目名称：${todo(facts.projectName)}`,
    `- 甲方：${todo(facts.buyer)}`,
    `- 项目金额：${facts.amount ? `${facts.amount} 元` : TODO}`,
    `- 当前阶段：${stageOf(facts.stage)?.name ?? todo(facts.stage)}`,
    `- 项目地区：${todo(facts.region)}`,
  ]
  const milestones = facts.milestones?.length
    ? facts.milestones.map(item => `- ${todo(item.date)}：${todo(item.event)}`)
    : [`- ${TODO}`]
  const competition = facts.competitors?.length
    ? facts.competitors.map(item => `- ${item.name}${item.stance ? `（${item.stance}）` : ''}${item.price ? `，报价 ${item.price}` : ''}`)
    : [`- ${TODO}`]
  const risks = facts.risks?.length
    ? facts.risks.map(item => `- 风险：${todo(item.risk)}；对策：${todo(item.counter)}`)
    : [`- ${TODO}`]
  const next = facts.nextSteps?.length
    ? facts.nextSteps.map(item => `- ${todo(item.action)}${item.owner ? `（负责人：${item.owner}）` : ''}${item.due ? `，截止 ${item.due}` : ''}`)
    : [`- ${TODO}`]
  const sections = [
    linesSection('项目概况', overview),
    linesSection('关键节点', milestones),
    linesSection('竞争态势', competition),
    linesSection('风险与对策', risks),
    linesSection('下一步计划', next),
  ]
  const markdown = sections.join('\n\n')
  return { sections: [...BATTLE_REPORT_SECTIONS], markdown, todos: (markdown.match(/\[TODO/g) ?? []).length }
}

/** 标签是否合法；未知标签返回 false。 */
export function isFollowUpLabel (value: unknown): value is FollowUpLabel {
  return [...ACTIVE_LABELS, ...CLOSED_LABELS].includes(value as FollowUpLabel)
}

/** 两个标签之间能否流转；同标签视为无变化。 */
export function canTransitionLabel (from: string, to: string): boolean {
  if (from === to) return true
  if (!isFollowUpLabel(from) || !isFollowUpLabel(to)) return false
  return LABEL_TRANSITIONS.find(row => row.from === from)?.to.includes(to) ?? false
}

/** 执行一次流转：非法时抛出可行动的中文错误，合法时返回下一步建议。 */
export function transitionLabel (from: string, to: string): { from: string, to: string, allowed: string[], hint: string } {
  if (!isFollowUpLabel(from)) throw new Error(`未知的当前标签「${from}」：只能是 ${[...ACTIVE_LABELS, ...CLOSED_LABELS].join(' / ')}`)
  if (!isFollowUpLabel(to)) throw new Error(`未知的目标标签「${to}」：只能是 ${[...ACTIVE_LABELS, ...CLOSED_LABELS].join(' / ')}`)
  if (!canTransitionLabel(from, to)) {
    const allowed = LABEL_TRANSITIONS.find(row => row.from === from)?.to ?? []
    throw new Error(`不能从「${from}」直接改成「${to}」：可改为 ${allowed.join(' / ') || '无（终态）'}`)
  }
  const hint = to === '已成交'
    ? '转入交付：同步合同与回款节点'
    : to === '无意向' || to === '已流失'
      ? '归档并记录原因，便于复盘'
      : to === '需再跟进'
        ? '设定下一次跟进时间与具体动作'
        : '保持节奏，补齐决策链与预算信息'
  return { from, to, allowed: LABEL_TRANSITIONS.find(row => row.from === from)?.to ?? [], hint }
}

function opportunityOf (value: unknown): OpportunityFacts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请提供商机信息（opportunity 对象：need / stage / amount / region / contact 等字段）')
  return value as OpportunityFacts
}

/** 项目型销售模块：只读元信息；写入做评分、战报与标签流转，均为纯计算。 */
export function createProjectSalesModule (): HubModule {
  return {
    name: 'project-sales',
    actions: ['project-sales'],
    read: (_deps, action) => {
      if (action === 'project-sales/meta') return PROJECT_SALES_META
      throw new Error('接口不存在')
    },
    write: (_deps, action, body) => {
      if (action === 'project-sales/score') return scoreOpportunity(opportunityOf(body.opportunity))
      if (action === 'project-sales/report') {
        const facts = body.facts
        if (!facts || typeof facts !== 'object' || Array.isArray(facts)) throw new Error('请提供战报事实（facts 对象：projectName / buyer / stage / risks 等字段）')
        return buildBattleReport(facts as BattleReportFacts)
      }
      if (action === 'project-sales/transition') {
        const from = String(body.from ?? '').trim()
        const to = String(body.to ?? '').trim()
        if (!from || !to) throw new Error('请提供当前标签（from）和目标标签（to）')
        return transitionLabel(from, to)
      }
      throw new Error('接口不存在')
    },
  }
}
