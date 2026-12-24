/**
 * 多维信号融合（纯函数）：把政策面 / 资金面 / 财经信息 / 论坛信息 / 社会舆情等维度
 * 各自 −100~+100 的评分按权重聚合成综合信号。方法学借鉴 aistockresearcher 的五维聚合，
 * 实现为本仓库自写 TS；维度评分由调用方（我们的采集、P2P 共享层、模型分析）提供。
 */

export type DimensionInput = { score: number; confidence?: number; signals?: string[] }

export const DEFAULT_WEIGHTS: Record<string, number> = {
  policy: 0.1,
  capital: 0.25,
  news: 0.25,
  forum: 0.2,
  sentiment: 0.2,
}

export const DIMENSION_LABELS: Record<string, string> = {
  policy: '政策面',
  capital: '资金面',
  news: '财经信息',
  forum: '论坛信息',
  sentiment: '社会舆情',
}

const clampScore = (value: number): number => Math.max(-100, Math.min(100, Number.isFinite(value) ? value : 0))

export function signalOf (score: number): '强烈看多' | '看多' | '中性' | '看空' | '强烈看空' {
  if (score > 60) return '强烈看多'
  if (score > 30) return '看多'
  if (score > -30) return '中性'
  if (score > -60) return '看空'
  return '强烈看空'
}

/**
 * 融合多维评分：只对提供的维度加权（并重新归一），缺维度如实列进 missing，不补造。
 * 置信度 = 方向一致性 × 强度，限制在 0.3~0.95。
 */
export function fuseDimensions (
  dimensions: Record<string, DimensionInput>,
  weights: Record<string, number> = DEFAULT_WEIGHTS,
): {
  dimensions: Record<string, { label: string; score: number; confidence: number; signals: string[] }>
  totalScore: number
  signal: string
  confidence: number
  availableSources: number
  missingSources: string[]
  keySignals: string[]
  riskFlags: string[]
} {
  const merged: Record<string, { label: string; score: number; confidence: number; signals: string[] }> = {}
  const missingSources: string[] = []
  for (const key of Object.keys(weights)) {
    const input = dimensions[key]
    if (!input) {
      missingSources.push(key)
      continue
    }
    merged[key] = {
      label: DIMENSION_LABELS[key] ?? key,
      score: clampScore(input.score),
      confidence: Math.max(0, Math.min(1, input.confidence ?? 0.5)),
      signals: Array.isArray(input.signals) ? input.signals : [],
    }
  }

  let total = 0
  let totalWeight = 0
  for (const [key, dimension] of Object.entries(merged)) {
    const weight = weights[key] ?? 0
    total += dimension.score * weight
    totalWeight += weight
  }
  const totalScore = clampScore(totalWeight > 0 ? total / totalWeight : 0)

  const values = Object.values(merged)
  const absAverage = values.length ? values.reduce((sum, dimension) => sum + Math.abs(dimension.score), 0) / values.length : 0
  const signSum = values.reduce((sum, dimension) => sum + (dimension.score >= 0 ? 1 : -1), 0)
  const consistency = values.length ? Math.abs(signSum) / values.length : 0
  const confidence = Math.round(Math.min(0.95, Math.max(0.3, 0.3 + consistency * 0.4 + (absAverage / 100) * 0.25)) * 100) / 100

  const keySignals = Object.entries(merged).flatMap(([, dimension]) => dimension.signals.slice(0, 2))
  const riskFlags = Object.entries(merged).flatMap(([key, dimension]) =>
    dimension.signals.filter(signal => /风险|⚠️/.test(signal)).map(signal => `${DIMENSION_LABELS[key] ?? key}: ${signal}`))

  return {
    dimensions: merged,
    totalScore: Math.round(totalScore * 10) / 10,
    signal: signalOf(totalScore),
    confidence,
    availableSources: Object.keys(merged).length,
    missingSources,
    keySignals,
    riskFlags,
  }
}
