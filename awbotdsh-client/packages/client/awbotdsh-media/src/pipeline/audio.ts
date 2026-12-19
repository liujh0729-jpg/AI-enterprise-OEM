/**
 * 音频能量分析与混音参数。
 *
 * 规格参考 OpenMontage（AGPLv3）的 tools/analysis/audio_energy.py：用 ebur128 的
 * 瞬时响度曲线找到音乐「最有能量」的起点作为 BGM 偏移，并判断是否需要循环。
 * 本文件为独立实现，未拷贝其代码。
 */

/** 一个响度采样点：时间（秒）与瞬时响度（LUFS）。 */
export interface LoudnessSample {
  readonly t: number
  readonly lufs: number
}

/** 一条能量曲线上的区间。 */
export interface EnergySegment {
  readonly start: number
  readonly end: number
  readonly meanLufs: number
}

/** 偏移建议：起点、理由与是否找到。 */
export interface OffsetRecommendation {
  readonly offsetSec: number
  readonly reason: string
  readonly found: boolean
}

const DEFAULT_WINDOW_SEC = 0.1
const DEFAULT_MIN_SEC = 3
const DEFAULT_THRESHOLD_LUFS = -30

/** 解析 ebur128 的 stderr：逐帧 `t: <秒> ... M: <LUFS>`，忽略非有限值。 */
export function parseEbur128(stderr: string): LoudnessSample[] {
  const out: LoudnessSample[] = []
  for (const line of stderr.split(/\r?\n/)) {
    const time = /t:\s*([0-9]+(?:\.[0-9]+)?)/.exec(line)
    const momentary = /\bM:\s*(-?[0-9]+(?:\.[0-9]+)?|-inf)/.exec(line)
    if (!time || !momentary) continue
    if (momentary[1] === '-inf') continue
    const t = Number(time[1])
    const lufs = Number(momentary[1])
    if (!Number.isFinite(t) || !Number.isFinite(lufs)) continue
    out.push({ t, lufs })
  }
  return out
}

/** 按固定窗口平滑，输出每段均值响度。 */
export function energyProfile(samples: readonly LoudnessSample[], { windowSec = 1 }: { windowSec?: number } = {}): EnergySegment[] {
  if (samples.length === 0) return []
  const width = windowSec > 0 ? windowSec : 1
  const first = samples[0]
  const last = samples[samples.length - 1]
  if (!first || !last) return []
  const segments: EnergySegment[] = []
  for (let start = first.t; start < last.t + width; start += width) {
    // 起点按毫秒取整，避免 0.1+0.2 这类累积误差把采样点挤到窗口外。
    const from = Math.round(start * 1000) / 1000
    const end = Math.round((from + width) * 1000) / 1000
    const inside = samples.filter(sample => sample.t >= from && sample.t < end)
    if (inside.length === 0) continue
    const mean = inside.reduce((sum, sample) => sum + sample.lufs, 0) / inside.length
    segments.push({ start: from, end: Math.min(end, last.t), meanLufs: mean })
  }
  return segments
}

/**
 * 在响度高于阈值的第一个持续区间取起点。
 * @param samples - 响度采样点。
 * @param options - 最短持续秒数与阈值 LUFS。
 * @returns 偏移建议；没有满足条件的区间时 `found` 为 false、偏移为 0。
 */
export function recommendOffset(
  samples: readonly LoudnessSample[],
  { minSec = DEFAULT_MIN_SEC, thresholdLufs = DEFAULT_THRESHOLD_LUFS }: { minSec?: number; thresholdLufs?: number } = {},
): OffsetRecommendation {
  const segments = energyProfile(samples, { windowSec: DEFAULT_WINDOW_SEC }).filter(segment => segment.meanLufs >= thresholdLufs)
  let runStart: number | null = null
  let runEnd = 0
  const flush = (): OffsetRecommendation | null => {
    if (runStart !== null && runEnd - runStart >= minSec - 1e-6) {
      return { offsetSec: runStart, reason: `从 ${runStart.toFixed(1)} 秒起持续 ${(runEnd - runStart).toFixed(1)} 秒高于 ${thresholdLufs} LUFS`, found: true }
    }
    return null
  }
  for (const segment of segments) {
    if (runStart === null) { runStart = segment.start; runEnd = segment.end; continue }
    if (Math.abs(segment.start - runEnd) <= DEFAULT_WINDOW_SEC * 1.5) { runEnd = segment.end; continue }
    const hit = flush()
    if (hit) return hit
    runStart = segment.start
    runEnd = segment.end
  }
  return flush() ?? { offsetSec: 0, reason: `没有持续 ${minSec} 秒高于 ${thresholdLufs} LUFS 的片段`, found: false }
}

/** 音乐短于视频时是否需要循环。 */
export function needsLoop(musicDurationSec: number, videoDurationSec: number): boolean {
  return musicDurationSec > 0 && musicDurationSec < videoDurationSec
}

/**
 * sidechaincompress 滤镜片段：BGM 随旁白（sidechain）压低。
 * @param options - BGM 基础音量（0-1）与压缩阈值 dB。
 * @returns 可直接拼进 filter_complex 的字符串；输入两路分别记为 `[bgm][voice]`。
 */
export function duckingFilter({ bgmVolume, thresholdDb = -20 }: { bgmVolume: number; thresholdDb?: number }): string {
  const volume = Math.min(1, Math.max(0, Number.isFinite(bgmVolume) ? bgmVolume : 0.2))
  return `[bgm]volume=${volume.toFixed(3)}[bgm-v];[bgm-v][voice]sidechaincompress=threshold=${thresholdDb}dB:ratio=8:attack=20:release=300[ducked]`
}

/**
 * loudnorm 参数串。
 * @param options - 目标响度 LUFS、真峰值 dBTP 与响度范围 LU。
 * @returns `loudnorm=I=...:TP=...:LRA=...`。
 */
export function loudnormArgs({ targetLufs, truePeak = -1.5, lra = 11 }: { targetLufs: number; truePeak?: number; lra?: number }): string {
  return `loudnorm=I=${targetLufs.toFixed(1)}:TP=${truePeak.toFixed(1)}:LRA=${lra.toFixed(1)}`
}

/**
 * 用注入的 ffmpeg 捕获函数分析一条音频的能量。
 * @param capture - 执行 ffmpeg 并返回 `{ code, stdout, stderr }`。
 * @param path - 音频文件路径。
 * @param options - 偏移推荐参数。
 * @returns 解析出的采样点与偏移建议。
 */
export async function analyzeAudioEnergy(
  capture: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>,
  path: string,
  options: { minSec?: number; thresholdLufs?: number } = {},
): Promise<{ samples: LoudnessSample[]; recommendation: OffsetRecommendation }> {
  const result = await capture(['-i', path, '-af', 'ebur128', '-f', 'null', '-'])
  const samples = parseEbur128(result.stderr)
  return { samples, recommendation: recommendOffset(samples, options) }
}
