import { binaryMetrics, populationStabilityIndex, scoreOf, type BinaryMetrics } from '../asset/public.ts'

/**
 * 可解释的 WOE 评分卡与确定性 IRLS 逻辑回归（与线上 backend/src/insight/scorecard-engine.ts 同源）。
 * 纯函数：不产出任何信贷决策，只产出分箱、系数、指标与逐行分数。
 */

export type ScorecardSample = Record<string, unknown>
export type SplitName = 'train' | 'test' | 'oot'

export type ScorecardFeatureSpec = { name: string; type?: 'numeric' | 'categorical'; bins?: number; categories?: string[] }

export type ScorecardOptions = {
  bins?: number
  binCount?: number
  maxBins?: number
  minBinSamples?: number
  minSamples?: number
  l2?: number
  l2Regularization?: number
  maxIterations?: number
  tolerance?: number
  baseScore?: number
  baseOdds?: number
  pdo?: number
  trainRatio?: number
  testRatio?: number
  ootRatio?: number
  seed?: number
  splitBy?: string
}

export type ScorecardBin = {
  index: number
  kind: 'range' | 'category' | 'missing' | 'other'
  label: string
  lower: number | null
  upper: number | null
  values: string[]
  count: number
  good: number
  bad: number
  badRate: number
  woe: number
  iv: number
}

export type FeatureBins = { feature: string; type: 'numeric' | 'categorical'; bins: ScorecardBin[]; missingBin: ScorecardBin | null; iv: number; warnings: string[] }
export type ScorecardCoefficient = { feature: string; coefficient: number; standardizedCoefficient: number; mean: number; scale: number }
export type ScorecardMetrics = { train: BinaryMetrics; test: BinaryMetrics | null; oot: BinaryMetrics | null }
export type ScorecardScale = { baseScore: number; baseOdds: number; pdo: number; factor: number; offset: number; method: 'logit' }
export type ScorecardRow = {
  index: number
  id: string | null
  split: SplitName
  label: number
  probability: number
  score: number
  linearPredictor: number
  features: Record<string, number>
}
export type ScorecardModel = {
  bins: FeatureBins[]
  coefficients: ScorecardCoefficient[]
  intercept: number
  scale: ScorecardScale
  metrics: ScorecardMetrics
  rows: ScorecardRow[]
  warnings: string[]
}

type NumericPoint = { index: number; value: number }
type RawBin = { kind: ScorecardBin['kind']; label: string; lower: number | null; upper: number | null; values: string[]; indices: number[] }
type WorkingRow = { sample: ScorecardSample; label: number; sourceIndex: number; split: SplitName; woe: number[] }

function numericValue(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function labelValue(value: unknown): number | undefined {
  if (value === true || value === 1 || value === '1') return 1
  if (value === false || value === 0 || value === '0') return 0
  const parsed = numericValue(value)
  return parsed === 0 || parsed === 1 ? parsed : undefined
}

function textValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
  return undefined
}

function normalizeFeatures(features: readonly (string | ScorecardFeatureSpec)[]): ScorecardFeatureSpec[] {
  return features.map(feature => (typeof feature === 'string' ? { name: feature } : { ...feature }))
}

function quantile(sorted: readonly number[], probability: number): number {
  if (sorted.length === 0) return 0
  const position = (sorted.length - 1) * probability
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  const low = sorted[lower] ?? 0
  const high = sorted[upper] ?? low
  return low + (high - low) * (position - lower)
}

