import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { fitBeatGrid, gridAccepts, tempoAmbiguity, type BeatGrid } from '../../pipeline/beat-grid.js'
import { parseEbur128, type LoudnessSample } from '../../pipeline/audio.js'
import { detectBeats, duckingEnvelope, type GainPoint } from '../../studio/audio/mix.ts'
import { count, flag, uploads } from './shared.js'

/** 一轮卡点规划：第 index 段取哪个素材、从哪开始、多长。 */
export interface BeatSegment {
  readonly index: number
  readonly source: number
  readonly startSec: number
  readonly durationSec: number
}

/**
 * 规划卡点混剪：按拍点等距切段，素材轮流使用并依次向后推进。
 * @param options - 素材数量、每段时长（秒）、段数、素材总时长（用于绕回）。
 * @returns 每段的取材计划。
 */
export function planBeatSegments(options: {
  readonly sources: number
  readonly beatSec: number
  readonly segments: number
  readonly sourceDurations: readonly number[]
  readonly beatsPerSegment?: number
}): BeatSegment[] {
  const { sources, beatSec, segments, sourceDurations } = options
  if (sources <= 0) throw new Error('至少需要一个素材')
  if (!(beatSec > 0)) throw new Error('每拍时长必须为正')
  const span = beatSec * Math.max(1, options.beatsPerSegment ?? 1)
  const cursor = Array.from({ length: sources }, () => 0)
  const plan: BeatSegment[] = []
  for (let index = 0; index < segments; index += 1) {
    const source = index % sources
    const total = sourceDurations[source] ?? 0
    // 素材不够长时从头循环，保证每段都有画面。
    const start = total > 0 ? (cursor[source] ?? 0) % total : 0
    const duration = total > 0 ? Math.min(span, Math.max(0, total - start)) || Math.min(span, total) : span
    plan.push({ index, source, startSec: start, durationSec: duration })
    cursor[source] = start + span
  }
  return plan
}

/** 总成片时长：每段时长之和。 */
export function planDuration(plan: readonly BeatSegment[]): number {
  return plan.reduce((sum, item) => sum + item.durationSec, 0)
}

/**
 * 每段在成片里的时间区间：用于把“保留原声”的范围交给闪避算法。
 * @param plan - 卡点规划。
 */
export function sourceSpans(plan: readonly BeatSegment[]): Array<{ startSec: number; endSec: number }> {
  let cursor = 0
  return plan.map((segment) => {
    const span = { startSec: cursor, endSec: cursor + segment.durationSec }
    cursor += segment.durationSec
    return span
  })
}

/**
 * 从响度采样估计节拍：LUFS 转线性能量 → detectBeats → 拍点网格拟合。
 *
 * 采样间隔取相邻时间差的中位数；样本太少或网格不可信时返回 null，
 * 由调用方回退到用户手填的 BPM。
 * @param samples - ebur128 的瞬时响度采样。
 * @returns 拟合出的网格与半速歧义提示；不可用时 null。
 */
export function beatGridFromLoudness(samples: readonly LoudnessSample[]): { grid: BeatGrid; ambiguity: string | null } | null {
  const sorted = [...samples].filter(sample => Number.isFinite(sample.t) && Number.isFinite(sample.lufs)).sort((a, b) => a.t - b.t)
  if (sorted.length < 16) return null
  const steps: number[] = []
  for (let index = 1; index < sorted.length; index += 1) steps.push((sorted[index]?.t ?? 0) - (sorted[index - 1]?.t ?? 0))
  steps.sort((a, b) => a - b)
  const secondsPerSample = steps[Math.floor(steps.length / 2)] ?? 0
  if (!(secondsPerSample > 0)) return null
  // LUFS 是 dB：转成线性能量，静音（极小值）保留 0，避免负数。
  const envelope = sorted.map(sample => 10 ** (Math.max(-70, sample.lufs) / 20))
  const { beats } = detectBeats(envelope, secondsPerSample)
  const grid = fitBeatGrid(beats)
  if (grid === null || !gridAccepts(grid)) return null
  return { grid, ambiguity: tempoAmbiguity(grid, beats) }
}

