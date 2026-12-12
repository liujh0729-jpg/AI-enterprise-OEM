/** 共享数据层的数据集 key：成员采集后贡献，分析时从共享层同步回本机。 */
export const CORPUS_DATASETS = {
  hotspot: 'insight-content',
  trend: 'insight-product',
} as const

export type CorpusScope = keyof typeof CORPUS_DATASETS

/**
 * 共享策略：
 * - open：公开采集内容，可贡献可同步；
 * - opt-in：需要用户显式开启回流才贡献；
 * - local-only：敏感数据（潜客联系方式、客户资产、信贷台账、企业画像），永不上传共享网络。
 */
export type CorpusSharing = 'open' | 'opt-in' | 'local-only'

export interface CorpusDatasetSpec {
  key: string
  label: string
  scope: CorpusScope
  sharing: CorpusSharing
}

/**
 * 数据集登记表：扩展共享面时在这里加一行，贡献/同步按 sharing 放行。
 * 金融类数据集目前只在本机计算与留存，登记为 local-only 以明确边界。
 */
export const CORPUS_DATASET_SPECS: readonly CorpusDatasetSpec[] = [
  { key: CORPUS_DATASETS.hotspot, label: '热点内容', scope: 'hotspot', sharing: 'open' },
  { key: CORPUS_DATASETS.trend, label: '电商选品观测', scope: 'trend', sharing: 'open' },
  { key: 'insight-intel-content', label: '电商情报内容', scope: 'hotspot', sharing: 'opt-in' },
  { key: 'insight-intel-creator', label: '电商情报达人', scope: 'hotspot', sharing: 'opt-in' },
  { key: 'insight-knowledge-package', label: '行业知识包', scope: 'trend', sharing: 'opt-in' },
  { key: 'insight-prospect', label: '潜客数据', scope: 'hotspot', sharing: 'local-only' },
  { key: 'insight-asset-valuation', label: '资产估值', scope: 'trend', sharing: 'local-only' },
  { key: 'insight-credit-loans', label: '信贷台账', scope: 'trend', sharing: 'local-only' },
  { key: 'insight-fde-profile', label: 'FDE 企业画像', scope: 'hotspot', sharing: 'local-only' },
]

export function corpusDatasetOf(scope: CorpusScope): CorpusDatasetSpec | undefined {
  return CORPUS_DATASET_SPECS.find((item) => item.key === CORPUS_DATASETS[scope])
}

/** 该数据集是否允许上传共享网络（local-only 一律拒绝）。 */
export function corpusCanContribute(key: string): boolean {
  const spec = CORPUS_DATASET_SPECS.find((item) => item.key === key)
  return spec !== undefined && spec.sharing !== 'local-only'
}

/** 该数据集是否允许从共享层同步（local-only 一律拒绝）。 */
export function corpusCanSync(key: string): boolean {
  return corpusCanContribute(key)
}

/** 共享同步导入时使用的数据源名；与用户自建源头区分。 */
export const CORPUS_SOURCE_NAME = '共享数据（P2P）'

/** 单次贡献/同步的条数上限，避免一次操作过长。 */
export const CORPUS_BATCH_LIMIT = 500

/** 单次同步最多导入的共享行数。 */
export const CORPUS_SYNC_LIMIT = 2000
