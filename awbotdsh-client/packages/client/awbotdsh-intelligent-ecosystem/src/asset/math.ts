/**
 * 资产研究的纯计算（与线上 backend/src/insight/asset-math.ts 同源）：
 * 收益/风险指标、技术指标、相关性、集中度与风险贡献。无 IO、无网络，输入输出都是普通数组。
 */

export interface PerformanceMetrics {
  annualReturn: number | null
  annualVolatility: number | null
  sharpe: number | null
  sortino: number | null
  calmar: number | null
  maxDrawdown: number | null
  var95: number | null
  cvar99: number | null
  downsideDeviation: number | null
  winRate: number | null
  profitFactor: number | null
}

export interface PriceSeriesMetrics extends PerformanceMetrics {
  maxDrawdownStart: number | null
  maxDrawdownEnd: number | null
}

export interface TechnicalIndicators {
  sma20: Array<number | null>
  ema20: Array<number | null>
  bollinger: Array<{ middle: number | null; upper: number | null; lower: number | null }>
  rsi14: Array<number | null>
  macd: Array<{ macd: number | null; signal: number | null; histogram: number | null }>
  momentum20: Array<number | null>
}

export interface ConcentrationMetrics {
  hhi: number | null
  gini: number | null
  theil: number | null
  atkinson: number | null
  shannon: number | null
  effectiveAssets: number | null
  cr1: number | null
  cr5: number | null
}

const finite = (value: number): value is number => Number.isFinite(value)
const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length
const variance = (values: number[], divisor = values.length): number => {
  const center = mean(values)
  return values.reduce((sum, value) => sum + (value - center) ** 2, 0) / divisor
}
const positiveProduct = (returns: number[], periods: number): number | null => {
  if (returns.length === 0 || returns.some(value => value <= -1 || !finite(value))) return null
  const logGrowth = returns.reduce((sum, value) => sum + Math.log1p(value), 0)
  return Math.expm1((logGrowth * periods) / returns.length)
}

export function returnsFromPrices(prices: number[]): number[] {
  const returns: number[] = []
  for (let index = 1; index < prices.length; index += 1) {
    const previous = prices[index - 1]
    const current = prices[index]
    if (previous !== undefined && current !== undefined && finite(previous) && finite(current) && previous > 0 && current > 0) {
      returns.push(current / previous - 1)
    }
  }
  return returns
}

export function weightedQuantile(values: number[], weights: number[], quantile: number): number | null {
  if (
    values.length === 0 ||
    values.length !== weights.length ||
    !finite(quantile) ||
    quantile < 0 ||
    quantile > 1 ||
    values.some(value => !finite(value)) ||
    weights.some(weight => !finite(weight) || weight < 0)
  ) {
    return null
  }
  const observations = values
    .map((value, index) => ({ value, weight: weights[index] ?? 0 }))
    .filter(item => item.weight > 0)
    .sort((left, right) => left.value - right.value)
  const total = observations.reduce((sum, item) => sum + item.weight, 0)
  if (total <= 0) return null
  const first = observations[0]
  if (observations.length === 1) return first ? first.value : null
  const threshold = quantile * total
  let cumulative = 0
  for (const item of observations) {
    cumulative += item.weight
    if (cumulative >= threshold) return item.value
  }
  const last = observations[observations.length - 1]
  return last ? last.value : null
}

function tailAverage(sorted: number[], tailFraction: number): number | null {
  const count = Math.max(1, Math.ceil(sorted.length * tailFraction))
  const tail = sorted.slice(0, count)
  const average = mean(tail)
  if (!finite(average)) return null
  if (sorted.length * tailFraction < 1) {
    const fraction = sorted.length * tailFraction
    const boundary = sorted[count] ?? average
    return (average * count * fraction + boundary * (1 - fraction)) / count
  }
  return average
}

