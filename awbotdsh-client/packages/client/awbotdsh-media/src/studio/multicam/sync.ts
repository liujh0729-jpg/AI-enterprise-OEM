/**
 * 多机位音频同步（纯函数）。
 *
 * 参考 OpenReel `multicam/audio-sync.ts` 的做法：取每段素材的音量包络，
 * 与主素材做互相关，估计时间偏移；置信度不足时如实返回未对齐，
 * 不悄悄按 0 偏移拼接。
 *
 * 包络由适配器从音频解码得到（例如每 50ms 一帧的 RMS），本模块不读文件。
 */

export interface Envelope {
  /** 每秒样本数（帧率）。 */
  readonly rate: number
  /** 逐样本能量（非负）。 */
  readonly samples: readonly number[]
}

export interface SyncResult {
  readonly aligned: boolean
  /** 该素材相对主素材应偏移秒数（正数表示往后挪）。 */
  readonly offsetSec: number
  /** 归一化互相关峰值 0..1。 */
  readonly confidence: number
}

/** 去均值并归一化，便于互相关比较。 */
function normalize(samples: readonly number[]): Float64Array {
  const mean = samples.reduce((sum, value) => sum + value, 0) / Math.max(1, samples.length)
  const centered = samples.map(value => value - mean)
  const norm = Math.sqrt(centered.reduce((sum, value) => sum + value * value, 0)) || 1
  return Float64Array.from(centered, value => value / norm)
}

/**
 * 用互相关估计 `clip` 相对 `reference` 的偏移。
 *
 * @param reference - 主素材包络。
 * @param clip - 待对齐素材包络（与主素材同 rate）。
 * @param options - `minConfidence` 低于此值视为未对齐（默认 0.5）；`maxShiftSec` 限制搜索范围（默认 30 秒）。
 */
export function estimateOffset(
  reference: Envelope,
  clip: Envelope,
  options: { minConfidence?: number; maxShiftSec?: number } = {},
): SyncResult {
  const rate = reference.rate
  if (rate <= 0 || rate !== clip.rate) return { aligned: false, offsetSec: 0, confidence: 0 }
  const a = normalize(reference.samples)
  const b = normalize(clip.samples)
  const maxLag = Math.min(
    Math.round((options.maxShiftSec ?? 30) * rate),
    a.length - 1,
    b.length - 1,
  )
  let bestLag = 0
  let best = -Infinity
  for (let lag = -maxLag; lag <= maxLag; lag += 1) {
    let sum = 0
    const start = Math.max(0, -lag)
    const end = Math.min(a.length, b.length - lag)
    for (let index = start; index < end; index += 1) {
      sum += (a[index] ?? 0) * (b[index + lag] ?? 0)
    }
    if (sum > best) {
      best = sum
      bestLag = lag
    }
  }
  const confidence = Math.max(0, Math.min(1, best))
  const minConfidence = options.minConfidence ?? 0.5
  // 正 lag 表示 clip 的内容出现在主素材更晚的位置：clip 应前移。
  // 未对齐时偏移无意义，返回 0，避免调用方按低可信值拼接。
  const offsetSec = confidence >= minConfidence ? -bestLag / rate : 0
  return { aligned: confidence >= minConfidence, offsetSec, confidence: Math.round(confidence * 1000) / 1000 }
}

/**
 * 对齐多条素材：第一条为主，其余按估计偏移。
 * @returns 每条素材的偏移（主素材恒为 0）；对齐失败的条目带 `aligned: false` 由调用方提示。
 */
export function syncAngles(references: readonly Envelope[], options: { minConfidence?: number } = {}): SyncResult[] {
  const [primary, ...rest] = references
  if (!primary) return []
  return [{ aligned: true, offsetSec: 0, confidence: 1 }, ...rest.map(clip => estimateOffset(primary, clip, options))]
}

/** 按偏移把各段起点换算成绝对时间线位置（秒）。 */
export function timelineStarts(offsets: readonly number[]): number[] {
  const min = Math.min(0, ...offsets)
  return offsets.map(offset => Math.round((offset - min) * 1000) / 1000)
}
