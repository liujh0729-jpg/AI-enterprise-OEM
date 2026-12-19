/**
 * 通用 RANSAC（带自适应迭代上限与确定性伪随机）。
 *
 * 随机源用固定种子的 xorshift32，保证同一输入的单元测试可复现；
 * 迭代上限按内点率的估计动态收敛：N = log(1-p) / log(1 - w^s)。
 */

/** RANSAC 参数。 */
export interface RansacOptions {
  /** 置信度，默认 0.995。 */
  readonly confidence?: number
  /** 最大迭代次数，默认 1000。 */
  readonly maxIterations?: number
  /** 内点阈值（由模型决定量纲），默认 1。 */
  readonly threshold?: number
  /** 随机种子，默认 1。 */
  readonly seed?: number
  /** 最小内点数才接受模型，默认取样本数。 */
  readonly minInliers?: number
}

/** RANSAC 结果。 */
export interface RansacResult<M> {
  readonly model: M | undefined
  readonly inliers: number[]
  readonly iterations: number
}

/** 最小样本数推断用的可复现随机数发生器。 */
function createRandom(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9
  return () => {
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    return state / 0x100000000
  }
}

/**
 * 运行 RANSAC。
 *
 * @param count 数据点数量
 * @param sampleSize 最小样本数
 * @param fit 用样本索引拟合模型；退化时返回 undefined
 * @param score 评价模型，返回内点索引与外点误差（用于择优）
 * @param options 置信度、阈值与种子
 * @returns 最佳模型及其内点
 */
export function ransac<M>(
  count: number,
  sampleSize: number,
  fit: (sample: readonly number[]) => M | undefined,
  score: (model: M) => { inliers: number[]; error: number },
  options: RansacOptions = {},
): RansacResult<M> {
  const confidence = options.confidence ?? 0.995
  const maxIterations = Math.max(1, Math.floor(options.maxIterations ?? 1000))
  const minInliers = Math.max(sampleSize, Math.floor(options.minInliers ?? sampleSize))
  const random = createRandom(options.seed ?? 1)

  let best: M | undefined
  let bestInliers: number[] = []
  let bestError = Number.POSITIVE_INFINITY
  let needed = maxIterations
  let iterations = 0
  while (iterations < Math.min(needed, maxIterations)) {
    iterations += 1
    const sample = drawSample(count, sampleSize, random)
    if (sample.length < sampleSize) break
    const model = fit(sample)
    if (model === undefined) continue
    const result = score(model)
    if (result.inliers.length >= minInliers && (result.inliers.length > bestInliers.length || (result.inliers.length === bestInliers.length && result.error < bestError))) {
      best = model
      bestInliers = result.inliers
      bestError = result.error
      const ratio = result.inliers.length / Math.max(1, count)
      const missProbability = 1 - Math.pow(ratio, sampleSize)
      needed = missProbability <= 0 || missProbability >= 1
        ? maxIterations
        : Math.min(maxIterations, Math.ceil(Math.log(1 - confidence) / Math.log(missProbability)))
    }
  }
  return { model: best, inliers: bestInliers, iterations }
}

/** 无放回抽样。 */
function drawSample(count: number, size: number, random: () => number): number[] {
  const pool = Array.from({ length: count }, (_, i) => i)
  const out: number[] = []
  for (let i = 0; i < size && pool.length > 0; i += 1) {
    const index = Math.floor(random() * pool.length)
    out.push(pool[index] as number)
    pool[index] = pool[pool.length - 1] as number
    pool.pop()
  }
  return out
}
