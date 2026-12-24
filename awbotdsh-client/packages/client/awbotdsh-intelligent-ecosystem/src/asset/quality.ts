/**
 * 财务质量体检与护城河评分（纯函数，基于用户提供的报表数据）。
 * 方法学借鉴 valuation-analysis 的《股市真规则》六危险信号与护城河分析，
 * 实现为本仓库自写 TS；只给出风险提示与评分依据，不构成投资建议。
 */

export type Severity = '高危' | '中危' | '注意'

export interface RedFlag {
  signal: string
  severity: Severity
  details: string
  explanation: string
}

export interface RedFlagInput {
  revenueCurrent: number
  revenuePrior: number
  netIncomeCurrent: number
  netIncomePrior: number
  operatingCfCurrent: number
  operatingCfPrior: number
  receivablesCurrent: number
  receivablesPrior: number
  inventoryCurrent: number
  inventoryPrior: number
  nonrecurringCount3y?: number
  totalNonrecurringAmount?: number
  acquisitionCount3y?: number
  totalAcquisitionCost?: number
  marketCap?: number
  cfoDeparture?: boolean
  auditorChange?: boolean
}

const growth = (current: number, prior: number): number =>
  prior > 0 ? (current - prior) / prior : prior < 0 ? (current - prior) / Math.abs(prior) : 0

const RED_FLAG_REQUIRED_FIELDS = ['revenueCurrent', 'revenuePrior', 'netIncomeCurrent', 'netIncomePrior', 'operatingCfCurrent', 'operatingCfPrior', 'receivablesCurrent', 'receivablesPrior', 'inventoryCurrent', 'inventoryPrior'] as const

/**
 * 财务危险信号体检：现金流与利润背离、应收增速、存货积压、频繁非经常性调整、
 * 连续收购、CFO 离职与审计师变更；给出综合评级。
 */
export function redFlagCheck (input: RedFlagInput): {
  flags: RedFlag[]
  flagCount: number
  highRiskCount: number
  mediumRiskCount: number
  rating: '高风险' | '中风险' | '低风险' | '健康'
  summary: string
  growthRates: Record<string, number>
} {
  // 必填报表字段缺失或非有限数值时不能给出「健康」这类正面结论；直接调用方也要拿到可读错误。
  const row = input && typeof input === 'object' ? input as unknown as Record<string, unknown> : {}
  const missing = RED_FLAG_REQUIRED_FIELDS.filter((field) => {
    const value = row[field]
    return typeof value !== 'number' || !Number.isFinite(value)
  })
  if (missing.length) throw new RangeError(`缺少必填字段：${missing.join(', ')}`)
  const revenue = growth(input.revenueCurrent, input.revenuePrior)
  const netIncome = growth(input.netIncomeCurrent, input.netIncomePrior)
  const operatingCf = growth(input.operatingCfCurrent, input.operatingCfPrior)
  const receivables = growth(input.receivablesCurrent, input.receivablesPrior)
  const inventory = growth(input.inventoryCurrent, input.inventoryPrior)
  const flags: RedFlag[] = []

  if (netIncome > 0.1 && operatingCf < 0) {
    flags.push({ signal: '现金流衰退', severity: '高危', details: `净利润增长 ${(netIncome * 100).toFixed(1)}%，经营现金流 ${(operatingCf * 100).toFixed(1)}%`, explanation: '利润可能没有转化为现金，应收或存货积压' })
  } else if (netIncome - operatingCf > 0.15) {
    flags.push({ signal: '盈利质量存疑', severity: '中危', details: `净利润增长（${(netIncome * 100).toFixed(1)}%）远超经营现金流（${(operatingCf * 100).toFixed(1)}%）`, explanation: '盈利质量可能较低' })
  }
  if (receivables > revenue * 1.2) {
    flags.push({ signal: '应收账款异常增长', severity: '高危', details: `应收增长 ${(receivables * 100).toFixed(1)}% > 收入增长 ${(revenue * 100).toFixed(1)}%`, explanation: '可能放宽信用刺激销售，或回款困难' })
  }
  if (inventory > revenue * 1.3) {
    flags.push({ signal: '存货积压', severity: '中危', details: `存货增长 ${(inventory * 100).toFixed(1)}% > 收入增长 ${(revenue * 100).toFixed(1)}%`, explanation: '可能需求萎缩或过度生产' })
  }
  if ((input.nonrecurringCount3y ?? 0) >= 2) {
    flags.push({ signal: '连续非经常性费用', severity: '高危', details: `3 年内 ${input.nonrecurringCount3y} 次非经常性调整`, explanation: '可能把经营费用藏在非经常性项目里' })
  }
  const marketCap = input.marketCap ?? 1
  if ((input.acquisitionCount3y ?? 0) >= 2 || (input.totalAcquisitionCost ?? 0) > marketCap * 0.3) {
    flags.push({ signal: '连续收购', severity: '中危', details: `3 年内 ${input.acquisitionCount3y ?? 0} 次收购`, explanation: '财务资料被多次改写，整合风险高' })
  }
  if (input.cfoDeparture) flags.push({ signal: 'CFO 离职', severity: '高危', details: '首席财务官近期离职', explanation: '可能是财务问题信号' })
  if (input.auditorChange) flags.push({ signal: '审计师变更', severity: '高危', details: '近期更换审计师', explanation: '可能存在审计分歧' })

  const highRiskCount = flags.filter(flag => flag.severity === '高危').length
  const mediumRiskCount = flags.filter(flag => flag.severity === '中危').length
  const rating = highRiskCount >= 2 ? '高风险' : highRiskCount === 1 || mediumRiskCount >= 2 ? '中风险' : flags.length > 0 ? '低风险' : '健康'
  const summary = rating === '高风险' ? '多个高危信号，建议回避并深入核查'
    : rating === '中风险' ? '需要深入调查'
      : rating === '低风险' ? '保持警惕' : '无明显危险信号'
  return { flags, flagCount: flags.length, highRiskCount, mediumRiskCount, rating, summary, growthRates: { revenue, netIncome, operatingCf, receivables, inventory } }
}

