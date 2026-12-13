/**
 * 智慧分析·资产分析工具的 REST 动作分发（挂在 /api/intelligent-work/asset/* 前缀下，宿主所有者鉴权由主路由负责）。
 * 全部为无状态确定性计算：界面把行情/持仓/台账/样本等数据贴在请求体里，后端调用纯函数算子并原样返回，不落库、不联网。
 * 数值口径与 agent 工具面（src/asset/tools.ts、src/scorecard/tools.ts）同源，重能力另走 Agent 技能包。
 */
import { concentration, correlationMatrix, populationStabilityIndex, priceSeriesMetrics, relativeMetrics, returnsFromPrices, riskContributions, technicalIndicators } from '../asset/math.ts'
import { isAssetImportKind, normalizeImportRows, ruleMapping } from '../asset/import-parser.ts'
import { bootstrapConcentration, concentrationIndices } from '../portfolio/concentration.ts'
import { frontierPoints, optimizePortfolio } from '../portfolio/optimizer.ts'
import type { OptimizationMethod, WeightBounds } from '../portfolio/optimizer.ts'
import { creditProfile, dpdBuckets, ecl, expertLgd, exposureDistribution, stageDistribution, transitionMatrix, vintageDistribution } from '../credit/analytics.ts'
import type { LoanRecord } from '../credit/analytics.ts'
import { rwaProfile } from '../rwa/analytics.ts'
import type { RwaAsset, RwaQuote, RwaSettlement, RwaValuation } from '../rwa/analytics.ts'
import { buildScorecard, scoreRecords } from '../scorecard/engine.ts'
import type { ScorecardFeatureSpec, ScorecardOptions, ScorecardSample } from '../scorecard/engine.ts'
import { absWaterfall } from '../scorecard/abs.ts'
import type { AbsTrancheInput, AbsWaterfallInput } from '../scorecard/abs.ts'

function num (value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : 0
}

function nums (value: unknown): number[] {
  return Array.isArray(value) ? value.map(num) : []
}

function matrix (value: unknown): number[][] {
  if (!Array.isArray(value)) return []
  return value.map((row) => (Array.isArray(row) ? row.map(num) : []))
}

function records (value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row))
    : []
}

function text (value: unknown): string {
  return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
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
export async function assetAction (action: string, body: Record<string, unknown>): Promise<unknown> {
  // —— 工具一：资产研究分析（行情指标、技术指标、相关性、集中度、导入预览）——
  if (action === 'metrics') {
    const prices = nums(body.prices)
    const indicators = technicalIndicators(prices)
    const last = <T, >(series: T[]): T | null => series.length ? series[series.length - 1] ?? null : null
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
    const loans = records(body.loans) as LoanRecord[]
    const distributionField = text(body.distributionField) || 'industry'
    return {
      profile: creditProfile(loans),
      dpdBuckets: dpdBuckets(loans),
      stageDistribution: stageDistribution(loans),
      vintage: vintageDistribution(loans),
      industry: exposureDistribution(loans, 'industry'),
      region: exposureDistribution(loans, 'region'),
      product: exposureDistribution(loans, 'product'),
      distribution: exposureDistribution(loans, distributionField),
    }
  }
  if (action === 'credit/transition') {
    return { matrix: transitionMatrix(records(body.previous) as LoanRecord[], records(body.current) as LoanRecord[]) }
  }
  if (action === 'credit/lgd') return { lgd: expertLgd(num(body.recovery), num(body.ead), num(body.discountRate)) }
  if (action === 'credit/ecl') return { ecl: ecl(num(body.pd), num(body.lgd), num(body.ead)) }
  // —— 工具四：信用建模与结构化融资（评分卡、ABS 瀑布）——
  if (action === 'scorecard/build') {
    const samples = records(body.samples) as ScorecardSample[]
    const features: Array<string | ScorecardFeatureSpec> = Array.isArray(body.features)
      ? body.features.filter((feature): feature is string | ScorecardFeatureSpec => typeof feature === 'string' || (!!feature && typeof feature === 'object'))
      : []
    return buildScorecard(samples, features, text(body.label), (body.options && typeof body.options === 'object' ? body.options : {}) as ScorecardOptions)
  }
  if (action === 'scorecard/monitor') {
    const samples = records(body.samples) as ScorecardSample[]
    const features: Array<string | ScorecardFeatureSpec> = Array.isArray(body.features)
      ? body.features.filter((feature): feature is string | ScorecardFeatureSpec => typeof feature === 'string' || (!!feature && typeof feature === 'object'))
      : []
    const model = buildScorecard(samples, features, text(body.label), (body.options && typeof body.options === 'object' ? body.options : {}) as ScorecardOptions)
    const scored = scoreRecords(samples, model, features)
    const scores = scored.map((row) => row.score)
    // 参考分布：给定基准分数时算 PSI；否则用样本前半与后半做稳定性对照。
    const reference = nums(body.referenceScores)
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
        min: scores.length ? Math.min(...scores) : null,
        max: scores.length ? Math.max(...scores) : null,
        mean: scores.length ? scores.reduce((sum, value) => sum + value, 0) / scores.length : null,
      },
    }
  }
  if (action === 'abs/waterfall') {
    const tranches = (Array.isArray(body.tranches) ? body.tranches : []).map((tranche): AbsTrancheInput => {
      const item = (tranche && typeof tranche === 'object' ? tranche : {}) as Record<string, unknown>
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
      records(body.assets) as RwaAsset[],
      records(body.valuations) as RwaValuation[],
      records(body.quotes) as RwaQuote[],
      records(body.settlements) as RwaSettlement[],
      body.asOf === undefined || body.asOf === null || body.asOf === '' ? undefined : text(body.asOf),
    )
  }
  throw new Error('接口不存在')
}