function drawdownFromReturns(returns: number[]): number | null {
  if (returns.length === 0 || returns.some(value => value <= -1 || !finite(value))) return null
  let equity = 1
  let peak = 1
  let maxDrawdown = 0
  for (const value of returns) {
    equity *= 1 + value
    peak = Math.max(peak, equity)
    maxDrawdown = Math.min(maxDrawdown, equity / peak - 1)
  }
  return maxDrawdown
}

export function performanceMetrics(returns: number[], annualPeriods = 252): PerformanceMetrics {
  const valid = returns.every(finite)
  const enough = valid && Number.isInteger(annualPeriods) && annualPeriods > 0
  const annualReturn = enough && returns.length > 0 ? positiveProduct(returns, annualPeriods) : null
  const annualVolatility = enough && returns.length >= 2 ? Math.sqrt(variance(returns, returns.length - 1) * annualPeriods) : null
  const sharpe = annualVolatility !== null && annualVolatility > 0 ? (mean(returns) * annualPeriods) / annualVolatility : null
  const downsideDeviation =
    enough && returns.length >= 2
      ? Math.sqrt((returns.reduce((sum, value) => sum + Math.min(value, 0) ** 2, 0) / returns.length) * annualPeriods)
      : null
  const sortino = downsideDeviation !== null && downsideDeviation > 0 ? (mean(returns) * annualPeriods) / downsideDeviation : null
  const maxDrawdown = enough && returns.length > 0 ? drawdownFromReturns(returns) : null
  const calmar = annualReturn !== null && maxDrawdown !== null && maxDrawdown < 0 ? annualReturn / Math.abs(maxDrawdown) : null
  const sorted = valid ? [...returns].sort((left, right) => left - right) : []
  const uniform = sorted.map(() => 1 / Math.max(sorted.length, 1))
  const var95 = sorted.length >= 5 ? weightedQuantile(sorted, uniform, 0.05) : null
  const cvar99 = sorted.length >= 100 ? tailAverage(sorted, 0.01) : null
  const gains = valid ? returns.filter(value => value > 0) : []
  const losses = valid ? returns.filter(value => value < 0) : []
  const gainSum = gains.reduce((sum, value) => sum + value, 0)
  const lossSum = Math.abs(losses.reduce((sum, value) => sum + value, 0))
  return {
    annualReturn,
    annualVolatility,
    sharpe,
    sortino,
    calmar,
    maxDrawdown,
    var95,
    cvar99,
    downsideDeviation,
    winRate: enough && returns.length > 0 ? gains.length / returns.length : null,
    profitFactor: enough && returns.length > 0 && lossSum > 0 ? gainSum / lossSum : null,
  }
}

/** 相对基准的绩效：超额收益、跟踪误差、Beta、Alpha（年化）与信息比率；样本不足时各项为 null。 */
export interface RelativeMetrics {
  excessReturn: number | null
  trackingError: number | null
  beta: number | null
  alpha: number | null
  informationRatio: number | null
}

export function relativeMetrics(returns: number[], benchmark: number[], annualPeriods = 252): RelativeMetrics {
  const size = Math.min(returns.length, benchmark.length)
  const empty: RelativeMetrics = { excessReturn: null, trackingError: null, beta: null, alpha: null, informationRatio: null }
  if (size < 2) return empty
  const asset = returns.slice(0, size)
  const bench = benchmark.slice(0, size)
  if (![...asset, ...bench].every(finite)) return empty
  const excess = asset.map((value, index) => value - (bench[index] ?? 0))
  const meanAsset = mean(asset)
  const meanBench = mean(bench)
  const meanExcess = mean(excess)
  const covAssetBench = asset.reduce((sum, value, index) => sum + (value - meanAsset) * ((bench[index] ?? 0) - meanBench), 0) / (size - 1)
  const varBench = bench.reduce((sum, value) => sum + (value - meanBench) ** 2, 0) / (size - 1)
  const trackingError = Math.sqrt(excess.reduce((sum, value) => sum + (value - meanExcess) ** 2, 0) / (size - 1) * annualPeriods)
  const beta = varBench > 0 ? covAssetBench / varBench : null
  const annualExcess = meanExcess * annualPeriods
  return {
    excessReturn: annualExcess,
    trackingError,
    beta,
    alpha: beta === null ? null : (meanAsset - beta * meanBench) * annualPeriods,
    informationRatio: trackingError > 0 ? annualExcess / trackingError : null,
  }
}

