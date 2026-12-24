/**
 * 价值投资估值（纯函数）：DCF 多阶段、折现率风险调整、安全边际、格雷厄姆数值、NCAV、
 * 估值分位与综合评分。方法学借鉴 valuation-analysis（弗兰克小斯基）与 aistockresearcher，
 * 实现为本仓库自写 TS；不联网、不依赖 akshare 等外部库，也不产出买卖指令。
 */

const finite = (value: number): boolean => Number.isFinite(value)
const round2 = (value: number): number => Math.round(value * 100) / 100

/** 晨星式折现率基准：按公司风险档取默认折现率与要求的安全边际。 */
export const DISCOUNT_PRESETS: Record<string, { label: string; discountRate: number; requiredMargin: number }> = {
  strong_moat: { label: '强护城河', discountRate: 0.09, requiredMargin: 0.2 },
  average: { label: '一般公司', discountRate: 0.105, requiredMargin: 0.35 },
  high_risk: { label: '高风险公司', discountRate: 0.14, requiredMargin: 0.6 },
}

/** 折现率风险调整项：每项叠加到基准折现率上。 */
export const RISK_ADJUSTMENTS: Record<string, { label: string; adjustment: number }> = {
  small_size: { label: '小市值', adjustment: 0.015 },
  high_leverage: { label: '高负债', adjustment: 0.015 },
  cyclical: { label: '周期性行业', adjustment: 0.015 },
  poor_management: { label: '管理层可信度低', adjustment: 0.01 },
  weak_moat: { label: '弱竞争优势', adjustment: 0.015 },
  complexity: { label: '业务复杂', adjustment: 0.01 },
}

/** 折现率 = 基准 + 各风险因素调整之和；返回明细便于解释。 */
export function discountRateOf (baseRate = 0.105, riskFactors: readonly string[] = []): { rate: number; items: Array<{ key: string; label: string; adjustment: number }> } {
  const factors = Array.isArray(riskFactors) ? riskFactors : []
  const items = factors
    .filter(key => Object.hasOwn(RISK_ADJUSTMENTS, key))
    .map(key => ({ key, label: RISK_ADJUSTMENTS[key]?.label ?? key, adjustment: RISK_ADJUSTMENTS[key]?.adjustment ?? 0 }))
  const rate = items.reduce((sum, item) => sum + item.adjustment, baseRate)
  return { rate: Math.round(rate * 10000) / 10000, items }
}

/** 递减增长率序列：前 5 年按基准增速，之后每年按衰减率收敛。 */
export function growthRatesOf (baseGrowth: number, decayRate = 0.2, years = 10): number[] {
  const rates: number[] = []
  let growth = baseGrowth
  for (let index = 0; index < years; index += 1) {
    if (index >= 5) growth *= 1 - decayRate
    rates.push(growth)
  }
  return rates
}

export interface DcfInput {
  currentFcf: number
  growthRates: number[]
  terminalGrowth: number
  discountRate: number
  netDebt?: number
  sharesOutstanding?: number
}

export interface DcfResult {
  projections: Array<{ year: number; fcf: number; growth: number; pv: number }>
  pvForecast: number
  terminalValue: number
  pvTerminal: number
  enterpriseValue: number
  netDebt: number
  equityValue: number
  /** 未传总股本时为企业总股权价值口径，没有有效总股本时为 null。 */
  sharesOutstanding: number | null
  /** 缺少有效总股本时为 null：此时 equityValue 是总股权价值，不能当作每股价值使用。 */
  intrinsicValuePerShare: number | null
}

/** 两段式 DCF：预测期逐年折现 + 永续年金终值。 */
export function calculateDcf (input: DcfInput): DcfResult {
  const netDebt = input.netDebt ?? 0
  const rawShares = input.sharesOutstanding
  const shares = rawShares !== undefined && finite(rawShares) && rawShares > 0 ? rawShares : null
  if (!finite(input.currentFcf) || input.currentFcf <= 0) throw new RangeError('自由现金流必须为正数')
  if (!finite(input.terminalGrowth) || input.terminalGrowth < 0 || input.terminalGrowth >= input.discountRate) {
    throw new RangeError('永续增速必须非负且小于折现率')
  }
  let fcf = input.currentFcf
  let pvForecast = 0
  const projections: DcfResult['projections'] = []
  input.growthRates.forEach((growth, index) => {
    const year = index + 1
    fcf *= 1 + growth
    const pv = fcf / (1 + input.discountRate) ** year
    pvForecast += pv
    projections.push({ year, fcf, growth, pv })
  })
  const terminalValue = (fcf * (1 + input.terminalGrowth)) / (input.discountRate - input.terminalGrowth)
  const pvTerminal = terminalValue / (1 + input.discountRate) ** input.growthRates.length
  const enterpriseValue = pvForecast + pvTerminal
  const equityValue = enterpriseValue - netDebt
  return {
    projections,
    pvForecast,
    terminalValue,
    pvTerminal,
    enterpriseValue,
    netDebt,
    equityValue,
    sharesOutstanding: shares,
    intrinsicValuePerShare: shares === null ? null : equityValue / shares,
  }
}

