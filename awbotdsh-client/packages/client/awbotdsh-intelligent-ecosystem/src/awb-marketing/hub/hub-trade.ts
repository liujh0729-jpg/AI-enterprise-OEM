/**
 * 外贸线索：17 列客户表归一化、项目三元组去重、外联文案纪律、回复十维分析。
 *
 * 思路移植自外贸获客技能包（客户表 / 项目三元组 / 报价纪律 / FABE / 回复温度），
 * 只保留纯逻辑，不接第三方数据源：
 * - 表格的列同时认中英文表头，未知列进 extras，绝不静默丢弃。
 * - 外联文案不许编造价格、起订量、交期，不许绝对承诺，必须带问题或明确下一步。
 * - 缺数字时给定性表述，而不是替客户编一个数字。
 * - 回复分析逐维给分并引用原话作为证据，总分换算成 HOT / WARM / COLD。
 */
import type { HubModule } from './hub.ts'

/** 表格单元格的类型：number 会尽量解析成数字，解析失败保留原文。 */
export type TradeColumnType = 'text' | 'number' | 'email' | 'phone' | 'date' | 'enum'

/** 一列的定义：内部 key、中文表头、英文表头、类型与是否必填。 */
export interface TradeColumn {
  key: string
  header: string
  headerEn: string
  type: TradeColumnType
  required: boolean
}

/** 外贸客户表的 17 列（顺序即面板展示顺序）。 */
export const TRADE_COLUMNS: TradeColumn[] = [
  { key: 'company', header: '公司名称', headerEn: 'Company', type: 'text', required: true },
  { key: 'contact', header: '联系人', headerEn: 'Contact', type: 'text', required: false },
  { key: 'email', header: '邮箱', headerEn: 'Email', type: 'email', required: false },
  { key: 'phone', header: '电话', headerEn: 'Phone', type: 'phone', required: false },
  { key: 'country', header: '国家', headerEn: 'Country', type: 'text', required: false },
  { key: 'region', header: '地区', headerEn: 'Region', type: 'text', required: false },
  { key: 'product', header: '产品', headerEn: 'Product', type: 'text', required: true },
  { key: 'quantity', header: '数量', headerEn: 'Quantity', type: 'number', required: false },
  { key: 'unitPrice', header: '单价', headerEn: 'Unit Price', type: 'number', required: false },
  { key: 'moq', header: '起订量', headerEn: 'MOQ', type: 'number', required: false },
  { key: 'leadTime', header: '交期', headerEn: 'Lead Time', type: 'number', required: false },
  { key: 'incoterms', header: '贸易术语', headerEn: 'Incoterms', type: 'enum', required: false },
  { key: 'source', header: '来源', headerEn: 'Source', type: 'text', required: false },
  { key: 'stage', header: '阶段', headerEn: 'Stage', type: 'enum', required: false },
  { key: 'owner', header: '负责人', headerEn: 'Owner', type: 'text', required: false },
  { key: 'note', header: '备注', headerEn: 'Note', type: 'text', required: false },
  { key: 'createdAt', header: '创建时间', headerEn: 'Created At', type: 'date', required: false },
]

/** 归一化后的一行：values 是已知列，extras 是表里多出来的列，missing 是必填但为空的列。 */
export interface NormalizedTradeRow {
  index: number
  values: Record<string, string | number>
  extras: Record<string, unknown>
  missing: string[]
}

/** 同一条线索的重复情况：key 是项目三元组，indexes 是它在输入里的行号。 */
export interface TradeDuplicate {
  key: string
  company: string
  product: string
  region: string
  count: number
  indexes: number[]
}

/** 外联文案里可引用的事实：价格、起订量、交期等；没有的字段不许在文案里出现具体数字。 */
export interface CopyFacts {
  price?: string | number
  moq?: string | number
  leadTime?: string | number
  quantity?: string | number
  [key: string]: unknown
}

/** 一条文案问题：code 供面板分支，message 是可直接展示的中文提示。 */
export interface CopyIssue {
  code: string
  message: string
  quote?: string
}

/** FABE 结构检查结果：缺哪一部分、每一部分的补全提示。 */
export interface FabeResult {
  complete: boolean
  present: string[]
  missing: string[]
  hints: Record<string, string>
}