export function priceSeriesMetrics(prices: number[]): PriceSeriesMetrics {  const returns = returnsFromPrices(prices)
  const metrics = performanceMetrics(returns)
  let wealth = 1
  let peak = 1
  let peakIndex = 0
  let maxDrawdown = 0
  let start: number | null = null
  let end: number | null = null
  for (let index = 1; index < prices.length; index += 1) {
    const previous = prices[index - 1]
    const current = prices[index]
    if (previous === undefined || current === undefined || !finite(previous) || !finite(current) || previous <= 0 || current <= 0) continue
    wealth *= current / previous
    if (wealth > peak) {
      peak = wealth
      peakIndex = index
    }
    const drawdown = wealth / peak - 1
    if (drawdown < maxDrawdown) {
      maxDrawdown = drawdown
      start = peakIndex
      end = index
    }
  }
  const hasPrices = prices.some(value => finite(value) && value > 0)
  return {
    ...metrics,
    maxDrawdown: hasPrices ? Math.min(metrics.maxDrawdown ?? 0, maxDrawdown) : null,
    maxDrawdownStart: hasPrices && maxDrawdown < 0 ? start : prices.length > 1 ? 0 : null,
    maxDrawdownEnd: hasPrices && maxDrawdown < 0 ? end : prices.length > 1 ? prices.length - 1 : null,
  }
}

function movingAverage(values: number[], period: number): Array<number | null> {
  const output: Array<number | null> = Array.from({ length: values.length }, () => null)
  if (period <= 0) return output
  let sum = 0
  for (let index = 0; index < values.length; index += 1) {
    const current = values[index] ?? 0
    const drop = values[index - period] ?? 0
    sum += finite(current) ? current : 0
    if (index >= period) sum -= finite(drop) ? drop : 0
    if (index >= period - 1) {
      const window = values.slice(index - period + 1, index + 1)
      output[index] = window.every(finite) ? sum / period : null
    }
  }
  return output
}

function exponentialAverage(values: number[], period: number, seedIndex: number): Array<number | null> {
  const output: Array<number | null> = Array.from({ length: values.length }, () => null)
  if (seedIndex >= values.length) return output
  let average = mean(values.slice(0, period))
  const alpha = 2 / (period + 1)
  for (let index = seedIndex; index < values.length; index += 1) {
    const value = values[index] ?? Number.NaN
    if (index > seedIndex) average = alpha * value + (1 - alpha) * average
    if (finite(average)) output[index] = average
  }
  return output
}

function rsi(values: number[], period: number): Array<number | null> {
  const output: Array<number | null> = Array.from({ length: values.length }, () => null)
  if (values.length <= period) return output
  let gain = 0
  let loss = 0
  for (let index = 1; index <= period; index += 1) {
    const change = (values[index] ?? 0) - (values[index - 1] ?? 0)
    gain += Math.max(change, 0)
    loss += Math.max(-change, 0)
  }
  gain /= period
  loss /= period
  output[period] = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss)
  for (let index = period + 1; index < values.length; index += 1) {
    const change = (values[index] ?? 0) - (values[index - 1] ?? 0)
    gain = (gain * (period - 1) + Math.max(change, 0)) / period
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period
    output[index] = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss)
  }
  return output
}