/**
 * 用 BGM 的响度采样得到真实拍点网格；失败时返回 null。
 * 只读取 ffmpeg 的 stderr，不改动任何文件。
 */
async function analyzeBgmBeats(run: ToolRun, relative: string): Promise<{ grid: BeatGrid; ambiguity: string | null } | null> {
  if (typeof run.ffmpegCapture !== 'function') return null
  try {
    const captured = await run.ffmpegCapture(['-i', run.absolute(relative), '-af', 'ebur128', '-f', 'null', '-'], '分析 BGM 节拍')
    if (captured.code !== 0) return null
    return beatGridFromLoudness(parseEbur128(captured.stderr))
  } catch {
    return null
  }
}

/**
 * 从 BGM 能量采样找到首拍：返回第一个高于阈值的持续区间起点。
 * 没有可用区间时回退 0。
 */
export function firstBeatFromEnergy(samples: readonly { t: number; lufs: number }[], thresholdLufs = -30): number {
  for (const sample of samples) if (sample.lufs >= thresholdLufs) return Math.max(0, sample.t)
  return 0
}

async function encodeSegment(
  run: ToolRun,
  input: { source: string; start: number; duration: number; target: string; label: string; keepAudio: boolean },
): Promise<void> {
  const audio = input.keepAudio ? ['-c:a', 'aac', '-b:a', '160k'] : ['-an']
  await run.ffmpeg([
    '-y',
    '-ss', input.start.toFixed(3),
    '-t', input.duration.toFixed(3),
    '-i', input.source,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    ...audio,
    '-avoid_negative_ts', 'make_zero',
    input.target,
  ], input.label)
}

