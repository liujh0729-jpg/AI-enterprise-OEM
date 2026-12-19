/**
 * 声音测量：响度（ebur128）、静音段（silencedetect）、节拍与 onset
 * （ffmpeg 解码 f32le 能量包络 + TS 自相关）。
 *
 * 节拍是“主导脉冲”的估计，不是节拍跟踪：半速/倍速都可能，人声盖过音乐时
 * 读数差。对齐只统计硬切，软转场的中点是混合中点而不是剪辑点。
 *
 * @module reverse/audio
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EvidenceDir } from './evidence-dir.js'
import { near, percentile, round } from './measure.js'
import { ffmpeg as runFfmpeg, type ProcessOptions } from './process.js'

/** 包络采样率：每 100 个 12 kHz 样本一个包络值。 */
export const ENVELOPE_RATE = 120
/** 分析用的重采样率。 */
export const ANALYSIS_RATE = 12000
/** 静音判定。 */
export const SILENCE_DB = -45
export const SILENCE_MIN_SEC = 0.3
/** 节拍候选周期（帧）：36..103 ≈ 200..70 BPM。 */
const LAG_MIN = 36
const LAG_MAX = 104

/** 声音测量结果（audio.json）。 */
export interface AudioMeasure {
  readonly tempo: number | null
  readonly tempoConfidence: number | null
  readonly beats: readonly number[]
  readonly onsets: readonly number[]
  readonly energyDbPerSec: readonly number[]
  readonly brightnessHz: readonly number[]
  readonly silence: ReadonlyArray<readonly [number, number]>
  readonly lufs: number | null
  readonly rangeLu: number | null
  readonly truePeakDbfs: number | null
  readonly beatSupport?: number
  readonly cutAlignment?: CutAlignment
  readonly onsetAlignment?: CutAlignment
  readonly status?: string
}

/** 切点与节拍/onset 的对齐统计。 */
export interface CutAlignment {
  readonly hits: number
  readonly total: number
  readonly radiusS: number
  /** 随机水平：时间轴落在标记半径内的占比。 */
  readonly chance: number
  readonly counts: string
}

/** 可注入的 ffmpeg（测试用假实现）。 */
export interface AudioDeps {
  readonly ffmpeg: (args: readonly string[], options?: ProcessOptions) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>
}

/** 从 ebur128 日志取一个读数（最后一处出现）。 */
export function parseEbur128 (log: string): { lufs: number | null; rangeLu: number | null; truePeakDbfs: number | null } {
  const reading = (key: string): number | null => {
    const matches = [...log.matchAll(new RegExp(`${key}:\\s+(-?[\\d.]+)`, 'g'))]
    const last = matches[matches.length - 1]
    return last === undefined ? null : Number(last[1])
  }
  return { lufs: reading('I'), rangeLu: reading('LRA'), truePeakDbfs: reading('Peak') }
}

/** 解析 silencedetect 日志：`silence_start: a` 与 `silence_end: b`。 */
export function parseSilences (log: string): Array<readonly [number, number]> {
  const starts = [...log.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map(m => Number(m[1]))
  const ends = [...log.matchAll(/silence_end:\s*(-?[\d.]+)/g)].map(m => Number(m[1]))
  const out: Array<readonly [number, number]> = []
  for (let i = 0; i < Math.min(starts.length, ends.length); i += 1) {
    const a = starts[i]
    const b = ends[i]
    if (a !== undefined && b !== undefined && b > a) out.push([a, b])
  }
  return out
}

/** 把交错或单声道 f32le 字节解码为单声道样本（交错多声道取平均）。 */
export function decodeF32 (bytes: Uint8Array, channels = 1): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const frames = Math.floor(bytes.byteLength / (4 * channels))
  const out = new Float32Array(frames)
  for (let i = 0; i < frames; i += 1) {
    let sum = 0
    for (let c = 0; c < channels; c += 1) sum += view.getFloat32((i * channels + c) * 4, true)
    out[i] = sum / channels
  }
  return out
}

/** 每 hop 个样本的 RMS（dBFS）。 */
export function energyEnvelope (samples: Float32Array, hop = 100): number[] {
  const out: number[] = []
  for (let start = 0; start + hop <= samples.length; start += hop) {
    let sum = 0
    for (let i = start; i < start + hop; i += 1) {
      const v = samples[i] ?? 0
      sum += v * v
    }
    out.push(10 * Math.log10(Math.max(1e-12, sum / hop)))
  }
  return out
}

/** 每 hop 的频谱质心（Hz），用简单的零交叉率代替 FFT：粗但便宜且单调。 */
export function brightnessEnvelope (samples: Float32Array, hop = 100, rate = ANALYSIS_RATE): number[] {
  const out: number[] = []
  for (let start = 0; start + hop <= samples.length; start += hop) {
    let crossings = 0
    let previous = samples[start] ?? 0
    for (let i = start + 1; i < start + hop; i += 1) {
      const v = samples[i] ?? 0
      if ((v >= 0) !== (previous >= 0)) crossings += 1
      previous = v
    }
    // 零交叉数 / 2 / 窗口时长 是主频的近似。
    out.push(round((crossings / 2) / (hop / rate), 1))
  }
  return out
}