function makeNumericBins(points: NumericPoint[], maxBins: number): RawBin[] {
  const sorted = points.map(point => point.value).sort((a, b) => a - b)
  const unique = [...new Set(sorted)]
  const first = unique[0] ?? 0
  const last = unique[unique.length - 1] ?? 0
  const upperBounds: Array<number | null> = []
  if (unique.length <= maxBins) {
    upperBounds.push(...unique)
  } else {
    for (let index = 1; index < maxBins; index += 1) {
      const edge = quantile(sorted, index / maxBins)
      if (edge > first && edge < last && !upperBounds.includes(edge)) upperBounds.push(edge)
    }
    upperBounds.push(null)
  }
  upperBounds.sort((a, b) => {
    if (a === null) return 1
    if (b === null) return -1
    return a - b
  })

  let previous: number | null = null
  return upperBounds.map((upper) => {
    const lower = previous
    const indices = points
      .filter(point => (lower === null || point.value > lower) && (upper === null || point.value <= upper))
      .map(point => point.index)
    const label =
      lower === null && upper !== null
        ? `<= ${upper}`
        : lower !== null && upper !== null
          ? `(${lower}, ${upper}]`
          : lower !== null
            ? `> ${lower}`
            : 'all'
    previous = upper
    return { kind: 'range', label, lower, upper, values: [], indices }
  })
}

function makeCategoricalBins(points: Array<{ index: number; value: string }>, categories?: string[]): RawBin[] {
  const values = categories ?? [...new Set(points.map(point => point.value))]
  return values.map(value => ({
    kind: 'category',
    label: value,
    lower: null,
    upper: null,
    values: [value],
    indices: points.filter(point => point.value === value).map(point => point.index),
  }))
}

/** 分箱使用的平滑 WOE。 */
export function calculateWoe(good: number, bad: number, goodTotal: number, badTotal: number): number {
  if (goodTotal <= 0 || badTotal <= 0) return 0
  const goodDistribution = (good + 0.5) / (goodTotal + 0.5)
  const badDistribution = (bad + 0.5) / (badTotal + 0.5)
  return Math.log(goodDistribution / badDistribution)
}

export function informationValue(bins: readonly ScorecardBin[]): number {
  const goodSum = Math.max(1, bins.reduce((total, item) => total + item.good, 0))
  const badSum = Math.max(1, bins.reduce((total, item) => total + item.bad, 0))
  return Math.max(0, bins.reduce((sum, bin) => sum + (bin.good / goodSum - bin.bad / badSum) * bin.woe, 0))
}