export function technicalIndicators(prices: number[]): TechnicalIndicators {
  if (prices.some(value => !finite(value) || value <= 0)) {
    const empty = Array.from({ length: prices.length }, (): number | null => null)
    return {
      sma20: [...empty],
      ema20: [...empty],
      bollinger: prices.map(() => ({ middle: null, upper: null, lower: null })),
      rsi14: [...empty],
      macd: prices.map(() => ({ macd: null, signal: null, histogram: null })),
      momentum20: [...empty],
    }
  }
  const sma20 = movingAverage(prices, 20)
  const ema20 = exponentialAverage(prices, 20, 19)
  const ema12 = exponentialAverage(prices, 12, 11)
  const ema26 = exponentialAverage(prices, 26, 25)
  const macdValues = prices.map((_, index) => {
    const fast = ema12[index]
    const slow = ema26[index]
    return fast !== null && fast !== undefined && slow !== null && slow !== undefined ? fast - slow : Number.NaN
  })
  const macdSeed = macdValues.findIndex(finite)
  const signal = exponentialAverage(macdSeed >= 0 ? macdValues.slice(macdSeed) : macdValues, 9, macdSeed >= 0 ? 8 : 9)
  const alignedSignal = Array.from({ length: prices.length }, (): number | null => null)
  if (macdSeed >= 0) signal.forEach((value, index) => { alignedSignal[index + macdSeed] = value })
  return {
    sma20,
    ema20,
    bollinger: sma20.map((middle, index) => {
      if (middle === null) return { middle: null, upper: null, lower: null }
      const window = prices.slice(index - 19, index + 1)
      const deviation = Math.sqrt(variance(window, window.length)) * 2
      return { middle, upper: middle + deviation, lower: middle - deviation }
    }),
    rsi14: rsi(prices, 14),
    macd: macdValues.map((value, index) => {
      const signalValue = alignedSignal[index]
      return {
        macd: finite(value) ? value : null,
        signal: signalValue ?? null,
        histogram: finite(value) && signalValue !== null && signalValue !== undefined ? value - signalValue : null,
      }
    }),
    momentum20: prices.map((value, index) => {
      const base = prices[index - 20]
      return index >= 20 && finite(value) && base !== undefined && finite(base) && base > 0 ? value / base - 1 : null
    }),
  }
}

function quantileOf(sorted: readonly number[], probability: number): number {
  if (sorted.length === 0) return 0
  const position = (sorted.length - 1) * probability
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  const low = sorted[lower] ?? 0
  const high = sorted[upper] ?? low
  return low + (high - low) * (position - lower)
}

/** 最小二乘线性趋势：返回斜率与 R²（拟合度），点数不足返回 null。 */
export function linearTrend (values: readonly number[], minPoints = 10): { slope: number; r2: number } | null {
  const points = values.filter(finite)
  if (points.length < minPoints) return null
  const meanX = (points.length - 1) / 2
  const meanY = points.reduce((sum, value) => sum + value, 0) / points.length
  let covariance = 0
  let varianceX = 0
  for (let index = 0; index < points.length; index += 1) {
    covariance += (index - meanX) * ((points[index] ?? 0) - meanY)
    varianceX += (index - meanX) ** 2
  }
  if (varianceX === 0) return null
  const slope = covariance / varianceX
  const intercept = meanY - slope * meanX
  const ssRes = points.reduce((sum, value, index) => sum + (value - (slope * index + intercept)) ** 2, 0)
  const ssTot = points.reduce((sum, value) => sum + (value - meanY) ** 2, 0)
  return { slope, r2: ssTot === 0 ? 0 : 1 - ssRes / ssTot }
}

export interface BinaryMetrics {
  count: number
  positives: number
  auc: number | null
  ks: number | null
  gini: number | null
  psi: number | null
}

