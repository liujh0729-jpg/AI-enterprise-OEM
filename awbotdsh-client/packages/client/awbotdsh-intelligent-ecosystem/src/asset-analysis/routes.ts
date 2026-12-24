/**
 * 智慧分析·资产分析工具的 REST 动作分发（挂在 /api/intelligent-work/asset/* 前缀下，宿主所有者鉴权由主路由负责）。
 * 全部为无状态确定性计算：界面把行情/持仓/台账/样本等数据贴在请求体里，后端调用纯函数算子并原样返回，不落库、不联网。
 * 数值口径与 agent 工具面（src/asset/tools.ts、src/scorecard/tools.ts）同源，重能力另走 Agent 技能包。
 */
import {
  aggregateBars,
  assessOpportunity,
  boardSummary,
  calculateDcf,
  discountRateOf,
  fuseDimensions,
  grahamNumber,
  growthRatesOf,
  moatScore,
  ncav,
  redFlagCheck,
  scenarioAnalysis,
  valuationAnalysis,
  BUSINESS_QUERY_TYPES,
  businessQueries,
  compareOffers,
  mapCatalyst,
  marketSizing,
  priceTrend,
  rateImportance,
  screenStock,
  screenStocks,
  scoreSentiment,
  sectorsOf,
  sentimentLabel,
  type BusinessQueryType,
  type DimensionInput,
  type EvidenceLevel,
  type RedFlagInput,
  type EventKind,
  type OfferInput,
  type StockSnapshot,
  concentration,
  correlationMatrix,
  extraIndicators,
  financeSummary,
  fundFlowSummary,
  isAssetImportKind,
  klineSummary,
  limitPrices,
  normalizeImportRows,
  populationStabilityIndex,
  priceLimitOf,
  priceSeriesMetrics,
  relativeMetrics,
  returnsFromPrices,
  riskContributions,
  ruleMapping,
  stockCorrelation,
  technicalIndicators,
  type Period,
} from '../asset/public.ts'
import {
  bootstrapConcentration,
  concentrationIndices,
  frontierPoints,
  optimizePortfolio,
  type OptimizationMethod,
  type WeightBounds,
} from '../portfolio/public.ts'
import {
  creditProfile,
  dpdBuckets,
  ecl,
  expertLgd,
  exposureDistribution,
  stageDistribution,
  transitionMatrix,
  vintageDistribution,
  type LoanRecord,
} from '../credit/public.ts'
import {
  rwaProfile,
} from '../rwa/public.ts'
import {
  absWaterfall,
  buildScorecard,
  scoreRecords,
  type AbsTrancheInput,
  type AbsWaterfallInput,
  type ScorecardFeatureSpec,
  type ScorecardSample,
} from '../scorecard/public.ts'

function num (value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : 0
}

function nums (value: unknown): number[] {
  return Array.isArray(value) ? value.map(num) : []
}

function matrix (value: unknown): number[][] {
  if (!Array.isArray(value)) return []
  return value.map(row => (Array.isArray(row) ? row.map(num) : []))
}

function records (value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row))
    : []
}

function text (value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return ''
}

function record (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** 单个数值参数：缺省/空串给 undefined，给了就必须是有限数值，否则 400。 */
function optionalNumber (value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed)) throw new RangeError(`${field} 必须是有限数值`)
  return parsed
}

/** 数值数组参数：缺省给 undefined，给了就必须是数组且每项都是有限数值。 */
function optionalNumbers (value: unknown, field: string): number[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new RangeError(`${field} 必须是数值数组`)
  return value.map((item, index) => {
    const parsed = typeof item === 'number' ? item : typeof item === 'string' ? Number(item) : Number.NaN
    if (!Number.isFinite(parsed)) throw new RangeError(`${field}[${index}] 必须是有限数值`)
    return parsed
  })
}

/** 对象行里的数值字段：给了就必须是有限数值（字符串数字也接受），否则 400。 */
function requireFiniteFields (rows: Array<Record<string, unknown>>, fields: readonly string[], label: string): void {
  rows.forEach((row, index) => {
    for (const field of fields) {
      const value = row[field]
      if (value === undefined || value === null || value === '') continue
      const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
      if (!Number.isFinite(parsed)) throw new RangeError(`${label}[${index}].${field} 必须是有限数值`)
    }
  })
}