function buildFeatureBins(
  samples: readonly ScorecardSample[],
  labels: readonly number[],
  spec: ScorecardFeatureSpec,
  options: ScorecardOptions,
): FeatureBins {
  const warnings: string[] = []
  const values = samples.map(sample => sample[spec.name])
  const numericPoints = values
    .map((value, index) => ({ value: numericValue(value), index }))
    .filter((point): point is NumericPoint => point.value !== undefined)
  const nonMissing = values.filter(value => value !== undefined && value !== null && value !== '').length
  const inferredNumeric = nonMissing > 0 && numericPoints.length / nonMissing >= 0.8
  const type = spec.type ?? (inferredNumeric ? 'numeric' : 'categorical')
  const maxBins = Math.max(2, Math.floor(spec.bins ?? options.maxBins ?? options.bins ?? options.binCount ?? 5))
  const minBinSamples = Math.max(1, Math.floor(options.minBinSamples ?? 5))
  const missingIndices = values
    .map((value, index) => ({ value, index }))
    .filter(point => point.value === undefined || point.value === null || point.value === '')
    .map(point => point.index)

  let rawBins: RawBin[]
  if (type === 'numeric') {
    rawBins = makeNumericBins(numericPoints, maxBins)
  } else {
    const categoricalPoints = values
      .map((value, index) => ({ value: textValue(value), index }))
      .filter((point): point is { index: number; value: string } => point.value !== undefined)
    rawBins = makeCategoricalBins(categoricalPoints, spec.categories)
  }

  const allRawBins: RawBin[] = [...rawBins]
  if (missingIndices.length > 0) {
    allRawBins.push({ kind: 'missing', label: 'Missing', lower: null, upper: null, values: [], indices: missingIndices })
  }
  const goodTotal = labels.reduce((sum, label) => sum + (label === 0 ? 1 : 0), 0)
  const badTotal = labels.length - goodTotal
  const bins: ScorecardBin[] = allRawBins.map((bin, index) => {
    const bad = bin.indices.reduce((sum, sampleIndex) => sum + (labels[sampleIndex] ?? 0), 0)
    const good = bin.indices.length - bad
    const woe = calculateWoe(good, bad, goodTotal, badTotal)
    const goodDistribution = goodTotal > 0 ? (good + 0.5) / (goodTotal + 0.5 * allRawBins.length) : 0
    const badDistribution = badTotal > 0 ? (bad + 0.5) / (badTotal + 0.5 * allRawBins.length) : 0
    return {
      index,
      kind: bin.kind,
      label: bin.label,
      lower: bin.lower,
      upper: bin.upper,
      values: bin.values,
      count: bin.indices.length,
      good,
      bad,
      badRate: bin.indices.length > 0 ? bad / bin.indices.length : 0,
      woe,
      iv: (goodDistribution - badDistribution) * woe,
    }
  })
  const missingBin = bins.find(bin => bin.kind === 'missing') ?? null
  const regularBins = bins.filter(bin => bin.kind !== 'missing')
  if (regularBins.some(bin => bin.count < minBinSamples)) warnings.push(`${spec.name} 存在小于 ${minBinSamples} 条样本的分箱，WOE 已做平滑`)
  if (type === 'categorical' && regularBins.length > 50) warnings.push(`${spec.name} 类别过多，建议合并低频类别`)
  if (missingBin) warnings.push(`${spec.name} 含缺失值，已单列 Missing 分箱`)
  if (goodTotal === 0 || badTotal === 0) warnings.push(`${spec.name} 的标签单一，WOE/IV 不具区分度`)

  return {
    feature: spec.name,
    type,
    bins: regularBins,
    missingBin,
    iv: Math.max(0, bins.reduce((sum, bin) => sum + bin.iv, 0)),
    warnings,
  }
}

function binForValue(feature: FeatureBins, value: unknown): ScorecardBin | undefined {
  if (value === undefined || value === null || value === '') return feature.missingBin ?? undefined
  if (feature.type === 'numeric') {
    const numeric = numericValue(value)
    if (numeric === undefined) return feature.missingBin ?? feature.bins[feature.bins.length - 1]
    return feature.bins.find(bin => bin.upper === null || numeric <= bin.upper) ?? feature.bins[feature.bins.length - 1]
  }
  const text = textValue(value)
  return feature.bins.find(bin => bin.values.includes(text ?? ''))
}

function woeForValue(feature: FeatureBins, value: unknown): number {
  return binForValue(feature, value)?.woe ?? 0
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const result = [...items]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1))
    const a = result[index]
    const b = result[target]
    if (a !== undefined && b !== undefined) {
      result[index] = b
      result[target] = a
    }
  }
  return result
}

function splitLabels(labels: readonly number[], options: ScorecardOptions): SplitName[] {
  const trainRatio = Math.max(0, Math.min(1, options.trainRatio ?? 0.6))
  const testRatio = Math.max(0, Math.min(1 - trainRatio, options.testRatio ?? 0.2))
  const random = seededRandom(options.seed ?? 42)
  const splits: SplitName[] = Array.from({ length: labels.length }, () => 'oot')
  for (const label of [0, 1]) {
    const indices = labels
      .map((value, index) => ({ value, index }))
      .filter(item => item.value === label)
      .map(item => item.index)
    const shuffled = shuffle(indices, random)
    const trainCount = Math.min(shuffled.length, Math.max(1, Math.round(shuffled.length * trainRatio)))
    const testCount = Math.min(shuffled.length - trainCount, Math.round(shuffled.length * testRatio))
    shuffled.slice(0, trainCount).forEach(index => (splits[index] = 'train'))
    shuffled.slice(trainCount, trainCount + testCount).forEach(index => (splits[index] = 'test'))
  }
  return splits
}

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value))
  const exponential = Math.exp(value)
  return exponential / (1 + exponential)
}