/** 回复分析的一维：0-5 分，evidence 是原话引用，hint 是低分时的补问建议。 */
export interface ReplyDimension {
  key: string
  name: string
  score: number
  max: number
  evidence: string[]
  hint: string
}

/** 回复分析总结果：50 分制与温度。 */
export interface ReplyAnalysis {
  dims: ReplyDimension[]
  total: number
  max: number
  temperature: 'HOT' | 'WARM' | 'COLD'
  summary: string
}

const HEADER_INDEX = new Map<string, TradeColumn>()
for (const column of TRADE_COLUMNS) {
  HEADER_INDEX.set(column.header, column)
  HEADER_INDEX.set(column.headerEn.toLowerCase(), column)
  HEADER_INDEX.set(column.key.toLowerCase(), column)
}

/** 表头归一：去首尾空白、压缩连续空白，英文统一小写。 */
function normalizeHeader (value: string): string {
  const text = value.trim().replace(/\s+/g, ' ')
  return /^[\x00-\x7f]+$/.test(text) ? text.toLowerCase() : text
}

/** 数字单元格解析：去掉千分位与货币符号，允许带 pcs / 件 / 台 等单位；解析失败保留原文。 */
function parseTradeCell (column: TradeColumn, raw: unknown): string | number {
  const text = raw === null || raw === undefined ? '' : String(raw).trim()
  if (column.type !== 'number' || text === '') return text
  const cleaned = text
    .replace(/[,，\s]/g, '')
    .replace(/^(?:US\$|\$|USD|RMB|CNY|￥|¥|€|£)/i, '')
    .replace(/(?:pcs|sets?|units?|件|台|套|个|吨|kg)$/i, '')
  const value = Number(cleaned)
  return cleaned !== '' && Number.isFinite(value) ? value : text
}

/** 把一行原始数据（键可以是中文或英文表头）映射成归一化行；未知列进 extras。 */
export function mapTradeRow (raw: Record<string, unknown>, index = 0): NormalizedTradeRow {
  const values: Record<string, string | number> = {}
  const extras: Record<string, unknown> = {}
  for (const [header, value] of Object.entries(raw)) {
    const column = HEADER_INDEX.get(normalizeHeader(header))
    if (!column) {
      if (value !== '' && value !== null && value !== undefined) extras[header] = value
      continue
    }
    const parsed = parseTradeCell(column, value)
    if (parsed !== '') values[column.key] = parsed
  }
  const missing = TRADE_COLUMNS.filter(column => column.required && values[column.key] === undefined).map(column => column.key)
  return { index, values, extras, missing }
}

/** 批量归一化：逐行映射，并汇总出现过的未知列，方便提示用户补列或改表头。 */
export function normalizeTradeRows (rows: Array<Record<string, unknown>>): { rows: NormalizedTradeRow[], extras: Record<string, number>, missing: number } {
  const normalized = rows.map((row, index) => mapTradeRow(row, index))
  const extras: Record<string, number> = {}
  for (const row of normalized) {
    for (const key of Object.keys(row.extras)) extras[key] = (extras[key] ?? 0) + 1
  }
  return { rows: normalized, extras, missing: normalized.filter(row => row.missing.length > 0).length }
}

