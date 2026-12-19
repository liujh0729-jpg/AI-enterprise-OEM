/**
 * 节拍网格：从拍点序列拟合等距网格（BPM、相位、残差），并把时间换成拍号/帧号。
 *
 * 方法移植自 video-shotcraft（Apache-2.0）references/music-beat-sync.md：
 * beat 检测给出的 tempo 标量可能偏 2% 以上，但它输出的拍点序列本身是好的，
 * 因此对 t_i = t0 + i·T 做最小二乘拟合求真实 BPM 与相位。
 */

/** 拟合出的节拍网格。 */
export interface BeatGrid {
  /** 每拍时长（秒）。 */
  readonly periodSec: number
  /** 第一拍时刻（秒）。 */
  readonly phaseSec: number
  /** 每分钟拍数。 */
  readonly bpm: number
  /** 拍点相对网格的最大偏差（毫秒）。 */
  readonly maxResidualMs: number
  /** 非整数拍的点数：拍点里可能有漏检或多余，占比高时网格不可信。 */
  readonly outlierCount: number
}

/**
 * 对拍点时刻做等距网格最小二乘拟合。
 * @param beats - 拍点时刻（秒），需按升序且至少两个。
 * @param outlierToleranceSec - 残差超过该值的拍点算异常点，默认 0.03 秒。
 * @returns 网格；拍点不足时返回 null。
 */
export function fitBeatGrid(beats: readonly number[], outlierToleranceSec = 0.03): BeatGrid | null {
  const sorted = beats.filter(value => Number.isFinite(value)).sort((a, b) => a - b)
  if (sorted.length < 2) return null
  const n = sorted.length
  const meanIndex = (n - 1) / 2
  const meanTime = sorted.reduce((sum, value) => sum + value, 0) / n
  let num = 0
  let den = 0
  sorted.forEach((time, index) => {
    num += (index - meanIndex) * (time - meanTime)
    den += (index - meanIndex) ** 2
  })
  const periodSec = den === 0 ? 0 : num / den
  if (!(periodSec > 0)) return null
  const phaseSec = meanTime - periodSec * meanIndex
  let maxResidualMs = 0
  let outlierCount = 0
  sorted.forEach((time, index) => {
    const residual = Math.abs(time - (phaseSec + index * periodSec))
    maxResidualMs = Math.max(maxResidualMs, residual * 1000)
    if (residual > outlierToleranceSec) outlierCount += 1
  })
  return { periodSec, phaseSec, bpm: 60 / periodSec, maxResidualMs, outlierCount }
}

/**
 * 半倍/双倍歧义检查：拍点在 2x 或 0.5x 网格上同样吻合时，返回歧义说明。
 * @param grid - 已拟合的网格。
 * @param beats - 原始拍点。
 * @returns 存在歧义时的说明文字，否则 null。
 */
export function tempoAmbiguity(grid: BeatGrid, beats: readonly number[]): string | null {
  const half = fitBeatGrid(beats.filter((_, index) => index % 2 === 0))
  if (half !== null && half.outlierCount === 0 && grid.outlierCount === 0) {
    return `检测到的拍点也可解释为 ${half.bpm.toFixed(1)} BPM（半速）：请听一遍确认，必要时把网格周期翻倍`
  }
  return null
}

/**
 * 时间（秒）→ 拍号（可为小数）。
 * @param grid - 节拍网格。
 * @param seconds - 绝对时间。
 */
export function beatAt(grid: BeatGrid, seconds: number): number {
  return (seconds - grid.phaseSec) / grid.periodSec
}

/**
 * 拍号 → 帧号（取整）。
 * @param grid - 节拍网格。
 * @param beat - 拍号，可为小数。
 * @param fps - 帧率。
 */
export function beatFrame(grid: BeatGrid, beat: number, fps: number): number {
  return Math.round((grid.phaseSec + beat * grid.periodSec) * fps)
}

/**
 * 把时间吸附到最近的拍上（用于让转场落在拍点）。
 * @param grid - 节拍网格。
 * @param seconds - 原始时间。
 * @returns 最近拍的时刻。
 */
export function snapToBeat(grid: BeatGrid, seconds: number): number {
  return grid.phaseSec + Math.round(beatAt(grid, seconds)) * grid.periodSec
}

/**
 * 网格是否通过验收：残差在半帧之内且几乎没有异常点。
 * @param grid - 节拍网格。
 * @param fps - 成片帧率，默认 30。
 */
export function gridAccepts(grid: BeatGrid, fps = 30): boolean {
  const halfFrameMs = 1000 / fps / 2
  return grid.maxResidualMs <= halfFrameMs && grid.outlierCount === 0
}
