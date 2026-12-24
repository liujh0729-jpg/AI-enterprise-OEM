import { linearTrend } from './math.ts'

/**
 * 选股策略信号（纯函数）：对单个标的的已提供数据打分并给出命中/未命中，
 * 不是数据抓取器。策略口径借鉴 stock-selecter 技能包（11 种策略），实现为本仓库自写 TS；
 * 数据由调用方从我们的采集、P2P 共享层或导入表格提供，不依赖 tushare 等外部源。
 */

export interface StockSnapshot {
  code?: string
  name?: string
  close: number[]
  volume?: number[]
  high?: number[]
  low?: number[]
  /** 财务指标（可为空）。 */
  roe?: number
  roa?: number
  grossMargin?: number
  netMargin?: number
  debtRatio?: number
  revenueGrowth?: number
  profitGrowth?: number
  pe?: number
  pb?: number
  dividendYield?: number
  dividendYears?: number
  /** 股东集中度（前五大股东持股比例之和）。 */
  topHolderShare?: number
}

export interface StrategySignal {
  strategy: string
  label: string
  passed: boolean
  score: number
  evidence: Record<string, number | string | boolean | null>
}

const percent = (value: number | undefined): number => (Number.isFinite(value) ? (value as number) : Number.NaN)

function closesOf (snapshot: StockSnapshot): number[] {
  return snapshot.close.filter(value => Number.isFinite(value) && value > 0)
}

function rsiOf (close: number[], period = 14): number | null {
  if (close.length <= period) return null
  let gain = 0
  let loss = 0
  for (let index = 1; index <= period; index += 1) {
    const change = (close[index] ?? 0) - (close[index - 1] ?? 0)
    gain += Math.max(change, 0)
    loss += Math.max(-change, 0)
  }
  gain /= period
  loss /= period
  return loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss)
}

function pricePercentile (close: number[]): number | null {
  if (close.length < 20) return null
  const current = close[close.length - 1] ?? 0
  const below = close.filter(value => value <= current).length
  return below / close.length
}

function volumeSurgeOf (volume: number[] | undefined): number | null {
  if (!volume || volume.length < 10) return null
  const recent = volume.slice(-5).reduce((sum, value) => sum + value, 0) / 5
  const baseline = volume.slice(-30, -5)
  const base = baseline.length ? baseline.reduce((sum, value) => sum + value, 0) / baseline.length : 0
  return base > 0 ? recent / base : null
}

/**
 * 逐个策略评估一只股票；每个策略只在自己需要的数据齐全时判定，
 * 缺数据记为未命中并在 evidence 里说明，不补造。
 */