const NUMERIC_FIELDS = ['roe', 'roa', 'grossMargin', 'netMargin', 'debtRatio', 'revenueGrowth', 'profitGrowth', 'pe', 'pb', 'dividendYield', 'dividendYears', 'topHolderShare'] as const

/** 请求体 → 选股快照：价格/量/高低数组 + 可选财务字段，缺的字段保持缺省。 */
function snapshotOf (body: Record<string, unknown>): StockSnapshot {
  const snapshot: StockSnapshot = {
    code: text(body.code),
    name: text(body.name),
    close: nums(body.close),
    volume: nums(body.volume),
  }
  for (const field of NUMERIC_FIELDS) {
    if (body[field] !== undefined) snapshot[field] = num(body[field])
  }
  return snapshot
}

const RED_FLAG_REQUIRED = ['revenueCurrent', 'revenuePrior', 'netIncomeCurrent', 'netIncomePrior', 'operatingCfCurrent', 'operatingCfPrior', 'receivablesCurrent', 'receivablesPrior', 'inventoryCurrent', 'inventoryPrior'] as const
const RED_FLAG_OPTIONAL = ['nonrecurringCount3y', 'totalNonrecurringAmount', 'acquisitionCount3y', 'totalAcquisitionCost', 'marketCap'] as const

/** 请求体 → 危险信号体检输入：10 个两期报表字段必填，其余数值字段给了就必须合法。 */
function redFlagInput (body: Record<string, unknown>): RedFlagInput {
  const missing = RED_FLAG_REQUIRED.filter(field => optionalNumber(body[field], field) === undefined)
  if (missing.length) throw new RangeError(`缺少必填字段：${missing.join(', ')}`)
  const input: RedFlagInput = {
    revenueCurrent: optionalNumber(body.revenueCurrent, 'revenueCurrent') ?? 0,
    revenuePrior: optionalNumber(body.revenuePrior, 'revenuePrior') ?? 0,
    netIncomeCurrent: optionalNumber(body.netIncomeCurrent, 'netIncomeCurrent') ?? 0,
    netIncomePrior: optionalNumber(body.netIncomePrior, 'netIncomePrior') ?? 0,
    operatingCfCurrent: optionalNumber(body.operatingCfCurrent, 'operatingCfCurrent') ?? 0,
    operatingCfPrior: optionalNumber(body.operatingCfPrior, 'operatingCfPrior') ?? 0,
    receivablesCurrent: optionalNumber(body.receivablesCurrent, 'receivablesCurrent') ?? 0,
    receivablesPrior: optionalNumber(body.receivablesPrior, 'receivablesPrior') ?? 0,
    inventoryCurrent: optionalNumber(body.inventoryCurrent, 'inventoryCurrent') ?? 0,
    inventoryPrior: optionalNumber(body.inventoryPrior, 'inventoryPrior') ?? 0,
  }
  for (const field of RED_FLAG_OPTIONAL) {
    const value = optionalNumber(body[field], field)
    if (value !== undefined) input[field] = value
  }
  if (body.cfoDeparture === true) input.cfoDeparture = true
  if (body.auditorChange === true) input.auditorChange = true
  return input
}

const OPT_METHODS: OptimizationMethod[] = ['equal', 'inverseVolatility', 'minVariance', 'riskParity', 'hrp', 'monteCarlo']

function optMethod (value: unknown): OptimizationMethod {
  return OPT_METHODS.includes(value as OptimizationMethod) ? value as OptimizationMethod : 'minVariance'
}

/** 把请求体里的边界配置转成优化器接受的形态；缺省时交给优化器按长仓 [0,1] 处理。 */
function weightBounds (value: unknown): WeightBounds | WeightBounds[] | undefined {
  if (Array.isArray(value)) {
    const pairs = value.filter((entry): entry is [number, number] => Array.isArray(entry) && entry.length === 2)
    return pairs.length ? pairs : undefined
  }
  if (value && typeof value === 'object') {
    const entry = value as Record<string, unknown>
    if (typeof entry.min === 'number' && typeof entry.max === 'number') return { min: entry.min, max: entry.max }
  }
  return undefined
}