function solveLinearSystem(matrix: number[][], vector: number[]): number[] | null {
  const size = vector.length
  const augmented = matrix.map((row, index) => [...row, vector[index] ?? 0])
  for (let column = 0; column < size; column += 1) {
    let pivot = column
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(augmented[row]?.[column] ?? 0) > Math.abs(augmented[pivot]?.[column] ?? 0)) pivot = row
    }
    if (Math.abs(augmented[pivot]?.[column] ?? 0) < 1e-12) return null
    const current = augmented[column]
    const swap = augmented[pivot]
    if (current && swap) {
      augmented[column] = swap
      augmented[pivot] = current
    }
    const pivotRow = augmented[column]
    if (!pivotRow) return null
    const divisor = pivotRow[column] ?? 1
    for (let entry = column; entry <= size; entry += 1) pivotRow[entry] = (pivotRow[entry] ?? 0) / divisor
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue
      const target = augmented[row]
      const factor = target?.[column] ?? 0
      if (!target) continue
      for (let entry = column; entry <= size; entry += 1) {
        target[entry] = (target[entry] ?? 0) - factor * (pivotRow[entry] ?? 0)
      }
    }
  }
  return augmented.map(row => row[size] ?? 0)
}

function fitLogistic(
  rows: readonly WorkingRow[],
  l2: number,
  maxIterations: number,
  tolerance: number,
): { standardized: number[]; converged: boolean } {
  const width = rows[0]?.woe.length ?? 0
  if (rows.length === 0) return { standardized: Array.from({ length: width + 1 }, () => 0), converged: false }
  const means = Array.from({ length: width }, () => 0)
  const scales = Array.from({ length: width }, () => 0)
  for (const row of rows) {
    row.woe.forEach((value, index) => (means[index] = (means[index] ?? 0) + value / rows.length))
  }
  for (const row of rows) {
    row.woe.forEach((value, index) => {
      scales[index] = (scales[index] ?? 0) + (value - (means[index] ?? 0)) ** 2 / rows.length
    })
  }
  const standardDeviations = scales.map(value => (value > 1e-12 ? Math.sqrt(value) : 1))
  const design = rows.map(row => [1, ...row.woe.map((value, index) => (value - (means[index] ?? 0)) / (standardDeviations[index] ?? 1))])
  let beta = Array.from({ length: width + 1 }, () => 0)
  let converged = false
  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    const hessian = Array.from({ length: width + 1 }, () => Array.from({ length: width + 1 }, () => 0))
    const gradient = Array.from({ length: width + 1 }, () => 0)
    design.forEach((values, rowIndex) => {
      const probability = sigmoid(values.reduce((sum, value, index) => sum + value * (beta[index] ?? 0), 0))
      const weight = Math.max(1e-8, probability * (1 - probability))
      const residual = (rows[rowIndex]?.label ?? 0) - probability
      for (let left = 0; left <= width; left += 1) {
        gradient[left] = (gradient[left] ?? 0) + (values[left] ?? 0) * residual
        for (let right = 0; right <= width; right += 1) {
          const target = hessian[left]
          if (target) target[right] = (target[right] ?? 0) + (values[left] ?? 0) * (values[right] ?? 0) * weight
        }
      }
    })
    for (let index = 1; index <= width; index += 1) {
      const target = hessian[index]
      if (target) target[index] = (target[index] ?? 0) + l2
    }
    const delta = solveLinearSystem(hessian, gradient)
    if (!delta) break
    beta = beta.map((value, index) => Math.max(-30, Math.min(30, value + (delta[index] ?? 0))))
    if (delta.every(value => Math.abs(value) < tolerance)) {
      converged = true
      break
    }
  }
  return { standardized: beta, converged }
}