/** 能量包络的正向差分半波整流：on 集强度的近似。 */
export function onsetStrength (energy: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < energy.length; i += 1) {
    out.push(Math.max(0, (energy[i] ?? 0) - (energy[i - 1] ?? 0)))
  }
  return out
}

/** 滑动均值（窗口 w，边界按实际样本数）。 */
function movingMean (values: readonly number[], w: number): number[] {
  const out: number[] = []
  let sum = 0
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i] ?? 0
    if (i >= w) sum -= values[i - w] ?? 0
    out.push(sum / Math.min(i + 1, w))
  }
  return out
}

/** 从 120/s 的 onset 强度挑峰：1 秒窗口内超过均值 + 1.5 倍标准差，峰间至少 70 ms。 */
export function pickOnsets (flux: readonly number[], rate = ENVELOPE_RATE): number[] {
  if (flux.length < 3 || !flux.some(v => v > 0)) return []
  const w = Math.round(rate) + 1
  const meanLine = movingMean(flux, w)
  const squareMean = movingMean(flux.map(v => v * v), w)
  const floor = 0.05 * percentile(flux, 99)
  const peaks: number[] = []
  for (let i = 1; i < flux.length - 1; i += 1) {
    const v = flux[i] ?? 0
    const sd = Math.sqrt(Math.max(0, (squareMean[i] ?? 0) - (meanLine[i] ?? 0) ** 2))
    if (v > (meanLine[i] ?? 0) + 1.5 * sd && v >= (flux[i - 1] ?? 0) && v >= (flux[i + 1] ?? 0) && v > floor) peaks.push(i)
  }
  const minGap = Math.round(0.07 * rate)
  const out: number[] = []
  let last = -minGap
  for (const i of peaks) {
    if (i - last >= minGap) {
      out.push(round(i / rate, 3))
      last = i
    }
  }
  return out
}

/** 自相关（归一化，只算前 maxLag 个滞后）。 */
export function autocorrelation (values: readonly number[], maxLag: number): number[] {
  const x = [...values]
  const meanValue = x.reduce((a, b) => a + b, 0) / (x.length || 1)
  for (let i = 0; i < x.length; i += 1) x[i] = (x[i] ?? 0) - meanValue
  const out: number[] = []
  for (let lag = 0; lag <= maxLag; lag += 1) {
    let sum = 0
    for (let i = 0; i + lag < x.length; i += 1) sum += (x[i] ?? 0) * (x[i + lag] ?? 0)
    out.push(sum)
  }
  return out
}

/** 节拍分析：返回 BPM、节拍网格与置信度（自相关峰值，0–1）。 */
export function rhythm (onsets: readonly number[], rate = ENVELOPE_RATE): { tempo: number | null; beats: number[]; confidence: number | null } {
  if (onsets.length < 480 || !onsets.some(v => v > 0)) return { tempo: null, beats: [], confidence: null }
  const capped = onsets.map(v => Math.min(v, (onsets.reduce((a, b) => a + b, 0) / onsets.length) * 6))
  const corr = autocorrelation(capped, LAG_MAX * 9)
  const zero = corr[0] ?? 0
  if (zero <= 0) return { tempo: null, beats: [], confidence: null }
  const norm = corr.map(v => v / zero)
  const maxLag = Math.min(LAG_MAX, norm.length - 1)
  let lag = LAG_MIN
  for (let k = LAG_MIN; k <= maxLag; k += 1) {
    if ((norm[k] ?? 0) + 0.5 * (norm[2 * k] ?? 0) > (norm[lag] ?? 0) + 0.5 * (norm[2 * lag] ?? 0)) lag = k
  }
  const confidence = round(norm[lag] ?? 0, 3)
  if ((norm[lag] ?? 0) < 0.08) return { tempo: null, beats: [], confidence }
  // 用八个周期细化周期，减少网格累积漂移。
  let best = 8 * lag
  for (let k = 8 * lag - 12; k <= 8 * lag + 12 && k < norm.length; k += 1) {
    if ((norm[k] ?? 0) > (norm[best] ?? 0)) best = k
  }
  const period = best / 8
  let phase = 0
  let phaseMean = -Infinity
  for (let i = 0; i < Math.round(period); i += 1) {
    let sum = 0
    let count = 0
    for (let j = i; j < capped.length; j += Math.round(period)) {
      sum += capped[j] ?? 0
      count += 1
    }
    const value = count === 0 ? 0 : sum / count
    if (value > phaseMean) { phaseMean = value; phase = i }
  }
  const beats: number[] = []
  for (let i = phase; i < capped.length; i += period) beats.push(round(i / rate, 4))
  return { tempo: round((rate * 60) / period, 2), beats, confidence }
}

/**
 * 切点与标记（节拍或 onset）的对齐：标记附近 radius 秒内算命中，并与随机水平比较。
 * @param marks - 有序标记时间。
 * @param cuts - 硬切时间。
 * @param duration - 总时长。
 * @param radius - 容差秒。
 */