function importKind (value: unknown): 'quotes' | 'valuations' | 'news' | 'credit-loans' {
  const raw = text(value)
  return isAssetImportKind(raw) ? raw : 'quotes'
}

/**
 * 分发一个资产分析动作。
 * @param action - asset/ 之后的部分，如 portfolio/optimize。
 * @param body - POST 的 JSON 体；数值/数组非法时由纯函数抛 RangeError，主路由转 400。
 * @returns 可直接 JSON 序列化的计算结果。
 */
export function assetAction (action: string, body: Record<string, unknown>): unknown {
  // —— 工具一：资产研究分析（行情指标、技术指标、相关性、集中度、导入预览）——
  if (action === 'metrics') {
    const prices = nums(body.prices)
    const indicators = technicalIndicators(prices)
    const last = <T >(series: T[]): T | null => series.length ? series[series.length - 1] ?? null : null
    const benchmark = nums(body.benchmark)
    return {
      metrics: priceSeriesMetrics(prices),
      relative: benchmark.length ? relativeMetrics(returnsFromPrices(prices), returnsFromPrices(benchmark)) : null,
      latest: {
        sma20: last(indicators.sma20),
        ema20: last(indicators.ema20),
        rsi14: last(indicators.rsi14),
        macd: last(indicators.macd),
        momentum20: last(indicators.momentum20),
      },
      indicators,
    }
  }
  if (action === 'correlation') return { matrix: correlationMatrix(matrix(body.series)) }
  // —— A 股增强：K 线聚合与摘要、补充指标、资金流向、财务指标、板块归并、交易规则 ——
  if (action === 'stock/kline') {
    const period: Period = body.period === 'weekly' || body.period === 'monthly' ? body.period : 'daily'
    const bars = aggregateBars(Array.isArray(body.bars) ? body.bars : [], period)
    return { period, bars, summary: klineSummary(bars, text(body.code), text(body.name)) }
  }
  if (action === 'stock/indicators') {
    const bars = aggregateBars(Array.isArray(body.bars) ? body.bars : [], 'daily')
    return { extra: extraIndicators(bars), core: technicalIndicators(bars.map(bar => bar.close)) }
  }
  if (action === 'stock/fund-flow') return { summary: fundFlowSummary(Array.isArray(body.rows) ? body.rows : []) }
  if (action === 'stock/finance') return financeSummary(Array.isArray(body.rows) ? body.rows : [])
  if (action === 'stock/boards') return { boards: boardSummary(Array.isArray(body.rows) ? body.rows : []) }
  if (action === 'stock/correlation') {
    const series = body.series && typeof body.series === 'object' && !Array.isArray(body.series)
      ? Object.fromEntries(Object.entries(body.series as Record<string, unknown>).map(([key, value]) => [key, Array.isArray(value) ? value : []]))
      : {}
    return stockCorrelation(series)
  }
  // —— 价值投资估值与质量体检（借鉴 valuation-analysis / aistockresearcher 的方法学）——
  if (action === 'valuation/dcf') {
    const riskFactors = Array.isArray(body.riskFactors) ? body.riskFactors.map(text) : []
    const baseRate = optionalNumber(body.baseRate, 'baseRate') ?? 0.105
    const discount = discountRateOf(baseRate, riskFactors)
    const currentFcf = optionalNumber(body.currentFcf, 'currentFcf') ?? 0
    const terminalGrowth = optionalNumber(body.terminalGrowth, 'terminalGrowth') || 0.03
    const netDebt = optionalNumber(body.netDebt, 'netDebt') ?? 0
    const baseGrowth = optionalNumber(body.baseGrowth, 'baseGrowth')
    const growthRates = optionalNumbers(body.growthRates, 'growthRates') ?? growthRatesOf(baseGrowth ?? 0)
    const sharesOutstanding = optionalNumber(body.sharesOutstanding, 'sharesOutstanding')
    const dcf = calculateDcf({
      currentFcf,
      growthRates,
      terminalGrowth,
      discountRate: optionalNumber(body.discountRate, 'discountRate') ?? discount.rate,
      netDebt,
      ...(sharesOutstanding === undefined ? {} : { sharesOutstanding }),
    })
    const price = optionalNumber(body.currentPrice, 'currentPrice') ?? 0
    // 没有总股本时 intrinsicValuePerShare 为 null（equityValue 是总股权价值），不能拿去和股价比安全边际。
    const perShare = dcf.intrinsicValuePerShare
    return {
      dcf,
      discountRate: discount,
      // 带 PE/PB 历史时一并给出估值分位与综合信号，界面一次输出。
      valuation: Array.isArray(body.peHistory) || Array.isArray(body.pbHistory)
        ? valuationAnalysis({
            ...(typeof body.pe === 'number' ? { pe: body.pe } : {}),
            ...(typeof body.pb === 'number' ? { pb: body.pb } : {}),
            price,
            peHistory: Array.isArray(body.peHistory) ? body.peHistory.map(Number) : [],
            pbHistory: Array.isArray(body.pbHistory) ? body.pbHistory.map(Number) : [],
            fcf: currentFcf,
            ...(baseGrowth === undefined ? {} : { growthRate: baseGrowth }),
          })
        : null,
      opportunity: price > 0 && perShare !== null ? assessOpportunity(perShare, price, body.moatStrength === 'strong' ? 'strong' : body.moatStrength === 'weak' ? 'weak' : 'average') : null,
      // 三情景以用户给的基础增速为准；没给基础增速时不编造。
      scenarios: price > 0 && baseGrowth !== undefined
        ? scenarioAnalysis({
            currentFcf,
            growthRates: [],
            terminalGrowth,
            discountRate: discount.rate,
            netDebt,
            ...(sharesOutstanding === undefined ? {} : { sharesOutstanding }),
            baseGrowth,
            currentPrice: price,
          })
        : null,
    }
  }
  if (action === 'valuation/analysis') {
    const field = (name: string): number | undefined => optionalNumber(body[name], name)
    const history = (name: string): number[] | undefined => optionalNumbers(body[name], name)
    const pe = field('pe')
    const pb = field('pb')
    const pcf = field('pcf')
    const ps = field('ps')
    const price = field('price')
    const eps = field('eps')
    const bvps = field('bvps')
    const fcf = field('fcf')
    const growthRate = field('growthRate')
    const sharesOutstanding = field('sharesOutstanding')
    const peHistory = history('peHistory')
    const pbHistory = history('pbHistory')
    const pcfHistory = history('pcfHistory')
    const psHistory = history('psHistory')
    return valuationAnalysis({
      ...(pe === undefined ? {} : { pe }),
      ...(pb === undefined ? {} : { pb }),
      ...(pcf === undefined ? {} : { pcf }),
      ...(ps === undefined ? {} : { ps }),
      ...(price === undefined ? {} : { price }),
      ...(eps === undefined ? {} : { eps }),
      ...(bvps === undefined ? {} : { bvps }),
      ...(fcf === undefined ? {} : { fcf }),
      ...(growthRate === undefined ? {} : { growthRate }),
      ...(sharesOutstanding === undefined ? {} : { sharesOutstanding }),
      ...(peHistory === undefined ? {} : { peHistory }),
      ...(pbHistory === undefined ? {} : { pbHistory }),
      ...(pcfHistory === undefined ? {} : { pcfHistory }),
      ...(psHistory === undefined ? {} : { psHistory }),
    })
  }
  if (action === 'valuation/graham') {
    const eps = optionalNumber(body.eps, 'eps') ?? 0
    const bvps = optionalNumber(body.bvps, 'bvps') ?? 0
    const netCurrentAssets = optionalNumber(body.netCurrentAssets, 'netCurrentAssets')
    const totalLiabilities = optionalNumber(body.totalLiabilities, 'totalLiabilities') ?? 0
    return { grahamNumber: grahamNumber(eps, bvps), ncav: netCurrentAssets === undefined ? null : ncav(netCurrentAssets, totalLiabilities) }
  }
  if (action === 'quality/red-flags') {
    const flags = redFlagInput(body)
    return redFlagCheck(flags)
  }
  if (action === 'quality/moat') {
    return moatScore({
      sources: Array.isArray(body.sources) ? body.sources.map(text) : [],
      roe: optionalNumbers(body.roe, 'roe') ?? [],
      grossMargin: optionalNumbers(body.grossMargin, 'grossMargin') ?? [],
      ...(body.durationYears === undefined ? {} : { durationYears: optionalNumber(body.durationYears, 'durationYears') ?? 0 }),
    })
  }
  if (action === 'signal/fuse') {
    const dimensions = body.dimensions && typeof body.dimensions === 'object' && !Array.isArray(body.dimensions) ? body.dimensions as Record<string, DimensionInput> : {}
    return fuseDimensions(dimensions)
  }
  // —— 选股策略、资讯信号与市场测算（借鉴 stock-selecter / topnews / market-research / tianji）——
  if (action === 'screen/stock') return { signals: screenStock(snapshotOf(body)) }
  if (action === 'screen/list') {
    const list = Array.isArray(body.stocks) ? body.stocks.map(item => snapshotOf(record(item))) : []
    const mode = body.mode === 'and' || body.mode === 'or' ? body.mode : 'score'
    return { rows: screenStocks(list, mode) }
  }
  if (action === 'news/score') {
    const title = text(body.title)
    const content = text(body.content)
    const score = scoreSentiment(title, content)
    return {
      score,
      label: sentimentLabel(score),
      importance: rateImportance({ title, content, level: text(body.level), readingCount: num(body.readingCount) }),
      sectors: sectorsOf(`${title} ${content}`),
    }
  }
  if (action === 'market/sizing') {
    const tam = optionalNumber(body.tam, 'tam')
    const samShare = optionalNumber(body.samShare, 'samShare')
    const somShare = optionalNumber(body.somShare, 'somShare')
    const customers = optionalNumber(body.customers, 'customers')
    const annualSpend = optionalNumber(body.annualSpend, 'annualSpend')
    const penetration = optionalNumber(body.penetration, 'penetration')
    return marketSizing({
      ...(tam === undefined ? {} : { tam }),
      ...(samShare === undefined ? {} : { samShare }),
      ...(somShare === undefined ? {} : { somShare }),
      ...(customers === undefined ? {} : { customers }),
      ...(annualSpend === undefined ? {} : { annualSpend }),
      ...(penetration === undefined ? {} : { penetration }),
      evidence: Array.isArray(body.evidence) ? body.evidence.map(text).filter((level): level is EvidenceLevel => /^[ABCD]$/.test(level)) : [],
    })
  }
  if (action === 'commerce/compare') {
    const offers: OfferInput[] = Array.isArray(body.offers)
      ? body.offers.map((item) => {
        const row = record(item)
        return {
          platform: text(row.platform),
          title: text(row.title),
          price: num(row.price),
          shipping: num(row.shipping),
          tax: num(row.tax),
          otherCost: num(row.otherCost),
          shopRating: num(row.shopRating),
          positiveRate: num(row.positiveRate),
          reviewCount: num(row.reviewCount),
          shopType: row.shopType === 'official' || row.shopType === 'brand' ? row.shopType : 'normal',
          deliveryScore: num(row.deliveryScore),
          afterSaleScore: num(row.afterSaleScore),
          serviceScore: num(row.serviceScore),
        }
      })
      : []
    return compareOffers(offers)
  }
  if (action === 'commerce/price-trend') return priceTrend(nums(body.prices))
  if (action === 'catalyst/map') {
    const evidence = Array.isArray(body.evidence)
      ? body.evidence.map((item) => {
        const row = record(item)
        return { source: text(row.source), summary: text(row.summary) }
      })
      : []
    return mapCatalyst({
      text: text(body.text),
      ...(body.kind === undefined ? {} : { kind: text(body.kind) as EventKind }),
      evidence,
    })
  }
  if (action === 'business/queries') {
    const raw = text(body.type) || 'basic'
    // 只接受模板里真正存在的 key：`key in 对象` 对 toString/constructor 也成立，会取到原型上的值再崩。
    if (raw !== 'all' && !Object.hasOwn(BUSINESS_QUERY_TYPES, raw)) {
      throw new RangeError(`未知的商业查询类型：${raw}（可选 basic/shareholder/risk/finance/news/contact/all）`)
    }
    return { queries: businessQueries(text(body.name), raw as BusinessQueryType | 'all') }
  }
  if (action === 'stock/trade-rules') {
    const code = text(body.code)
    const name = text(body.name)
    const rule = priceLimitOf(code, name)
    const previousClose = num(body.previousClose)
    return {
      rule,
      limits: previousClose > 0 ? limitPrices(previousClose, code, name) : null,
    }
  }
  if (action === 'risk-contributions') {
    return { contributions: riskContributions(nums(body.weights), matrix(body.covariances)) }
  }
  if (action === 'concentration') {
    const weights = nums(body.weights)
    const topN = num(body.topN) || 5
    return {
      math: concentration(weights),
      indices: concentrationIndices(weights, { topN }),
      bootstrap: bootstrapConcentration(weights, num(body.samples) || 500, num(body.seed) || 42),
    }
  }
  if (action === 'import-preview') {
    const kind = importKind(body.kind)
    const columns = Array.isArray(body.columns) ? body.columns.map(text) : []
    const rows = records(body.rows)
    const mapping = records(body.mapping).length ? body.mapping as Record<string, string> : ruleMapping(kind, columns)
    return normalizeImportRows(kind, columns, rows, mapping)
  }
  // —— 工具二：组合与策略分析（优化器、有效前沿）——
  if (action === 'portfolio/optimize') {
    const bounds = weightBounds(body.bounds)
    return optimizePortfolio({
      weights: nums(body.weights),
      expectedReturns: nums(body.expectedReturns),
      covariances: matrix(body.covariances),
      method: optMethod(body.method),
      ...(bounds === undefined ? {} : { bounds }),
      ...(body.monteCarloSamples === undefined ? {} : { monteCarloSamples: num(body.monteCarloSamples) }),
      ...(body.seed === undefined ? {} : { seed: num(body.seed) }),
    })
  }
  if (action === 'portfolio/frontier') {
    const bounds = weightBounds(body.bounds)
    return { points: frontierPoints(nums(body.expectedReturns), matrix(body.covariances), bounds, num(body.count) || 12) }
  }
  if (action === 'portfolio/rebalance') {
    const targetWeights = nums(body.targetWeights)
    const currentValues = nums(body.currentValues)
    if (!targetWeights.length || targetWeights.length !== currentValues.length) {
      throw new RangeError('目标权重与当前市值数量必须一致且非空')
    }
    const total = num(body.totalValue) > 0 ? num(body.totalValue) : currentValues.reduce((sum, value) => sum + value, 0)
    if (total <= 0) throw new RangeError('组合总市值必须为正')
    const targetSum = targetWeights.reduce((sum, value) => sum + value, 0)
    const rows = targetWeights.map((targetWeight, index) => {
      const currentValue = currentValues[index] ?? 0
      const targetValue = targetWeight * total
      const trade = targetValue - currentValue
      return {
        index,
        targetWeight,
        currentWeight: currentValue / total,
        currentValue,
        targetValue,
        trade,
        side: trade > 1e-9 ? 'buy' : trade < -1e-9 ? 'sell' : 'hold',
      }
    })
    const turnover = rows.reduce((sum, row) => sum + Math.abs(row.trade), 0) / (2 * total)
    return {
      total,
      targetSum,
      targetSumWarning: Math.abs(targetSum - 1) > 1e-6 ? '目标权重之和不为 1，已按给定权重换算市值' : '',
      turnover,
      rows,
    }
  }
  // —— 工具三：信贷组合分析（画像、分层、集中度、迁徙、LGD / ECL）——
  if (action === 'credit/profile') {
    const loans = records(body.loans)
    requireFiniteFields(loans, ['balance', 'dpd', 'originalAmount', 'collateralValue', 'allowance'], 'loans')
    const distributionField = text(body.distributionField) || 'industry'
    return {
      profile: creditProfile(loans as LoanRecord[]),
      dpdBuckets: dpdBuckets(loans as LoanRecord[]),
      stageDistribution: stageDistribution(loans as LoanRecord[]),
      vintage: vintageDistribution(loans as LoanRecord[]),
      industry: exposureDistribution(loans as LoanRecord[], 'industry'),
      region: exposureDistribution(loans as LoanRecord[], 'region'),
      product: exposureDistribution(loans as LoanRecord[], 'product'),
      distribution: exposureDistribution(loans as LoanRecord[], distributionField),
    }
  }
  if (action === 'credit/transition') {
    const previous = records(body.previous)
    const current = records(body.current)
    requireFiniteFields(previous, ['balance', 'dpd'], 'previous')
    requireFiniteFields(current, ['balance', 'dpd'], 'current')
    return { matrix: transitionMatrix(previous as LoanRecord[], current as LoanRecord[]) }
  }
  if (action === 'credit/lgd') return { lgd: expertLgd(num(body.recovery), num(body.ead), num(body.discountRate)) }
  if (action === 'credit/ecl') return { ecl: ecl(num(body.pd), num(body.lgd), num(body.ead)) }
  // —— 工具四：信用建模与结构化融资（评分卡、ABS 瀑布）——
  if (action === 'scorecard/build' || action === 'scorecard/monitor') {
    const samples = records(body.samples) as ScorecardSample[]
    const features: Array<string | ScorecardFeatureSpec> = Array.isArray(body.features)
      ? body.features.filter((feature): feature is string | ScorecardFeatureSpec => typeof feature === 'string' || (!!feature && typeof feature === 'object'))
      : []
    const options = body.options && typeof body.options === 'object' ? body.options as Record<string, never> : {}
    const model = buildScorecard(samples, features, text(body.label), options)
    if (action === 'scorecard/build') return model
    const scored = scoreRecords(samples, model, features)
    const scores = scored.map(row => row.score)
    // 参考分布：给定基准分数时算 PSI；否则用样本前半与后半做稳定性对照。
    const reference = optionalNumbers(body.referenceScores, 'referenceScores') ?? []
    const expected = reference.length ? reference : scores.slice(0, Math.floor(scores.length / 2))
    const actual = reference.length ? scores : scores.slice(Math.floor(scores.length / 2))
    const psi = populationStabilityIndex(expected, actual, num(body.bins) || 10)
    return {
      metrics: model.metrics,
      scale: model.scale,
      coefficients: model.coefficients,
      bins: model.bins,
      psi,
      psiNote: psi === null ? '样本不足，无法计算 PSI' : psi < 0.1 ? '稳定' : psi < 0.25 ? '轻微漂移' : '显著漂移',
      scoreSummary: {
        count: scores.length,
        min: scores.length ? scores.reduce((low, value) => Math.min(low, value), scores[0] ?? 0) : null,
        max: scores.length ? scores.reduce((high, value) => Math.max(high, value), scores[0] ?? 0) : null,
        mean: scores.length ? scores.reduce((sum, value) => sum + value, 0) / scores.length : null,
      },
    }
  }
  if (action === 'abs/waterfall') {
    const rawTranches = records(body.tranches)
    requireFiniteFields(rawTranches, ['balance', 'rate', 'seniority'], 'tranches')
    const tranches = rawTranches.map((item): AbsTrancheInput => {
      return { name: text(item.name), balance: num(item.balance), rate: num(item.rate), seniority: num(item.seniority) }
    })
    const input: AbsWaterfallInput = {
      poolBalance: num(body.poolBalance),
      poolRate: num(body.poolRate),
      periods: Math.max(0, Math.floor(num(body.periods))),
      amortization: body.amortization === 'bullet' ? 'bullet' : 'amortizing',
      defaultRate: num(body.defaultRate),
      prepaymentRate: num(body.prepaymentRate),
      recoveryRate: num(body.recoveryRate),
      tranches,
      ...(body.feePerPeriod === undefined ? {} : { feePerPeriod: num(body.feePerPeriod) }),
      ...(body.ocTrigger === undefined ? {} : { ocTrigger: num(body.ocTrigger) }),
      ...(body.defaultTrigger === undefined ? {} : { defaultTrigger: num(body.defaultTrigger) }),
    }
    return absWaterfall(input)
  }
  // —— 工具五：链上资产（RWA）只读画像 ——
  if (action === 'rwa/profile') {
    return rwaProfile(
      records(body.assets),
      records(body.valuations),
      records(body.quotes),
      records(body.settlements),
      body.asOf === undefined || body.asOf === null || body.asOf === '' ? undefined : text(body.asOf),
    )
  }
  throw new Error('接口不存在')
}