/** 文本归一：全角转半角、去空白与标点、统一小写，用于三元组比较。 */
function normalizeKeyPart (value: unknown): string {
  return String(value ?? '')
    .replace(/[\uff01-\uff5e]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .toLowerCase()
    .replace(/[^0-9a-z\u4e00-\u9fff]+/g, '')
}

function valueOf (row: Record<string, unknown> | NormalizedTradeRow, key: string): unknown {
  if ('values' in row && row.values && typeof row.values === 'object') return (row.values as Record<string, unknown>)[key]
  const record = row as Record<string, unknown>
  if (record[key] !== undefined) return record[key]
  const column = TRADE_COLUMNS.find(item => item.key === key)
  if (!column) return undefined
  // 原始行可能用中文或英文表头作键：依次回退，保证三元组对两种表头一致。
  for (const [header, value] of Object.entries(record)) {
    const normalized = normalizeHeader(header)
    if (normalized === column.header || normalized === column.headerEn.toLowerCase()) return value
  }
  return undefined
}

/** 项目三元组：公司 + 产品 + 地区，归一化后拼成去重键。 */
export function tradeTripleKey (row: Record<string, unknown> | NormalizedTradeRow): string {
  return [valueOf(row, 'company'), valueOf(row, 'product'), valueOf(row, 'region')]
    .map(normalizeKeyPart)
    .join('|')
}

/** 按项目三元组去重：保留首次出现的行，重复行只报告不改写。 */
export function dedupeTradeRows (rows: Array<Record<string, unknown>>): { total: number, uniqueCount: number, duplicateCount: number, unique: NormalizedTradeRow[], duplicates: TradeDuplicate[] } {
  const seen = new Map<string, TradeDuplicate>()
  const unique: NormalizedTradeRow[] = []
  rows.forEach((raw, index) => {
    const row = mapTradeRow(raw, index)
    const key = tradeTripleKey(row)
    const existing = seen.get(key)
    if (existing) {
      existing.count += 1
      existing.indexes.push(index)
      return
    }
    const duplicate: TradeDuplicate = {
      key,
      company: String(valueOf(row, 'company') ?? ''),
      product: String(valueOf(row, 'product') ?? ''),
      region: String(valueOf(row, 'region') ?? ''),
      count: 1,
      indexes: [index],
    }
    seen.set(key, duplicate)
    unique.push(row)
  })
  const duplicates = [...seen.values()].filter(item => item.count > 1)
  return {
    total: rows.length,
    uniqueCount: unique.length,
    duplicateCount: rows.length - unique.length,
    unique,
    duplicates,
  }
}

const PRICE_PATTERN = /(?:US\$|\$|USD|RMB|CNY|￥|¥|€|£)\s?\d[\d,.]*|\d[\d,.]*\s*(?:美元|美金|万元|元|USD|RMB|CNY|dollars?)/i
const MOQ_PATTERN = /(?:MOQ|起订量|最小起订量|minimum order)\s*[:：为是]?\s*\d+|\d+\s*(?:pcs|件|个|套)\s*(?:起订|起)/
const LEAD_TIME_PATTERN = /(?:lead\s?time|交期|交货期|生产周期|delivery\s?time)\s*[:：为是约]?\s*\d+\s*(?:-\s*\d+\s*)?(?:days?|天|周|weeks?)|\d+\s*(?:days?|天)\s*(?:内)?\s*(?:交货|发货|出货)/
const ABSOLUTE_PATTERN = /(?:保证|承诺|绝对|100%|百分之百|必然|一定能|一定会|一定可以|guaranteed?|definitely|never\s+fail)/i
const QUESTION_PATTERN = /[?？]/
const NEXT_STEP_PATTERN = /(?:请回复|请确认|您看|能否告知|可以安排|安排寄样|寄样|发样|样品|报价单|下一步|期待您的|如方便|shall we|could you|would you|let me know|next step)/i

function isBlank (value: unknown): boolean {
  return value === undefined || value === null || value === ''
}

function firstMatch (text: string, pattern: RegExp): string {
  return pattern.exec(text)?.[0] ?? ''
}

/** 报价纪律检查：不编造价格 / 起订量 / 交期，不做绝对承诺，必须带问题或明确下一步。 */
export function checkOutreachCopy (text: string, facts: CopyFacts = {}): { ok: boolean, issues: CopyIssue[], hints: string[] } {
  const content = text.trim()
  const issues: CopyIssue[] = []
  const hints: string[] = []
  if (!content) {
    return { ok: false, issues: [{ code: 'empty', message: '文案为空：请先写一段外联文案再检查' }], hints: [] }
  }
  const price = firstMatch(content, PRICE_PATTERN)
  if (price && isBlank(facts.price)) {
    issues.push({ code: 'fabricated-price', message: '文案里出现了具体价格，但事实里没有价格：请删掉数字，改用定性表述', quote: price })
    hints.push('价格可写成：' + qualitativeSubstitute('price', facts))
  }
  const moq = firstMatch(content, MOQ_PATTERN)
  if (moq && isBlank(facts.moq)) {
    issues.push({ code: 'fabricated-moq', message: '文案里出现了起订量，但事实里没有 MOQ：请改为按客户需求协商的表述', quote: moq })
    hints.push('起订量可写成：' + qualitativeSubstitute('moq', facts))
  }
  const leadTime = firstMatch(content, LEAD_TIME_PATTERN)
  if (leadTime && isBlank(facts.leadTime)) {
    issues.push({ code: 'fabricated-lead-time', message: '文案里出现了交期，但事实里没有交期：请删掉天数，改为确认后告知', quote: leadTime })
    hints.push('交期可写成：' + qualitativeSubstitute('leadTime', facts))
  }
  const absolute = firstMatch(content, ABSOLUTE_PATTERN)
  if (absolute) {
    issues.push({ code: 'absolute-promise', message: '出现了绝对化承诺：改成有条件的表述，例如「在确认样品后…」', quote: absolute })
    hints.push('把「保证」换成「我们可以先寄样确认，再按您的要求调整」这类可验证的说法')
  }
  if (!QUESTION_PATTERN.test(content) && !NEXT_STEP_PATTERN.test(content)) {
    issues.push({ code: 'no-next-step', message: '文案没有提问也没有明确的下一步：请补一个具体问题或行动（如寄样、报价单、约时间）' })
    hints.push('结尾加一句：「您方便告诉我预计数量和目标市场吗？我可以先寄样品。」')
  }
  return { ok: issues.length === 0, issues, hints }
}

const FABE_PARTS: Array<{ key: string, name: string, pattern: RegExp, hint: string }> = [
  {
    key: 'feature', name: 'Feature（特征）',
    pattern: /\d+\s*(?:mm|cm|m|g|kg|w|v|a|mah|ml)|(?:size|model|material|spec|规格|型号|材质|尺寸|功率|容量)/i,
    hint: '补一句产品本身的客观特征：型号、材质、规格或关键参数',
  },
  {
    key: 'advantage', name: 'Advantage（优势）',
    pattern: /(?:相比|优于|更高|更低|更稳定|更长|更轻|更快|比同类|compared|than|better|faster|longer|more durable|cost-effective)/i,
    hint: '补一句与同类产品相比的优势：更耐用、更省电、交期更稳',
  },
  {
    key: 'benefit', name: 'Benefit（利益）',
    pattern: /(?:帮您|让您|节省|降低|提高|减少|避免|so you|helps? you|save|reduce|increase|avoid)/i,
    hint: '补一句对客户的好处：省钱、少返工、更快上线',
  },
  {
    key: 'evidence', name: 'Evidence（证据）',
    pattern: /(?:CE|RoHS|ISO|FDA|认证|证书|案例|检测报告|test report|\d+\s*(?:年|years?)\s*(?:经验|experience))/i,
    hint: '补一个可核验的证据：认证、检测报告、合作案例或年限',
  },
]

/** FABE 结构检查：逐段判断有没有特征、优势、利益、证据，缺哪段给哪段的补全提示。 */
export function checkFabe (text: string): FabeResult {
  const present: string[] = []
  const missing: string[] = []
  const hints: Record<string, string> = {}
  for (const part of FABE_PARTS) {
    if (part.pattern.test(text)) present.push(part.name)
    else {
      missing.push(part.name)
      hints[part.name] = part.hint
    }
  }
  return { complete: missing.length === 0, present, missing, hints }
}

const QUALITATIVE_PHRASES: Record<string, string> = {
  price: '价格按您的配置与数量单独核算，确认需求后给出正式报价',
  moq: '起订量可按试单需求协商',
  leadTime: '交期在确认订单细节与数量后告知',
  quantity: '数量按您的实际订单安排',
}

const FIELD_ALIASES: Record<string, string> = {
  '价格': 'price', '单价': 'price', '报价': 'price', 'price': 'price', 'unitprice': 'price',
  '起订量': 'moq', '最小起订量': 'moq', 'moq': 'moq',
  '交期': 'leadTime', '交货期': 'leadTime', 'lead time': 'leadTime', 'leadtong': 'leadTime',
  '数量': 'quantity', 'quantity': 'quantity',
}

/** 定性替代：事实里有数字就直接用，没有就返回一句不编数字的定性表述。 */
export function qualitativeSubstitute (field: string, facts: CopyFacts = {}): string {
  const value = facts[field]
  if (!isBlank(value)) return String(value)
  const key = FIELD_ALIASES[field.trim().toLowerCase()] ?? field.trim()
  return QUALITATIVE_PHRASES[key] ?? `暂未拿到「${field}」的具体数字：先用定性表述，并在沟通中确认`
}

interface DimensionRule {
  key: string
  name: string
  hint: string
  signals: Array<{ pattern: RegExp, points: number }>
}

const REPLY_DIMENSIONS: DimensionRule[] = [
  {
    key: 'need', name: '需求明确度', hint: '追问具体型号、数量和使用场景',
    signals: [
      { pattern: /(?:需要|想要|采购|求购|订单|定制|need|want|looking for|order|require)/i, points: 2 },
      { pattern: /(?:型号|规格|数量|多少|具体|spec|quantity|model)/i, points: 2 },
      { pattern: /(?:明确|确定|就这个|confirmed)/i, points: 1 },
    ],
  },
  {
    key: 'budget', name: '预算', hint: '先给区间报价，再问对方的预算范围',
    signals: [
      { pattern: /(?:预算|价格|报价|多少钱|单价|budget|price|quotation|cost)/i, points: 2 },
      { pattern: /(?:\d+\s*(?:美元|美金|元|万|usd|rmb|k))/i, points: 2 },
      { pattern: /(?:可接受|能接受|range|区间)/i, points: 1 },
    ],
  },
  {
    key: 'decision', name: '决策链', hint: '问清谁拍板、谁审批，争取见到决策人',
    signals: [
      { pattern: /(?:老板|经理|总监|采购部|决策|审批|boss|manager|director|decision|approve)/i, points: 3 },
      { pattern: /(?:我负责|我说了算|拍板|final say)/i, points: 2 },
    ],
  },
  {
    key: 'timeline', name: '时间线', hint: '问预计采购时间与项目节点',
    signals: [
      { pattern: /(?:本周|下周|尽快|马上|月底|季度|asap|urgent|this week|next month|deadline)/i, points: 2 },
      { pattern: /(?:\d+\s*(?:天|周|月|days?|weeks?|months?))/i, points: 2 },
      { pattern: /(?:计划|预计|plan|expect)/i, points: 1 },
    ],
  },
  {
    key: 'tech', name: '技术匹配', hint: '发参数表与样品，确认技术指标',
    signals: [
      { pattern: /(?:技术|参数|规格|认证|样品|测试|technical|spec|sample|certificate|test)/i, points: 2 },
      { pattern: /(?:符合|满足|匹配|fit|meet|compatible)/i, points: 2 },
      { pattern: /(?:CE|ISO|RoHS|FDA)/i, points: 1 },
    ],
  },
  {
    key: 'priceSensitive', name: '价格敏感', hint: '用价值与总成本回应，不急着降价',
    signals: [
      { pattern: /(?:太贵|贵了|便宜|折扣|优惠|议价|discount|expensive|cheaper|best price)/i, points: 3 },
      { pattern: /(?:对比|别家|同行|competitor|compare)/i, points: 2 },
    ],
  },
  {
    key: 'competition', name: '竞争', hint: '问对方还在比较谁，突出差异点',
    signals: [
      { pattern: /(?:另一家|其他供应商|对比|比价|供应商|another supplier|other vendor|compare|quote from)/i, points: 3 },
      { pattern: /(?:更便宜|更低|better|cheaper)/i, points: 2 },
    ],
  },
  {
    key: 'risk', name: '风险', hint: '主动讲清质保、售后与退换条款',
    signals: [
      { pattern: /(?:担心|风险|质量|售后|退货|纠纷|risk|concern|worry|warranty|after-sales|refund)/i, points: 2 },
      { pattern: /(?:必须|一定|保证|guarantee|must)/i, points: 1 },
      { pattern: /(?:不确定|再看看|考虑一下|not sure|hesitate)/i, points: 2 },
    ],
  },
  {
    key: 'nextStep', name: '下一步', hint: '给一个二选一的行动：寄样还是先出报价单',
    signals: [
      { pattern: /(?:安排|寄样|发样|开会|面谈|约|电话|邮件|send sample|meeting|call|visit|schedule)/i, points: 3 },
      { pattern: /(?:请|麻烦|能否|可以|could you|please|can you)/i, points: 1 },
      { pattern: /(?:报价单|合同|PI|proforma|contract)/i, points: 1 },
    ],
  },
  {
    key: 'info', name: '信息完整', hint: '补齐公司、联系人、产品与数量四项基本信息',
    signals: [],
  },
]

function sentencesOf (text: string): string[] {
  return text.split(/[。！？!?\n;；]+/).map(item => item.trim()).filter(Boolean)
}

/** 回复十维分析：每维 0-5 分并引用原话，总分 50 换算成 HOT / WARM / COLD。 */
export function analyzeReply (reply: string, facts: Record<string, unknown> = {}): ReplyAnalysis {
  const text = reply.trim()
  const sentences = sentencesOf(text)
  const dims = REPLY_DIMENSIONS.map((rule): ReplyDimension => {
    let score = 0
    const evidence: string[] = []
    if (rule.key === 'info') {
      if (text.length >= 30) score += 1
      if (/(?:公司|工厂|我们|we are|our company)/i.test(text)) score += 1
      if (/(?:微信|wechat|电话|phone|邮箱|email|@)/i.test(text)) score += 1
      if (/(?:产品|型号|规格|product|model|spec)/i.test(text)) score += 1
      if (!isBlank(facts.company) || !isBlank(facts.buyer) || !isBlank(facts.contact)) score += 1
      for (const sentence of sentences) {
        if (evidence.length >= 3) break
        if (/(?:公司|微信|电话|邮箱|产品|型号|工厂|we are|our company)/i.test(sentence)) evidence.push(sentence)
      }
    } else {
      for (const signal of rule.signals) {
        const hit = sentences.find(sentence => signal.pattern.test(sentence))
        if (!hit) continue
        score += signal.points
        if (!evidence.includes(hit)) evidence.push(hit)
      }
    }
    const capped = Math.min(5, score)
    return { key: rule.key, name: rule.name, score: capped, max: 5, evidence: evidence.slice(0, 3), hint: capped < 3 ? rule.hint : '' }
  })
  const total = dims.reduce((sum, dim) => sum + dim.score, 0)
  const max = dims.length * 5
  const temperature = total >= 30 ? 'HOT' : total >= 15 ? 'WARM' : 'COLD'
  const strong = dims.filter(dim => dim.score >= 4).map(dim => dim.name)
  const weak = dims.filter(dim => dim.score <= 1).map(dim => dim.name)
  const summary = [
    `回复温度：${temperature}（${total}/${max}）`,
    strong.length ? `信号明确：${strong.join('、')}` : '没有明显强信号',
    weak.length ? `需要补问：${weak.join('、')}` : '各维度均有信息',
  ].join('；')
  return { dims, total, max, temperature, summary }
}

function rowsBody (body: Record<string, unknown>): Array<Record<string, unknown>> {
  const rows = body.rows
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('请提供要处理的表格行：rows 需为非空的对象数组')
  return rows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('表格行必须是对象：每一行应是以表头为键的记录')
    return row as Record<string, unknown>
  })
}