function metricForSplit(
  rows: readonly WorkingRow[],
  probabilities: readonly number[],
  split: SplitName,
  baseline?: readonly number[],
): BinaryMetrics | null {
  const indices = rows.map((row, index) => ({ row, index })).filter(item => item.row.split === split)
  if (indices.length === 0) return null
  return binaryMetrics(
    indices.map(item => item.row.label),
    indices.map(item => probabilities[item.index] ?? Number.NaN),
    baseline,
  )
}

/** 建可解释的 WOE 评分卡与确定性 IRLS 逻辑回归。 */
export function scorecardTransform(
  samples: readonly ScorecardSample[],
  featureNames: readonly (string | ScorecardFeatureSpec)[],
  labelName: string,
  config: ScorecardOptions = {},
): ScorecardModel {
  const specs = normalizeFeatures(featureNames)
  const options: ScorecardOptions = { ...config }
  const warnings: string[] = []
  const valid = samples
    .map((sample, index) => ({ sample, index, label: labelValue(sample[labelName]) }))
    .filter((item): item is { sample: ScorecardSample; index: number; label: number } => item.label !== undefined)
  if (valid.length !== samples.length) warnings.push('部分样本标签不是 0/1，已剔除')
  if (valid.length < (options.minSamples ?? 20)) warnings.push('有效样本不足 20 条，模型指标仅供方法验证')
  if (new Set(valid.map(item => item.label)).size < 2) warnings.push('标签只有一类，逻辑回归不具区分度')

  const labels = valid.map(item => item.label)
  const featureBins = specs.map(spec => buildFeatureBins(valid.map(item => item.sample), labels, spec, options))
  featureBins.forEach(feature => warnings.push(...feature.warnings))
  const splits = splitLabels(labels, options)
  const rows: WorkingRow[] = valid.map((item, index) => ({
    sample: item.sample,
    label: item.label,
    sourceIndex: item.index,
    split: splits[index] ?? 'oot',
    woe: featureBins.map(feature => woeForValue(feature, item.sample[feature.feature])),
  }))
  const first = rows[0]
  if (rows.filter(row => row.split === 'train').length === 0 && first) {
    first.split = 'train'
    warnings.push('训练集为空，已将首条样本纳入训练')
  }
  const activeTrainRows = rows.filter(row => row.split === 'train')
  const l2 = Math.max(0, options.l2 ?? options.l2Regularization ?? 0.1)
  const fitted = fitLogistic(
    activeTrainRows,
    l2,
    Math.max(1, Math.floor(options.maxIterations ?? 100)),
    Math.max(1e-12, options.tolerance ?? 1e-8),
  )
  if (!fitted.converged) warnings.push('IRLS 未在设定迭代内收敛，请调整 L2 或迭代上限')
  const standardized = fitted.standardized
  const width = featureBins.length
  const means = Array.from({ length: width }, () => 0)
  const squares = Array.from({ length: width }, () => 0)
  for (const row of activeTrainRows) {
    row.woe.forEach((value, index) => {
      means[index] = (means[index] ?? 0) + value / Math.max(1, activeTrainRows.length)
      squares[index] = (squares[index] ?? 0) + (value * value) / Math.max(1, activeTrainRows.length)
    })
  }
  const scales = squares.map((value, index) => {
    const variance = Math.max(0, value - (means[index] ?? 0) ** 2)
    return variance > 1e-12 ? Math.sqrt(variance) : 1
  })
  const coefficients: ScorecardCoefficient[] = featureBins.map((feature, index) => ({
    feature: feature.feature,
    coefficient: (standardized[index + 1] ?? 0) / (scales[index] ?? 1),
    standardizedCoefficient: standardized[index + 1] ?? 0,
    mean: means[index] ?? 0,
    scale: scales[index] ?? 1,
  }))
  const intercept = (standardized[0] ?? 0) - coefficients.reduce((sum, item) => sum + item.coefficient * item.mean, 0)
  const baseScore = options.baseScore ?? 600
  const baseOdds = options.baseOdds ?? 50
  const pdo = options.pdo ?? 20
  if (baseOdds <= 0 || pdo <= 0) throw new RangeError('baseOdds and pdo must be positive')
  const factor = pdo / Math.LN2
  const scale: ScorecardScale = { baseScore, baseOdds, pdo, factor, offset: -factor * Math.log(baseOdds), method: 'logit' }
  const linearPredictors = rows.map(
    row => intercept + row.woe.reduce((sum, value, index) => sum + value * (coefficients[index]?.coefficient ?? 0), 0),
  )
  const probabilities = linearPredictors.map(sigmoid)
  const trainProbabilities = rows
    .map((row, index) => ({ row, probability: probabilities[index] ?? Number.NaN }))
    .filter(item => item.row.split === 'train')
    .map(item => item.probability)
  const trainMetric = metricForSplit(rows, probabilities, 'train')
  const metrics: ScorecardMetrics = {
    train: trainMetric ?? { count: 0, positives: 0, auc: null, ks: null, gini: null, psi: null },
    test: metricForSplit(rows, probabilities, 'test', trainProbabilities),
    oot: metricForSplit(rows, probabilities, 'oot', trainProbabilities),
  }
  if (!metrics.test) warnings.push('测试集为空，无法计算测试指标')
  if (!metrics.oot) warnings.push('OOT 集为空，无法计算跨期指标')
  if (featureBins.some(feature => feature.iv < 0.02)) warnings.push('部分特征 IV 低于 0.02，建议复核区分度')

  const outputRows: ScorecardRow[] = rows.map((row, index) => ({
    index: row.sourceIndex,
    id: textValue(row.sample.id ?? row.sample.loanId ?? row.sample.sampleId) ?? null,
    split: row.split,
    label: row.label,
    probability: probabilities[index] ?? Number.NaN,
    score: scale.baseScore + scale.factor * (linearPredictors[index] ?? 0) + scale.offset,
    linearPredictor: linearPredictors[index] ?? Number.NaN,
    features: Object.fromEntries(featureBins.map((feature, featureIndex) => [feature.feature, row.woe[featureIndex] ?? 0])),
  }))
  return { bins: featureBins, coefficients, intercept, scale, metrics, rows: outputRows, warnings }
}