/** 安全边际 = (内在价值 − 现价) / 内在价值；内在价值非正时为 0。 */
export function safetyMarginOf (intrinsicValue: number, currentPrice: number): number {
  if (!finite(intrinsicValue) || intrinsicValue <= 0) return 0
  return (intrinsicValue - currentPrice) / intrinsicValue
}

export interface OpportunityAssessment {
  safetyMargin: number
  requiredMargin: number
  category: string
  qualifies: boolean
  note: string
}

/**
 * 机会评估：安全边际是否达到该护城河档位的要求。
 * 只给出「是否达到估值纪律」的判断，不给买入/卖出指令。
 */
export function assessOpportunity (intrinsicValue: number, currentPrice: number, moatStrength: 'strong' | 'average' | 'weak' = 'average'): OpportunityAssessment {
  const margin = safetyMarginOf(intrinsicValue, currentPrice)
  const preset = moatStrength === 'strong' ? DISCOUNT_PRESETS.strong_moat : moatStrength === 'weak' ? DISCOUNT_PRESETS.high_risk : DISCOUNT_PRESETS.average
  const required = preset?.requiredMargin ?? 0.35
  return {
    safetyMargin: margin,
    requiredMargin: required,
    category: preset?.label ?? '一般公司',
    qualifies: margin >= required,
    note: margin >= required
      ? `安全边际 ${(margin * 100).toFixed(1)}% ≥ 要求 ${(required * 100).toFixed(0)}%`
      : margin >= 0
        ? `安全边际 ${(margin * 100).toFixed(1)}% < 要求 ${(required * 100).toFixed(0)}%，等待更好价格`
        : `现价高于内在价值 ${(-margin * 100).toFixed(1)}%`,
  }
}

/** 乐观/中性/悲观三情景：增速乘系数、折现率微调。缺总股本时每股价值为 null。 */
export function scenarioAnalysis (input: DcfInput & { baseGrowth: number; currentPrice: number }): Record<string, { intrinsicValue: number | null; safetyMargin: number | null; discountRate: number; avgGrowth: number }> {
  const scenarios = {
    optimistic: { growthFactor: 1.2, discountAdj: -0.005 },
    neutral: { growthFactor: 1, discountAdj: 0 },
    pessimistic: { growthFactor: 0.8, discountAdj: 0.01 },
  }
  const result: Record<string, { intrinsicValue: number | null; safetyMargin: number | null; discountRate: number; avgGrowth: number }> = {}
  for (const [key, config] of Object.entries(scenarios)) {
    const avgGrowth = input.baseGrowth * config.growthFactor
    const discountRate = input.discountRate + config.discountAdj
    const dcf = calculateDcf({
      currentFcf: input.currentFcf,
      growthRates: growthRatesOf(avgGrowth),
      terminalGrowth: Math.min(input.terminalGrowth, discountRate - 0.01),
      discountRate,
      netDebt: input.netDebt ?? 0,
      ...(input.sharesOutstanding === undefined ? {} : { sharesOutstanding: input.sharesOutstanding }),
    })
    result[key] = {
      intrinsicValue: dcf.intrinsicValuePerShare,
      safetyMargin: dcf.intrinsicValuePerShare === null ? null : safetyMarginOf(dcf.intrinsicValuePerShare, input.currentPrice),
      discountRate,
      avgGrowth,
    }
  }
  return result
}

/** 格雷厄姆数值 = √(22.5 × EPS × 每股净资产)。 */
export function grahamNumber (eps: number, bvps: number): number {
  if (!finite(eps) || !finite(bvps) || eps <= 0 || bvps <= 0) return 0
  return Math.sqrt(22.5 * eps * bvps)
}

/** NCAV = 流动资产 − 总负债（格雷厄姆净流动资产价值）。 */
export function ncav (netCurrentAssets: number, totalLiabilities: number): number {
  return netCurrentAssets - totalLiabilities
}