function factsOf (value: unknown): CopyFacts {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as CopyFacts : {}
}

/** 外贸模块：只读列定义；写入做归一化、去重、文案检查与回复分析，均为纯计算。 */
export function createTradeModule (): HubModule {
  return {
    name: 'trade',
    actions: ['trade'],
    read: (_deps, action) => {
      if (action === 'trade/columns') return { columns: TRADE_COLUMNS, total: TRADE_COLUMNS.length }
      throw new Error('接口不存在')
    },
    write: (_deps, action, body) => {
      if (action === 'trade/normalize') {
        const result = normalizeTradeRows(rowsBody(body))
        return { ...result, columns: TRADE_COLUMNS.length }
      }
      if (action === 'trade/dedupe') return dedupeTradeRows(rowsBody(body))
      if (action === 'trade/copy-check') {
        const text = String(body.text ?? '').trim()
        if (!text) throw new Error('请提供要检查的外联文案（text）')
        const facts = factsOf(body.facts)
        return { ...checkOutreachCopy(text, facts), fabe: checkFabe(text) }
      }
      if (action === 'trade/reply-analysis') {
        const reply = String(body.reply ?? '').trim()
        if (!reply) throw new Error('请提供客户回复原文（reply）再分析')
        return analyzeReply(reply, factsOf(body.facts))
      }
      throw new Error('接口不存在')
    },
  }
}