/** 带并列秩的 AUC、KS 与 Gini；给了基线分数时另算 PSI。 */
export function binaryMetrics(actual: readonly number[], predicted: readonly number[], baseline?: readonly number[]): BinaryMetrics {
  const pairs = actual
    .map((label, index) => ({ label, score: predicted[index] ?? Number.NaN }))
    .filter(pair => pair.label === 0 || pair.label === 1)
    .filter(pair => Number.isFinite(pair.score))
  const count = pairs.length
  const positives = pairs.filter(pair => pair.label === 1).length
  const negatives = count - positives
  let auc: number | null = null
  let ks: number | null = null
  let gini: number | null = null
  if (positives > 0 && negatives > 0) {
    const sorted = [...pairs].sort((a, b) => a.score - b.score)
    let rankSum = 0
    for (let index = 0; index < sorted.length;) {
      let end = index + 1
      while (end < sorted.length && sorted[end]?.score === sorted[index]?.score) end += 1
      const averageRank = (index + 1 + end) / 2
      for (let cursor = index; cursor < end; cursor += 1) if (sorted[cursor]?.label === 1) rankSum += averageRank
      index = end
    }
    auc = (rankSum - (positives * (positives + 1)) / 2) / (positives * negatives)
    gini = 2 * auc - 1
    let truePositives = 0
    let falsePositives = 0
    let maxDifference = 0
    const descending = [...pairs].sort((a, b) => b.score - a.score)
    for (let index = 0; index < descending.length;) {
      let end = index + 1
      while (end < descending.length && descending[end]?.score === descending[index]?.score) end += 1
      for (let cursor = index; cursor < end; cursor += 1) {
        if (descending[cursor]?.label === 1) truePositives += 1
        else falsePositives += 1
      }
      maxDifference = Math.max(maxDifference, Math.abs(truePositives / positives - falsePositives / negatives))
      index = end
    }
    ks = maxDifference
  }
  const psi = baseline && baseline.length > 1 ? populationStabilityIndex(baseline, predicted) : null
  return { count, positives, auc, ks, gini, psi }
}

/** 分位数分箱的 PSI。 */
export function populationStabilityIndex(expected: readonly number[], actual: readonly number[], bins = 10): number | null {
  if (expected.length === 0 || actual.length === 0) return null
  const sorted = [...expected].sort((a, b) => a - b)
  const edges = Array.from({ length: Math.max(1, bins) }, (_, index) => quantileOf(sorted, (index + 1) / (bins + 1))).filter(
    (edge, index, all) => index === 0 || edge !== all[index - 1],
  )
  const countsFor = (values: readonly number[]): number[] => {
    const counts = Array.from({ length: edges.length + 1 }, () => 0)
    for (const value of values) {
      const index = edges.findIndex(edge => value <= edge)
      counts[index === -1 ? edges.length : index] = (counts[index === -1 ? edges.length : index] ?? 0) + 1
    }
    return counts
  }
  const expectedCounts = countsFor(expected)
  const actualCounts = countsFor(actual)
  const epsilon = 1e-6
  return expectedCounts.reduce((sum, expectedCount, index) => {
    const expectedShare = Math.max(epsilon, expectedCount / expected.length)
    const actualShare = Math.max(epsilon, (actualCounts[index] ?? 0) / actual.length)
    return sum + (actualShare - expectedShare) * Math.log(actualShare / expectedShare)
  }, 0)
}

/** 概率 → 单调分数（基准赔率 + PDO 刻度）。 */
export function scoreOf(probability: number, baseScore = 600, baseOdds = 50, pdo = 20): number {
  if (!Number.isFinite(probability) || !Number.isFinite(baseScore) || !Number.isFinite(baseOdds) || !Number.isFinite(pdo)) {
    throw new RangeError('score inputs must be finite')
  }
  if (baseOdds <= 0 || pdo <= 0) throw new RangeError('baseOdds and pdo must be positive')
  const bounded = Math.max(1e-12, Math.min(1 - 1e-12, probability))
  return baseScore + (pdo / Math.LN2) * (Math.log(bounded / (1 - bounded)) - Math.log(baseOdds))
}