export function cutAlignment (marks: readonly number[], cuts: readonly number[], duration: number, radius = 0.125): CutAlignment {
  let covered = 0
  let reach = 0
  for (const t of marks) {
    const a = Math.max(0, t - radius, reach)
    const b = Math.min(t + radius, duration)
    covered += Math.max(0, b - a)
    reach = Math.max(reach, b)
  }
  const hits = cuts.filter(t => near(marks, t, radius)).length
  return {
    hits,
    total: cuts.length,
    radiusS: radius,
    chance: duration > 0 ? round(covered / duration, 4) : 0,
    counts: '只计硬切',
  }
}

/** 每秒的能量和亮度（取每 120 个包络值的平均）。 */
function perSecond (values: readonly number[]): number[] {
  const out: number[] = []
  for (let s = 0; s * ENVELOPE_RATE < values.length; s += 1) {
    const slice = values.slice(s * ENVELOPE_RATE, (s + 1) * ENVELOPE_RATE)
    out.push(round(slice.reduce((a, b) => a + b, 0) / (slice.length || 1), 2))
  }
  return out
}

/**
 * 测量一个媒体的声音并写 audio.json。
 * @param evidence - 已打开的 E；没有 audio.json 时新建。
 * @param mediaFile - 媒体文件。
 * @param duration - 时长（秒）。
 * @param cuts - 硬切时间。
 * @param words - 词级时间（用于切点/词对齐）。
 * @param options - 取消、超时与可注入依赖。
 */
export async function measureAudio (
  evidence: EvidenceDir,
  mediaFile: string,
  duration: number,
  cuts: readonly number[],
  words: ReadonlyArray<{ readonly start: number; readonly end: number }> = [],
  options: { readonly signal?: AbortSignal; readonly timeoutMs?: number; readonly deps?: Partial<AudioDeps> } = {},
): Promise<AudioMeasure> {
  const ffmpeg = options.deps?.ffmpeg ?? runFfmpeg
  const processOptions: ProcessOptions = {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  }
  if (evidence.manifest.audio === false) {
    const empty: AudioMeasure = { tempo: null, tempoConfidence: null, beats: [], onsets: [], energyDbPerSec: [], brightnessHz: [], silence: [], lufs: null, rangeLu: null, truePeakDbfs: null, status: 'no audio' }
    await evidence.writeJson('audio', empty)
    return empty
  }
  const temp = await mkdtemp(join(tmpdir(), 'awbotdsh-reverse-audio-'))
  try {
    const loud = await ffmpeg([
      '-v', 'info', '-i', mediaFile, '-map', '0:a:0',
      '-af', `silencedetect=n=${SILENCE_DB}dB:d=${SILENCE_MIN_SEC},ebur128=peak=true:framelog=verbose`,
      '-f', 'null', '-',
    ], processOptions)
    const log = loud.stderr
    const { lufs, rangeLu, truePeakDbfs } = parseEbur128(log)
    const silence = parseSilences(log)
    const pcmPath = join(temp, 'mono.f32')
    await ffmpeg([
      '-v', 'error', '-i', mediaFile, '-map', '0:a:0',
      '-af', `aresample=${ANALYSIS_RATE}:async=1:first_pts=0`, '-ac', '1', '-f', 'f32le', '-y', pcmPath,
    ], processOptions)
    const samples = decodeF32(new Uint8Array(await readFile(pcmPath)))
    const energy = energyEnvelope(samples)
    const flux = onsetStrength(energy)
    const { tempo, beats: allBeats, confidence } = rhythm(flux)
    const beats = allBeats.filter(t => t < duration)
    const onsets = pickOnsets(flux).filter(t => t < duration)
    const heardSec = samples.length / ANALYSIS_RATE
    const result: { -readonly [K in keyof AudioMeasure]: AudioMeasure[K] } = {
      tempo,
      tempoConfidence: confidence,
      beats,
      onsets,
      energyDbPerSec: perSecond(energy),
      brightnessHz: perSecond(brightnessEnvelope(samples)),
      silence,
      lufs: heardSec >= 0.4 ? lufs : null,
      rangeLu,
      truePeakDbfs,
    }
    if (beats.length > 0) {
      result.beatSupport = round(beats.filter(t => near(onsets, t, 0.07)).length / beats.length, 3)
      result.cutAlignment = cutAlignment(beats, cuts, duration)
    }
    if (onsets.length > 0) result.onsetAlignment = cutAlignment(onsets, cuts, duration, 0.0625)
    if (words.length > 0 && cuts.length > 0) {
      const starts = words.map(w => w.start).sort((a, b) => a - b)
      const nearStart = cuts.filter(t => near(starts, t, 0.12)).length
      // 切点与词对齐记在 cutAlignment 之外：用 onsetAlignment 的字段保留 totals。
      result.onsetAlignment = { ...(result.onsetAlignment ?? { hits: 0, total: cuts.length, radiusS: 0.0625, chance: 0, counts: '只计硬切' }), counts: `只计硬切；${nearStart}/${cuts.length} 个切点在词起点 0.12 s 内` }
    }
    await evidence.writeJson('audio', result)
    return result
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}