export interface MoatInput {
  /** 已识别的护城河来源（取 MOAT_SOURCES 的 key）。 */
  sources: string[]
  /** 过去 5 年 ROE 序列。 */
  roe: number[]
  /** 过去 5 年毛利率序列。 */
  grossMargin: number[]
  /** 护城河可维持年限估计。 */
  durationYears?: number
}

export const MOAT_SOURCES: Record<string, { label: string; weight: number }> = {
  intangible: { label: '无形资产（品牌/专利/牌照）', weight: 20 },
  switching: { label: '转换成本', weight: 20 },
  network: { label: '网络效应', weight: 20 },
  cost: { label: '成本优势', weight: 20 },
  scale: { label: '规模优势', weight: 20 },
}

/** 护城河评分：来源广度 + 盈利稳定性（ROE）+ 定价能力（毛利率）→ 宽度与等级。 */
export function moatScore (input: MoatInput): {
  sources: Array<{ key: string; label: string; weight: number }>
  profitability: number
  pricingPower: number
  total: number
  width: '宽' | '窄' | '无'
  strength: 'strong' | 'average' | 'weak'
  notes: string[]
} {
  const rawSources = Array.isArray(input.sources) ? input.sources : []
  const sources = rawSources.filter(key => Object.hasOwn(MOAT_SOURCES, key)).map(key => ({ key, label: MOAT_SOURCES[key]?.label ?? key, weight: MOAT_SOURCES[key]?.weight ?? 0 }))
  const grossMargin = Array.isArray(input.grossMargin) ? input.grossMargin : []
  const roe = Array.isArray(input.roe) ? input.roe : []
  const average = (values: number[]): number => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
  const roeAverage = average(roe)
  const marginAverage = average(grossMargin)
  // 用 reduce 求极值，避免大数组展开参数触发调用栈溢出。
  const marginRange = grossMargin.length > 1
    ? grossMargin.reduce((high, value) => Math.max(high, value), grossMargin[0] ?? 0) - grossMargin.reduce((low, value) => Math.min(low, value), grossMargin[0] ?? 0)
    : 0
  const marginStability = grossMargin.length > 1
    ? 1 - Math.min(1, marginRange / Math.max(0.01, Math.abs(marginAverage)))
    : 0.5
  const profitability = Math.max(0, Math.min(1, roeAverage / 0.2))
  const pricingPower = Math.max(0, Math.min(1, marginAverage / 0.5)) * (0.5 + 0.5 * marginStability)
  const sourceScore = Math.min(1, sources.length / 4)
  const duration = Math.max(0, Math.min(1, (input.durationYears ?? 5) / 20))
  const total = Math.round((sourceScore * 0.4 + profitability * 0.3 + pricingPower * 0.2 + duration * 0.1) * 100)
  const width = total >= 60 ? '宽' : total >= 35 ? '窄' : '无'
  const strength = width === '宽' ? 'strong' : width === '窄' ? 'average' : 'weak'
  const notes: string[] = []
  if (roeAverage < 0.1) notes.push('长期 ROE 低于 10%，护城河证据不足')
  if (marginAverage < 0.15) notes.push('毛利率偏低，定价能力有限')
  if (sources.length < 2) notes.push('护城河来源少于 2 项，持续性需谨慎')
  if (marginStability < 0.5) notes.push('毛利率波动较大，需核对行业周期')
  return { sources, profitability, pricingPower, total, width, strength, notes }
}