export function correlationMatrix(series: number[][]): number[][] {
  return series.map((left, leftIndex) =>
    series.map((right, rightIndex) => {
      const length = Math.min(left.length, right.length)
      if (length < 2) return Number.NaN
      const pairs: Array<[number, number]> = []
      for (let index = 0; index < length; index += 1) {
        const a = left[index]
        const b = right[index]
        if (a !== undefined && b !== undefined && finite(a) && finite(b)) pairs.push([a, b])
      }
      if (pairs.length < 2) return Number.NaN
      const leftValues = pairs.map(pair => pair[0])
      const rightValues = pairs.map(pair => pair[1])
      const leftVariance = variance(leftValues, pairs.length - 1)
      const rightVariance = variance(rightValues, pairs.length - 1)
      if (leftVariance <= 0 || rightVariance <= 0) return Number.NaN
      const leftMean = mean(leftValues)
      const rightMean = mean(rightValues)
      const covariance = pairs.reduce((sum, pair) => sum + (pair[0] - leftMean) * (pair[1] - rightMean), 0)
      const result = covariance / (pairs.length - 1) / Math.sqrt(leftVariance * rightVariance)
      if (leftIndex === rightIndex) return 1
      return finite(result) ? Math.max(-1, Math.min(1, result)) : Number.NaN
    }),
  )
}

export function concentration(weights: number[]): ConcentrationMetrics {
  const empty: ConcentrationMetrics = {
    hhi: null, gini: null, theil: null, atkinson: null, shannon: null, effectiveAssets: null, cr1: null, cr5: null,
  }
  const invalid = weights.length === 0
    || weights.some(weight => !finite(weight) || weight < 0)
    || weights.reduce((sum, weight) => sum + weight, 0) <= 0
  if (invalid) return empty
  const sorted = [...weights].sort((left, right) => left - right)
  const total = sorted.reduce((sum, weight) => sum + weight, 0)
  const probabilities = sorted.map(weight => weight / total)
  const count = probabilities.length
  const sumSquares = probabilities.reduce((sum, value) => sum + value ** 2, 0)
  const shannon = -probabilities.reduce((sum, value) => sum + (value > 0 ? value * Math.log(value) : 0), 0)
  return {
    hhi: sumSquares,
    gini: (2 * probabilities.reduce((sum, value, index) => sum + value * (index + 1), 0)) / count - (count + 1) / count,
    theil: probabilities.reduce((sum, value) => sum + (value > 0 ? value * Math.log(count * value) : 0), 0),
    atkinson: 1 - probabilities.reduce((sum, value) => sum + Math.sqrt(value), 0) ** 2 / count,
    shannon,
    effectiveAssets: Math.exp(shannon),
    cr1: probabilities[count - 1] ?? null,
    cr5: probabilities.slice(-5).reduce((sum, value) => sum + value, 0),
  }
}

export function riskContributions(weights: number[], covariance: number[][]): number[] {
  const size = weights.length
  const invalid =
    size === 0 ||
    covariance.length !== size ||
    weights.some(weight => !finite(weight) || weight < 0) ||
    covariance.some(row => row.length !== size || row.some(value => !finite(value))) ||
    weights.reduce((sum, weight) => sum + weight, 0) <= 0
  if (invalid) return Array<number>(size).fill(Number.NaN)
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const normalized = weights.map(weight => weight / total)
  const products = covariance.map((row, index) =>
    row.reduce((sum, value, column) => sum + (normalized[index] ?? 0) * value * (normalized[column] ?? 0), 0),
  )
  const portfolioVariance = products.reduce((sum, value) => sum + value, 0)
  if (!finite(portfolioVariance) || portfolioVariance <= 0) return Array<number>(size).fill(Number.NaN)
  // products 已是 w_i·(Σw)_i（欧拉分解的分子），再乘一次权重会把贡献算成 w_i²·(Σw)_i。
  const contributions = products.map(value => value / portfolioVariance)
  const contributionTotal = contributions.reduce((sum, value) => sum + value, 0)
  return contributionTotal > 0 && finite(contributionTotal)
    ? contributions.map(value => value / contributionTotal)
    : Array<number>(size).fill(Number.NaN)
}