async function runBeatCut(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频素材')
  const bgm = uploads(input.bgm)[0]
  const manualBpm = count(input.bpm, 120, 30, 300)
  const beatsPerSegment = count(input.beatsPerSegment, 2, 1, 8)
  const seconds = count(input.seconds, 30, 2, 600)
  const keepAudio = flag(input.keepAudio, false)
  const beatMode = input.beatMode === 'auto' || input.beatMode === 'manual' ? input.beatMode : bgm ? 'auto' : 'manual'

  // 自动模式从 BGM 的响度曲线拟合真实 BPM 与相位；失败时回退手填 BPM。
  let grid = null
  let bpm = manualBpm
  let phaseSec = 0
  let ambiguity: string | null = null
  if (beatMode === 'auto' && bgm) {
    run.progress(0, 1, '分析 BGM 节拍')
    const detected = await analyzeBgmBeats(run, bgm.relative)
    if (detected) {
      grid = detected.grid
      bpm = Math.round(detected.grid.bpm)
      phaseSec = detected.grid.phaseSec
      ambiguity = detected.ambiguity
      run.log(`从 BGM 检测到约 ${bpm} BPM（相位 ${phaseSec.toFixed(2)} 秒${detected.grid.outlierCount ? `，含 ${detected.grid.outlierCount} 个异常拍点` : ''}）`)
      if (ambiguity) run.log(ambiguity)
    } else {
      run.log(`BGM 节拍分析不可用，回退到手动 BPM ${manualBpm}`)
    }
  }
  const beatSec = 60 / bpm
  // 网格来自真实拍点（自动）或等距网格（手动）；相位决定第一段偏移。
  if (grid === null) {
    grid = fitBeatGrid(Array.from({ length: 32 }, (_, index) => index * beatSec))
    if (grid === null) throw new Error('节拍参数无效')
  }
  // 段边界吸附到拍点：每段起始 = 网格上最近的整数拍（保留网格相位）。
  const segments = Math.max(1, Math.round(seconds / (beatSec * beatsPerSegment)))
  const stamp = Date.now().toString(36)
  const durations: number[] = []
  for (const video of videos) durations.push((await run.probeStrict(video.relative)).durationSec)
  const plan = planBeatSegments({ sources: videos.length, beatSec, segments, sourceDurations: durations, beatsPerSegment })
  run.log(`卡点规划：${bpm} BPM，每段 ${beatsPerSegment} 拍（${(beatSec * beatsPerSegment).toFixed(2)} 秒），共 ${plan.length} 段，约 ${planDuration(plan).toFixed(1)} 秒`)

  const parts: string[] = []
  for (const [index, segment] of plan.entries()) {
    const video = videos[segment.source]
    if (video === undefined) throw new Error(`第 ${index + 1} 段引用了不存在的素材 #${String(segment.source)}`)
    run.progress(index, plan.length, `剪辑第 ${index + 1}/${plan.length} 段`)
    const target = await run.asset(`beat-part-${stamp}-${index}.mp4`)
    await encodeSegment(run, {
      source: run.absolute(video.relative),
      start: segment.startSec,
      duration: segment.durationSec,
      target: target.path,
      label: `卡点第 ${index + 1}/${plan.length} 段（${video.name} @ ${segment.startSec.toFixed(1)}s）`,
      keepAudio,
    })
    parts.push(target.path)
  }
  const list = await run.save(`beat-cut-${stamp}.txt`, Buffer.from(parts.map(path => `file '${path.split('\\').join('/').replace(/'/g, "'\\''")}'`).join('\n') + '\n', 'utf8'))
  const joined = await run.asset(`beat-joined-${stamp}.mp4`)
  await run.ffmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', list.path, '-c', 'copy', '-movflags', '+faststart', joined.path], '拼接卡点片段')

  // 音轨：有 BGM 时以 BGM 为音乐底；保留原声时原声为前景，BGM 按原声区间自动闪避。
  const totalSec = planDuration(plan)
  const voiceSpans = keepAudio ? sourceSpans(plan) : []
  const ducking = voiceSpans.length ? duckingEnvelope(voiceSpans) : []
  let final: ToolFile = joined
  if (bgm) {
    const bgmVolume = Math.min(1, Math.max(0.05, Number(input.bgmVolume) || 0.6))
    const mixed = await run.asset(`beat-cut-${stamp}.mp4`)
    // 闪避包络是增益点时序，写成文本产物，供剪辑端复用（剪映里可贴成音量关键帧）。
    const envelopeText = ducking.map(point => `${point.timeSec.toFixed(3)} ${point.gain.toFixed(4)}`).join('\n')
    const envelopeFile = envelopeText
      ? await run.save(`ducking-${stamp}.txt`, Buffer.from(envelopeText, 'utf8'))
      : null
    if (envelopeFile) run.log(`闪避曲线已保存：${envelopeFile.relative}（${ducking.length} 个增益点）`)
    // 把增益点写成 ffmpeg 音量表达式：保留原声时 BGM 随人声自动闪避，而不是一律压到固定值。
    const duckExpr = keepAudio && ducking.length > 1 ? volumeExpression(ducking, bgmVolume) : ''
    const bgmFilter = keepAudio
      ? duckExpr
        ? `[1:a]volume='${duckExpr}':eval=frame[m];[0:a][m]amix=inputs=2:duration=first:normalize=0[aout]`
        : `[1:a]volume=${(bgmVolume * 0.35).toFixed(2)}[m];[0:a][m]amix=inputs=2:duration=first:normalize=0[aout]`
      : `[1:a]volume=${bgmVolume.toFixed(2)},atrim=0:${totalSec.toFixed(3)}[aout]`
    await run.ffmpeg([
      '-y', '-i', joined.path, '-i', run.absolute(bgm.relative),
      '-filter_complex', bgmFilter,
      '-map', '0:v', '-map', '[aout]',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest',
      mixed.path,
    ], '混入 BGM')
    final = mixed
  }
  const output = await run.probe(final.relative)
  return {
    bpm,
    beat_mode: beatMode,
    phase_sec: Math.round(phaseSec * 1000) / 1000,
    grid_residual_ms: Math.round(grid.maxResidualMs),
    ...(ambiguity ? { tempo_ambiguity: ambiguity } : {}),
    beatsPerSegment,
    segments: plan.length,
    duration: Math.round(output.durationSec * 10) / 10,
    keep_audio: keepAudio,
    ...(bgm ? { bgm: bgm.name, ducking_points: ducking.length } : {}),
    video_url: final.url,
    video_relative: final.relative,
  }
}

