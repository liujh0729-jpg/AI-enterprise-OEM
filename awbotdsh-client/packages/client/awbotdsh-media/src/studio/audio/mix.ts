/**
 * 音频工程（纯函数）：自动闪避曲线、节拍标记、响度换算。
 *
 * 参考 OpenReel `audio/live-ducking.ts`、`audio/beat-detection-engine.ts` 与响度导出
 * 模块的思想，重写为可测试的纯逻辑：
 * - 闪避不存关键帧，只存配置；实际增益由人声片段当前位置实时算出，
 *   人声移动后闪避自动跟随（预览、混音、导出共用）。
 * - 节拍标记来自能量包络的峰值检测，只作切点候选。
 */

/** 带时间区间的片段。 */
export interface Span {
  readonly startSec: number
  readonly endSec: number
}

export interface DuckingConfig {
  readonly enabled: boolean
  /** 闪避深度（dB），正数表示压低多少。 */
  readonly amountDb: number
  /** 渐入时间（毫秒）。 */
  readonly attackMs: number
  /** 保持时间（毫秒）：人声结束后多久开始恢复。 */
  readonly releaseMs: number
}

export const DEFAULT_DUCKING: DuckingConfig = { enabled: true, amountDb: 12, attackMs: 300, releaseMs: 500 }

export interface GainPoint {
  readonly timeSec: number
  /** 线性增益 0..1。 */
  readonly gain: number
}

const dbToGain = (db: number): number => 10 ** (-Math.max(0, db) / 20)

/**
 * 由人声区间算出音乐轨的闪避包络。
 *
 * 每个区间起点前 `attackMs` 开始下降、人声结束后保持 `releaseMs` 再恢复；
 * 重叠区间合并。区间为空或未启用时返回单一增益点（1）。
 * @throws amountDb 为负或非有限数时。
 */
export function duckingEnvelope(dialogue: readonly Span[], config: DuckingConfig = DEFAULT_DUCKING): GainPoint[] {
  if (!Number.isFinite(config.amountDb) || config.amountDb < 0) throw new Error('闪避深度必须是非负数（dB）')
  if (!config.enabled || dialogue.length === 0) return [{ timeSec: 0, gain: 1 }]
  const attack = Math.max(0, config.attackMs) / 1000
  const release = Math.max(0, config.releaseMs) / 1000
  const floor = dbToGain(config.amountDb)
  const spans = [...dialogue]
    .map(span => ({ startSec: Math.min(span.startSec, span.endSec), endSec: Math.max(span.startSec, span.endSec) }))
    .sort((left, right) => left.startSec - right.startSec)
  const merged: Array<{ start: number; end: number }> = []
  for (const span of spans) {
    const last = merged[merged.length - 1]
    if (last && span.startSec <= last.end) last.end = Math.max(last.end, span.endSec)
    else merged.push({ start: span.startSec, end: span.endSec })
  }
  const points: GainPoint[] = []
  for (const span of merged) {
    const down = Math.max(0, span.start - attack)
    const holdEnd = span.end + release
    const last = points[points.length - 1]
    if (!last || last.timeSec < down) {
      points.push({ timeSec: down, gain: 1 })
    } else {
      // 与上一段恢复区间重叠：从当前深度继续，不再回到 1。
      points[points.length - 1] = { timeSec: down, gain: Math.min(last.gain, 1) }
    }
    points.push({ timeSec: span.start, gain: floor })
    points.push({ timeSec: span.end, gain: floor })
    points.push({ timeSec: holdEnd, gain: 1 })
  }
  return points.sort((left, right) => left.timeSec - right.timeSec)
}

/** 在任意时刻取包络增益（线性插值）。 */
export function gainAt(points: readonly GainPoint[], timeSec: number): number {
  if (points.length === 0) return 1
  const first = points[0]
  if (!first || timeSec <= first.timeSec) return first?.gain ?? 1
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]
    const current = points[index]
    if (!previous || !current) continue
    if (timeSec <= current.timeSec) {
      const span = current.timeSec - previous.timeSec
      const t = span > 0 ? (timeSec - previous.timeSec) / span : 1
      return previous.gain + (current.gain - previous.gain) * t
    }
  }
  return points[points.length - 1]?.gain ?? 1
}