export function buildScorecard(
  samples: readonly ScorecardSample[],
  features: readonly (string | ScorecardFeatureSpec)[],
  label: string,
  options: ScorecardOptions = {},
): ScorecardModel {
  return scorecardTransform(samples, features, label, options)
}

/** 用已有评分卡给新记录打分；不产出任何信贷决策。 */
export function scoreRecords(
  samples: readonly ScorecardSample[],
  model: ScorecardModel,
  features: readonly (string | ScorecardFeatureSpec)[],
) {
  const specs = normalizeFeatures(features)
  return samples.map((sample, index) => {
    const transformed = specs.map((spec) => {
      const feature = model.bins.find(item => item.feature === spec.name)
      return feature ? woeForValue(feature, sample[spec.name]) : 0
    })
    const linearPredictor =
      model.intercept +
      transformed.reduce(
        (sum, value, featureIndex) =>
          sum + value * (model.coefficients.find(coefficient => coefficient.feature === specs[featureIndex]?.name)?.coefficient ?? 0),
        0,
      )
    const probability = sigmoid(linearPredictor)
    return {
      index,
      id: textValue(sample.id ?? sample.loanId ?? sample.sampleId) ?? null,
      probability,
      score: model.scale.baseScore + model.scale.factor * linearPredictor + model.scale.offset,
      features: Object.fromEntries(specs.map((spec, featureIndex) => [spec.name, transformed[featureIndex] ?? 0])),
    }
  })
}

export { populationStabilityIndex, scoreOf }
