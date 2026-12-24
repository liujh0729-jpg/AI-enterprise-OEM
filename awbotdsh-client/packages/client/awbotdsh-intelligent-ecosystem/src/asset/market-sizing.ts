/**
 * 市场测算与商业信息检索模板（纯函数）。
 * 市场测算口径借鉴 market-research 技能包（TAM/SAM/SOM、证据分级），
 * 检索模板借鉴 tianji-business-search（工商/股东/风险/融资等查询句式）；
 * 实现为本仓库自写 TS，不调任何第三方商业查询平台。
 */

export type EvidenceLevel = 'A' | 'B' | 'C' | 'D'

export const EVIDENCE_GRADES: Record<EvidenceLevel, { label: string; weight: number; hint: string }> = {
  A: { label: '一手权威', weight: 1, hint: '官方统计、监管披露、企业年报原文' },
  B: { label: '可靠二手', weight: 0.75, hint: '行业协会、第三方研究机构、主流财经媒体' },
  C: { label: '弱证据', weight: 0.5, hint: '媒体转述、厂商自述、社区讨论' },
  D: { label: '推测', weight: 0.25, hint: '个人推断、未标注来源的数字' },
}

export interface MarketSizingInput {
  /** 目标市场规模（自上而下）：行业总规模。 */
  tam?: number
  /** 可服务市场比例（地域/客户类型/产品形态的过滤）。 */
  samShare?: number
  /** 可获得市场比例（渠道与竞争能力的过滤）。 */
  somShare?: number
  /** 自下而上：目标客户数 × 年均可支付 × 渗透率。 */
  customers?: number
  annualSpend?: number
  penetration?: number
  /** 证据分级与置信度（A-D）。 */
  evidence?: EvidenceLevel[]
}

/** TAM/SAM/SOM 测算：自上而下与自下而上两种口径，并给证据加权置信度。 */
export function marketSizing (input: MarketSizingInput): {
  tam: number | null
  sam: number | null
  som: number | null
  bottomUp: number | null
  confidence: number
  evidence: Array<{ level: EvidenceLevel; label: string; weight: number }>
  notes: string[]
} {
  const tam = Number.isFinite(input.tam) ? input.tam ?? null : null
  const samShare = clampRatio(input.samShare ?? 1)
  const somShare = clampRatio(input.somShare ?? 1)
  const sam = tam !== null ? tam * samShare : null
  const som = sam !== null ? sam * somShare : null
  const bottomUp = input.customers !== undefined && input.annualSpend !== undefined
    ? input.customers * input.annualSpend * clampRatio(input.penetration ?? 1)
    : null
  const rawEvidence = Array.isArray(input.evidence) ? input.evidence : []
  const evidence = rawEvidence.filter((level): level is EvidenceLevel => Object.hasOwn(EVIDENCE_GRADES, level))
    .map(level => ({ level, label: EVIDENCE_GRADES[level].label, weight: EVIDENCE_GRADES[level].weight }))
  const confidence = evidence.length ? evidence.reduce((sum, item) => sum + item.weight, 0) / evidence.length : 0
  const notes: string[] = []
  if (tam === null && bottomUp === null) notes.push('缺少市场规模输入：至少给自上而下的行业规模，或自下而上的客户数×年均可支付。')
  if (tam !== null && bottomUp !== null) {
    const ratio = bottomUp / tam
    if (ratio > 3 || ratio < 1 / 3) notes.push(`自上而下与自下而上差异超过 3 倍（${(ratio * 100).toFixed(0)}%），需核对口径。`)
  }
  if (!evidence.length) notes.push('未提供证据分级，置信度为 0。')
  if (somShare > samShare) notes.push('SOM 比例不应大于 SAM 比例。')
  return { tam, sam, som, bottomUp, confidence: Math.round(confidence * 100) / 100, evidence, notes }
}

function clampRatio (value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(0, Math.min(1, value > 1 ? value / 100 : value))
}

/** 商业信息检索类型：对应 tianji-business-search 的查询维度。 */
export const BUSINESS_QUERY_TYPES = {
  basic: '基础工商',
  shareholder: '股东与法人',
  risk: '经营风险',
  finance: '融资上市',
  news: '新闻动态',
  contact: '联系方式',
} as const

export type BusinessQueryType = keyof typeof BUSINESS_QUERY_TYPES

/**
 * 生成检索句式（供我们的采集通道执行）：每类给 1-3 条关键词查询。
 * 只生成查询文本，不发起请求。
 */
export function businessQueries (name: string, type: BusinessQueryType | 'all' = 'basic'): Array<{ type: BusinessQueryType; label: string; query: string }> {
  const company = String(name ?? '').trim()
  if (!company) return []
  const templates: Record<BusinessQueryType, string[]> = {
    basic: [`${company} 工商信息 注册资本 成立时间 经营状态`, `${company} 统一社会信用代码`],
    shareholder: [`${company} 股东 法人代表 持股比例`, `${company} 实际控制人`],
    risk: [`${company} 失信 被执行人 行政处罚`, `${company} 裁判文书 诉讼 经营异常`],
    finance: [`${company} 融资 投资方 估值`, `${company} IPO 上市`],
    news: [`${company} 最新 新闻 动态`, `${company} 媒体报道`],
    contact: [`${company} 官网 联系方式 地址`],
  }
  if (type !== 'all' && !Object.hasOwn(BUSINESS_QUERY_TYPES, type)) {
    throw new RangeError(`未知的商业查询类型：${String(type)}（可选 basic/shareholder/risk/finance/news/contact/all）`)
  }
  const types = type === 'all' ? (Object.keys(templates) as BusinessQueryType[]) : [type]
  return types.flatMap(item =>
    templates[item].map(query => ({ type: item, label: BUSINESS_QUERY_TYPES[item], query })))
}