/** 由能量包络估计节拍：峰值 + 最小间隔，并估算 BPM。 */
export function detectBeats(
  envelope: readonly number[],
  secondsPerSample: number,
  minIntervalSec = 0.25,
): { beats: number[]; bpm: number } {
  if (envelope.length === 0 || secondsPerSample <= 0) return { beats: [], bpm: 0 }
  const mean = envelope.reduce((sum, value) => sum + value, 0) / envelope.length
  const beats: number[] = []
  for (let index = 1; index < envelope.length - 1; index += 1) {
    const value = envelope[index] ?? 0
    const previous = envelope[index - 1] ?? 0
    const next = envelope[index + 1] ?? 0
    // 局部极大且高于均值与前后样本：起音候选。
    if (value < mean * 1.15 || value < previous || value < next) continue
    const time = index * secondsPerSample
    const last = beats[beats.length - 1]
    if (last === undefined || time - last >= minIntervalSec) beats.push(Number(time.toFixed(3)))
  }
  const intervals = beats.slice(1).map((time, index) => time - (beats[index] ?? 0)).filter(value => value > 0)
  const shortest = intervals.slice().sort((a, b) => a - b)[Math.floor(intervals.length / 2)] ?? 0
  // 半速/倍速都可能：把中位间隔折算到 60–180 BPM 区间。
  let bpm = shortest > 0 ? 60 / shortest : 0
  while (bpm > 0 && bpm < 60) bpm *= 2
  while (bpm > 180) bpm /= 2
  return { beats, bpm: Math.round(bpm * 10) / 10 }
}

/** ffmpeg loudnorm 需要的目标参数：统一成对象，便于写进滤镜串。 */
export interface LoudnessTarget {
  readonly i: number
  readonly tp: number
  readonly lra: number
}

export const DEFAULT_LOUDNESS: LoudnessTarget = { i: -16, tp: -1.5, lra: 11 }

/** loudnorm 第一遍测得的原始值。 */
export interface LoudnessMeasurement {
  readonly input_i: number
  readonly input_tp: number
  readonly input_lra: number
  readonly input_thresh: number
  readonly target_offset: number
}

/**
 * 构造 loudnorm 滤镜参数。
 * 两遍法：第一遍测量（返回 JSON），第二遍用测量值线性归一；这里只生成串。
 */
export function loudnormFilter(target: LoudnessTarget = DEFAULT_LOUDNESS, measured?: LoudnessMeasurement): string {
  const round = (value: number): number => Math.round(value * 10) / 10
  const base = `loudnorm=I=${target.i}:TP=${target.tp}:LRA=${target.lra}`
  if (!measured) return `${base}:print_format=json`
  return [
    base,
    `measured_I=${round(measured.input_i)}`,
    `measured_TP=${round(measured.input_tp)}`,
    `measured_LRA=${round(measured.input_lra)}`,
    `measured_thresh=${round(measured.input_thresh)}`,
    `offset=${round(measured.target_offset)}`,
    'linear=true',
    'print_format=summary',
  ].join(':')
}

/** 解析 loudnorm 第一遍输出的 JSON（ffmpeg 在 stderr 打印）。 */
export function parseLoudnormOutput(stderr: string): LoudnessMeasurement | null {
  const match = /\{[\s\S]*?"input_i"[\s\S]*?\}/u.exec(stderr)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[0]) as Record<string, unknown>
    const number = (key: string): number => {
      const raw = parsed[key]
      const value = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : ''
      return Number(value.replace(/[^0-9.-]/gu, ''))
    }
    return { input_i: number('input_i'), input_tp: number('input_tp'), input_lra: number('input_lra'), input_thresh: number('input_thresh'), target_offset: number('target_offset') }
  } catch {
    return null
  }
}