/** 当前值在历史序列中的分位（0-100），过滤非正与异常大值，样本不足 5 个返回 50。 */
export function percentileOf (values: readonly number[], current: number): number {
  const source = Array.isArray(values) ? values : []
  const valid = source.filter(value => value > 0 && value < 10000).sort((a, b) => a - b)
  if (valid.length < 5) return 50
  const rank = valid.filter(value => value < current).length
  return Math.max(0, Math.min(100, ((rank + 0.5) / valid.length) * 100))
}

export interface ValuationInput {
  pe?: number
  pb?: number
  pcf?: number
  ps?: number
  price?: number
  eps?: number
  bvps?: number
  fcf?: number
  growthRate?: number
  sharesOutstanding?: number
  peHistory?: number[]
  pbHistory?: number[]
  pcfHistory?: number[]
  psHistory?: number[]
}

/** 综合估值：历史分位 → 加权评分 → 估值状态；与格雷厄姆数值、DCF 交叉给出安全边际。 */
export function valuationAnalysis (input: ValuationInput): {
  pe: number
  pb: number
  pePercentile: number
  pbPercentile: number
  pcfPercentile: number
  psPercentile: number
  score: number
  signal: '低估' | '中性' | '高估'
  state: string
  grahamNumber: number
  dcfValue: number | null
  marginOfSafety: number
  confidence: number
} {
  // 工具面或直接调用可能绕过路由校验，非数组历史序列按缺省处理，不能让 .filter 抛 500。
  const history = (value: unknown): number[] => Array.isArray(value) ? value as number[] : []
  const peHistory = history(input.peHistory)
  const pbHistory = history(input.pbHistory)
  const pcfHistory = history(input.pcfHistory)
  const psHistory = history(input.psHistory)
  const pe = input.pe ?? 0
  const pb = input.pb ?? 0
  const pcf = input.pcf ?? 0
  const ps = input.ps ?? 0
  const price = input.price ?? 0
  const pePercentile = percentileOf(peHistory, pe)
  const pbPercentile = percentileOf(pbHistory, pb)
  const pcfPercentile = percentileOf(pcfHistory, pcf)
  const psPercentile = percentileOf(psHistory, ps)

  let score = 0
  const band = (value: number, low: number, lowGain: number, high: number, highLoss: number): number =>
    value < low ? lowGain : value < 40 ? lowGain / 2 : value > high ? -highLoss : value > 60 ? -highLoss / 2 : 0
  score += band(pePercentile, 20, 40, 80, 40)
  score += band(pbPercentile, 20, 30, 80, 30)
  score += pcfPercentile < 30 ? 15 : pcfPercentile > 70 ? -15 : 0
  score += psPercentile < 30 ? 15 : psPercentile > 70 ? -15 : 0
  score = Math.max(-100, Math.min(100, score))

  const state =
    pe <= 0 || pb <= 0
      ? '无法判断'
      : pePercentile > 80 && pbPercentile > 80
        ? '泡沫'
        : pePercentile > 60 && pbPercentile > 60
          ? '偏高'
          : pePercentile < 20 && pbPercentile < 20
            ? '偏低'
            : '正常'

  const graham = grahamNumber(input.eps ?? 0, input.bvps ?? 0)
  const dcfValue = (input.fcf ?? 0) > 0
    ? calculateDcf({
        currentFcf: input.fcf ?? 0,
        growthRates: growthRatesOf(input.growthRate ?? 0.15),
        terminalGrowth: 0.025,
        discountRate: 0.08,
        ...(input.sharesOutstanding === undefined ? {} : { sharesOutstanding: input.sharesOutstanding }),
      }).intrinsicValuePerShare
    : null
  const anchor = graham > 0 ? graham : dcfValue ?? 0
  const marginOfSafety = anchor > 0 && price > 0 ? ((anchor - price) / price) * 100 : 0

  return {
    pe: round2(pe),
    pb: round2(pb),
    pePercentile: Math.round(pePercentile * 10) / 10,
    pbPercentile: Math.round(pbPercentile * 10) / 10,
    pcfPercentile: Math.round(pcfPercentile * 10) / 10,
    psPercentile: Math.round(psPercentile * 10) / 10,
    score,
    signal: score > 20 ? '低估' : score < -20 ? '高估' : '中性',
    state,
    grahamNumber: round2(graham),
    dcfValue: dcfValue === null ? null : round2(dcfValue),
    marginOfSafety: Math.round(marginOfSafety * 10) / 10,
    confidence: Math.round(Math.min(0.9, 0.5 + ((peHistory.length) + (pbHistory.length)) / 400) * 100) / 100,
  }
}