export function screenStock (snapshot: StockSnapshot): StrategySignal[] {
  const close = closesOf(snapshot)
  const last = close[close.length - 1] ?? 0
  const rsi = rsiOf(close)
  const percentile = pricePercentile(close)
  const surge = volumeSurgeOf(snapshot.volume)
  const trend = linearTrend(close.slice(-60))
  const signals: StrategySignal[] = []
  const push = (strategy: string, label: string, passed: boolean, score: number, evidence: StrategySignal['evidence']): void => {
    signals.push({ strategy, label, passed, score: Math.round(Math.max(0, Math.min(100, score))), evidence })
  }

  // ROE 盈利：ROE≥15%、ROA≥5%。
  const roe = percent(snapshot.roe)
  const roa = percent(snapshot.roa)
  const roePass = Number.isFinite(roe) && roe >= 15 && (!Number.isFinite(roa) || roa >= 5)
  push('roe', 'ROE 盈利', roePass, (Number.isFinite(roe) ? Math.min(50, roe) : 0) + (Number.isFinite(roa) ? Math.min(30, roa) : 0) + (roePass ? 20 : 0), { roe: roe || null, roa: roa || null })

  // 低估值：PE≤25、PB≤3、ROE≥8%。
  const pe = percent(snapshot.pe)
  const pb = percent(snapshot.pb)
  const valuationPass = Number.isFinite(pe) && pe > 0 && pe <= 25 && (!Number.isFinite(pb) || (pb > 0 && pb <= 3)) && (!Number.isFinite(roe) || roe >= 8)
  push('valuation', '低估值', valuationPass, (Number.isFinite(pe) ? Math.max(0, 30 - pe) : 0) + (Number.isFinite(pb) ? Math.max(0, 20 - pb * 5) : 0) + (valuationPass ? 20 : 0), { pe: pe || null, pb: pb || null })

  // 高股息：股息率≥3%、连续分红≥3 年。
  const dividendYield = percent(snapshot.dividendYield)
  const years = percent(snapshot.dividendYears)
  const dividendPass = Number.isFinite(dividendYield) && dividendYield >= 3 && (!Number.isFinite(years) || years >= 3)
  push('dividend', '高股息', dividendPass, (Number.isFinite(dividendYield) ? Math.min(60, dividendYield * 10) : 0) + (Number.isFinite(years) ? Math.min(30, years * 5) : 0), { dividendYield: dividendYield || null, years: years || null })

  // 费雪成长：营收/净利双增≥20%、毛利≥30%。
  const revenueGrowth = percent(snapshot.revenueGrowth)
  const profitGrowth = percent(snapshot.profitGrowth)
  const grossMargin = percent(snapshot.grossMargin)
  const growthPass = Number.isFinite(revenueGrowth) && revenueGrowth >= 20 && Number.isFinite(profitGrowth) && profitGrowth >= 20 && (!Number.isFinite(grossMargin) || grossMargin >= 30)
  push('growth', '成长股', growthPass, (Number.isFinite(revenueGrowth) ? Math.min(30, revenueGrowth) : 0) + (Number.isFinite(profitGrowth) ? Math.min(30, profitGrowth) : 0) + (Number.isFinite(grossMargin) ? Math.min(20, grossMargin / 2) : 0) + (growthPass ? 20 : 0), { revenueGrowth: revenueGrowth || null, profitGrowth: profitGrowth || null, grossMargin: grossMargin || null })

  // 长期低位：价格分位≤25%、RSI≤40。
  const lowPass = percentile !== null && percentile <= 0.25 && rsi !== null && rsi <= 40
  push('low_position', '长期低位', lowPass, (percentile !== null ? (1 - percentile) * 50 : 0) + (rsi !== null ? Math.max(0, 40 - rsi) : 0) + (lowPass ? 10 : 0), { pricePercentile: percentile, rsi })

  // 近期放量：放量≥2 倍、RSI≤45。
  const volumePass = surge !== null && surge >= 2 && rsi !== null && rsi <= 45
  push('volume_surge', '近期放量', volumePass, (surge !== null ? Math.min(60, surge * 20) : 0) + (rsi !== null && rsi <= 45 ? 20 : 0), { volumeRatio: surge === null ? null : Math.round(surge * 100) / 100, rsi })

  // 趋势：斜率>0、R²≥0.5、均线多头。
  const ma = (period: number): number => {
    const window = close.slice(-period)
    return window.length ? window.reduce((sum, value) => sum + value, 0) / window.length : 0
  }
  const ma20 = ma(20)
  const ma60 = ma(60)
  const bullish = close.length >= 60 && last > ma20 && ma20 > ma60
  const trendPass = trend !== null && trend.slope > 0 && trend.r2 >= 0.5 && bullish
  push('trend', '趋势多头', trendPass, (trend !== null ? trend.r2 * 60 : 0) + (bullish ? 20 : 0) + (trendPass ? 20 : 0), { slope: trend === null ? null : Math.round(trend.slope * 1000) / 1000, r2: trend === null ? null : Math.round(trend.r2 * 100) / 100, maBullish: bullish })

  // 布林带下轨：收盘价低于 20 日均线 − 2σ。
  if (close.length >= 20) {
    const window = close.slice(-20)
    const middle = window.reduce((sum, value) => sum + value, 0) / window.length
    const deviation = Math.sqrt(window.reduce((sum, value) => sum + (value - middle) ** 2, 0) / window.length)
    const lower = middle - 2 * deviation
    const bollPass = last <= lower
    push('bollinger', '布林带下轨', bollPass, bollPass ? 70 : Math.max(0, 70 - ((last - lower) / Math.max(0.01, deviation)) * 20), { band: lower === 0 ? null : Math.round(lower * 100) / 100, close: last })
  } else {
    push('bollinger', '布林带下轨', false, 0, { reason: '数据不足 20 日' })
  }

  // MACD 底背离：价格新低而 MACD 柱不创新低（简化：最近 30 日价格下行、柱值抬升）。
  const macdHist = (() => {
    const ema = (period: number): number[] => {
      const out: number[] = []
      const alpha = 2 / (period + 1)
      close.forEach((value, index) => { out.push(index === 0 ? value : alpha * value + (1 - alpha) * (out[index - 1] ?? value)) })
      return out
    }
    const fast = ema(12)
    const slow = ema(26)
    return close.map((_, index) => (fast[index] ?? 0) - (slow[index] ?? 0))
  })()
  if (close.length >= 35) {
    const priceSlope = linearTrend(close.slice(-30))
    const histSlope = linearTrend(macdHist.slice(-30))
    const divergence = priceSlope !== null && histSlope !== null && priceSlope.slope < 0 && histSlope.slope > 0
    push('macd', 'MACD 底背离', divergence, divergence ? 75 : 0, { priceSlope: priceSlope === null ? null : Math.round(priceSlope.slope * 100) / 100, macdSlope: histSlope === null ? null : Math.round(histSlope.slope * 1000) / 1000 })
  } else {
    push('macd', 'MACD 底背离', false, 0, { reason: '数据不足 35 日' })
  }

  // 筹码集中：前五大股东持股≥50%。
  const concentration = percent(snapshot.topHolderShare)
  const concentrationPass = Number.isFinite(concentration) && concentration >= 50
  push('shareholder', '筹码集中', concentrationPass, Number.isFinite(concentration) ? Math.min(100, concentration) : 0, { topHolderShare: concentration || null })

  // 现金流质量：净利率与负债率（用代理指标，缺数据不判定）。
  const netMargin = percent(snapshot.netMargin)
  const debtRatio = percent(snapshot.debtRatio)
  const cashflowPass = Number.isFinite(netMargin) && netMargin > 0 && (!Number.isFinite(debtRatio) || debtRatio <= 60)
  push('cashflow_quality', '现金流质量', cashflowPass, (Number.isFinite(netMargin) ? Math.min(50, netMargin * 2) : 0) + (Number.isFinite(debtRatio) ? Math.max(0, 50 - debtRatio / 2) : 0), { netMargin: netMargin || null, debtRatio: debtRatio || null })

  return signals
}

/**
 * 多策略组合：mode 为 score 时按总分排序，为 and 时取全部命中，为 or 时取任一命中。
 */
export function screenStocks (snapshots: readonly StockSnapshot[], mode: 'score' | 'and' | 'or' = 'score'): Array<{ code: string; name: string; total: number; passed: number; signals: StrategySignal[] }> {
  return snapshots
    .map((snapshot) => {
      const signals = screenStock(snapshot)
      return {
        code: snapshot.code ?? '',
        name: snapshot.name ?? '',
        total: signals.reduce((sum, signal) => sum + signal.score, 0),
        passed: signals.filter(signal => signal.passed).length,
        signals,
      }
    })
    .filter(row => (mode === 'and' ? row.passed === row.signals.length : mode === 'or' ? row.passed > 0 : true))
    .sort((left, right) => right.total - left.total)
}