/**
 * 增益点 → ffmpeg 的 `volume` 表达式（`eval=frame` 逐帧求值）。
 *
 * 用嵌套 if 表达分段线性插值：每个增益点一段，命中区间时线性过渡，否则落到下一段。
 * 时间用 `t`（秒），增益乘上用户音量。
 * @param points - 按时间排序的增益点。
 * @param base - BGM 基础音量（0.05–1）。
 */
export function volumeExpression(points: readonly GainPoint[], base: number): string {
  if (points.length < 2) return base.toFixed(2)
  let expr = String(points[points.length - 1]?.gain ?? 1)
  for (let index = points.length - 2; index >= 0; index -= 1) {
    const from = points[index]
    const to = points[index + 1]
    if (from === undefined || to === undefined) continue
    const span = to.timeSec - from.timeSec
    const ratio = span > 0 ? (to.gain - from.gain) / span : 0
    const segment = `${from.gain.toFixed(4)}+${ratio.toFixed(6)}*(t-${from.timeSec.toFixed(3)})`
    expr = `if(lt(t,${to.timeSec.toFixed(3)}),${segment},${expr})`
  }
  return `(${expr})*${base.toFixed(2)}`
}

/** 卡点混剪：多素材按 BPM 等距切段并轮流取用，拼成踩拍成片。 */
export const beatCutExecutor: ToolExecutor = {
  fields: [
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 20,
      label: { zh: '视频素材', en: 'Footage' },
      hint: { zh: '按上传顺序轮流取用；素材不够长时从头循环。', en: 'Used in rotation in upload order; short sources loop.' },
    },
    { key: 'bpm', type: 'number', defaultValue: 120, min: 30, max: 300, step: 1, label: { zh: 'BPM（每分钟拍数）', en: 'BPM' }, hint: { zh: '自动模式检测失败时使用；手动模式始终使用。', en: 'Used when auto detection fails, or always in manual mode.' } },
    {
      key: 'beatMode', type: 'select', defaultValue: 'manual', label: { zh: '拍点来源', en: 'Beat source' },
      options: [
        { value: 'auto', label: { zh: '从 BGM 自动检测', en: 'Auto from BGM' } },
        { value: 'manual', label: { zh: '手动 BPM', en: 'Manual BPM' } },
      ],
      hint: { zh: '自动检测需要上传 BGM；失败时回退到手动 BPM。', en: 'Auto needs a BGM upload; falls back to manual BPM.' },
    },
    {
      key: 'bgm', type: 'upload', accept: 'audio', multiple: false, maxFiles: 1,
      label: { zh: 'BGM（可选）', en: 'BGM (optional)' },
      hint: { zh: '上传后可从音乐自动检测拍点。', en: 'Upload to detect beats from the music.' },
    },
    { key: 'beatsPerSegment', type: 'number', defaultValue: 2, min: 1, max: 8, step: 1, label: { zh: '每段拍数', en: 'Beats per segment' }, hint: { zh: '2 拍一段约 1 秒；快节奏可用 1 拍。', en: '2 beats ≈ 1 s at 120 BPM; use 1 for fast edits.' } },
    { key: 'seconds', type: 'number', defaultValue: 30, min: 2, max: 600, step: 1, label: { zh: '成片时长（秒）', en: 'Length (s)' } },
    { key: 'keepAudio', type: 'switch', defaultValue: false, label: { zh: '保留素材原声', en: 'Keep source audio' }, hint: { zh: '关闭时成片无声轨，便于后期配音或贴 BGM。', en: 'Off leaves no audio track, ready for a voiceover or BGM.' } },
    { key: 'bgmVolume', type: 'number', defaultValue: 0.6, min: 0.05, max: 1, step: 0.05, label: { zh: 'BGM 音量（0.05–1）', en: 'BGM volume (0.05–1)' }, hint: { zh: '有 BGM 时生效；保留原声时 BGM 会自动压低。', en: 'Applies with a BGM; the music is lowered under the source audio.' } },
  ],
  run: runBeatCut,
}
