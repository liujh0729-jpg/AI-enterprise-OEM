import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, uploads, type UploadedInput } from './shared.js'

/** 半开时间区间 [start, end)，单位秒。 */
export interface Span {
  readonly start: number
  readonly end: number
}

/** 短于该值（秒）的区间视为噪声：既不剪，也不单独保留。 */
const EPSILON = 0.02

const MODES = ['remove', 'speed-up', 'mark'] as const
type Mode = (typeof MODES)[number]

/** 统一的重编码参数：剪出的每一段编码设置一致，才能无损 concat。 */
const ENCODE_ARGS: readonly string[] = [
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '160k',
]

/** 读一个带范围的小数；空值、非数字与非有限值都回退默认值。 */
function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/** 保留指定位数的小数，结果里只放秒级精度，避免长浮点串。 */
function round(value: number, digits = 3): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

/** 总时长只有为正的有限数才可用；否则按 0 处理，调用方据此拒绝越界区间。 */
function usableTotal(total: number): number {
  return Number.isFinite(total) && total > 0 ? total : 0
}

/**
 * 把任意区间收进 [0, total]：越界端点裁剪，空区间与非法数字丢弃，并按起点排序。
 * @param spans - 原始区间（可能来自 ffmpeg 日志）。
 * @param total - 媒体总时长（秒）。
 * @returns 裁剪后的有序区间。
 */
export function clampSpans(spans: readonly Span[], total: number): Span[] {
  const limit = usableTotal(total)
  if (limit === 0) return []
  const out: Span[] = []
  for (const span of spans) {
    if (!Number.isFinite(span.start) || !Number.isFinite(span.end)) continue
    const start = Math.max(0, Math.min(span.start, limit))
    const end = Math.max(0, Math.min(span.end, limit))
    if (end - start > EPSILON) out.push({ start, end })
  }
  return out.sort((left, right) => left.start - right.start)
}

/**
 * 合并重叠或首尾相接的区间；间距小于 EPSILON 的也并成一段。
 * @param spans - 任意顺序的区间。
 * @returns 互不重叠、按起点排序的区间。
 */
export function mergeSpans(spans: readonly Span[]): Span[] {
  const out: Span[] = []
  for (const span of [...spans].sort((left, right) => left.start - right.start)) {
    const last = out[out.length - 1]
    if (last !== undefined && span.start <= last.end + EPSILON) {
      out[out.length - 1] = { start: last.start, end: Math.max(last.end, span.end) }
      continue
    }
    out.push({ start: span.start, end: span.end })
  }
  return out
}

/**
 * 解析 ffmpeg silencedetect 写到 stderr 的日志。
 * 结尾未闭合的静音用总时长补齐；越界、负值与乱序行都由 clampSpans / mergeSpans 兜底。
 * @param stderr - ffmpeg 的标准错误输出。
 * @param totalDurationSec - ffprobe 读到的媒体总时长。
 * @returns 静音区间列表；没有静音时为空数组。
 */
export function parseSilencedetect(stderr: string, totalDurationSec: number): Span[] {
  const total = usableTotal(totalDurationSec)
  const raw: Span[] = []
  let pending: number | null = null
  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = /silence_start:\s*(-?[\d.]+)/.exec(line)
    if (startMatch !== null) {
      const value = Number(startMatch[1])
      if (!Number.isFinite(value)) continue
      // 连续两个 start 而没有 end：把上一个按新起点闭合，不丢时间。
      if (pending !== null) raw.push({ start: pending, end: value })
      pending = value
      continue
    }
    const endMatch = /silence_end:\s*(-?[\d.]+)/.exec(line)
    if (endMatch === null) continue
    const value = Number(endMatch[1])
    if (!Number.isFinite(value)) continue
    raw.push({ start: pending ?? 0, end: value })
    pending = null
  }
  if (pending !== null && total > 0) raw.push({ start: pending, end: total })
  return mergeSpans(clampSpans(raw, total))
}

/**
 * 收缩静音区间：两侧各让出 `paddingSec` 秒给语音，避免剪掉字头字尾。
 * @param silences - 检测到的静音区间。
 * @param paddingSec - 每侧保留的缓冲（秒）。
 * @param total - 媒体总时长（秒）。
 * @returns 收缩后的静音区间；短于两倍缓冲的静音会整段消失。
 */
export function shrinkSilence(silences: readonly Span[], paddingSec: number, total: number): Span[] {
  const padding = Math.max(0, paddingSec)
  const shrunk: Span[] = []
  for (const silence of clampSpans(silences, total)) {
    const start = silence.start + padding
    const end = silence.end - padding
    if (end - start > EPSILON) shrunk.push({ start, end })
  }
  return mergeSpans(shrunk)
}

/**
 * 取静音区间的补集，即要保留的语音区间。
 * @param total - 媒体总时长（秒）。
 * @param silences - 已收缩的静音区间。
 * @returns 保留下来的区间；整段都是静音时为空数组。
 */
export function keepSpans(total: number, silences: readonly Span[]): Span[] {
  const limit = usableTotal(total)
  if (limit === 0) return []
  const kept: Span[] = []
  let cursor = 0
  for (const silence of mergeSpans(clampSpans(silences, limit))) {
    if (silence.start > cursor + EPSILON) kept.push({ start: cursor, end: silence.start })
    cursor = Math.max(cursor, silence.end)
  }
  if (limit > cursor + EPSILON) kept.push({ start: cursor, end: limit })
  return kept
}

/**
 * 把 atempo 的倍速拆成多级：单级只接受 0.5–2.0，返回值依次相乘等于目标倍速。
 * @param factor - 目标倍速（如 2.5、8）。
 * @returns 各级倍速，按播放顺序排列。
 */
export function atempoFactors(factor: number): number[] {
  const target = Number.isFinite(factor) && factor > 0 ? Math.min(100, Math.max(0.5, factor)) : 1
  const factors: number[] = []
  let remaining = target
  while (remaining > 2 + 1e-9) {
    factors.push(2)
    remaining /= 2
  }
  factors.push(round(remaining, 4))
  return factors
}

/**
 * 规划加速模式的时间轴：静音段按 `speed` 倍速，其余原速。
 * @param total - 媒体总时长（秒）。
 * @param silences - 已收缩的静音区间。
 * @param speed - 静音段的加速倍速。
 * @returns 交替的“原速 / 加速”片段。
 */
export function speedPlan(total: number, silences: readonly Span[], speed: number): Array<Span & { readonly speed: number }> {
  const limit = usableTotal(total)
  if (limit === 0) return []
  const factor = Number.isFinite(speed) && speed > 1 ? speed : 1
  const plan: Array<Span & { speed: number }> = []
  let cursor = 0
  for (const silence of mergeSpans(clampSpans(silences, limit))) {
    if (silence.start - cursor > EPSILON) plan.push({ start: cursor, end: silence.start, speed: 1 })
    plan.push({ start: silence.start, end: silence.end, speed: factor })
    cursor = Math.max(cursor, silence.end)
  }
  if (limit - cursor > EPSILON) plan.push({ start: cursor, end: limit, speed: 1 })
  return plan
}

/** concat 清单：路径统一为正斜杠并转义单引号，兼容 Windows 盘符。 */
function concatList(paths: readonly string[]): string {
  return paths.map(path => `file '${path.split('\\').join('/').replace(/'/g, "'\\''")}'`).join('\n') + '\n'
}

/**
 * 剪出一段并按统一参数重编码；`speed` > 1 时同时加速画面与声音。
 * @param run - 本次运行上下文。
 * @param input - 源文件、区间、倍速、目标路径与日志名。
 */
async function encodeSpan(run: ToolRun, input: {
  source: string
  span: Span
  speed: number
  target: string
  label: string
}): Promise<void> {
  const length = Math.max(0.05, input.span.end - input.span.start)
  const args = [
    '-y',
    '-ss', input.span.start.toFixed(3),
    '-t', length.toFixed(3),
    '-i', input.source,
  ]
  if (input.speed > 1.0001) {
    args.push(
      '-vf', `setpts=(PTS-STARTPTS)/${input.speed.toFixed(4)}`,
      '-af', `asetpts=PTS-STARTPTS,${atempoFactors(input.speed).map(value => `atempo=${value}`).join(',')}`,
    )
  }
  args.push(...ENCODE_ARGS, '-avoid_negative_ts', 'make_zero', input.target)
  await run.ffmpeg(args, input.label)
}

interface VideoSettings {
  readonly index: number
  readonly count: number
  readonly mode: Mode
  readonly silenceDb: number
  readonly minSilenceSec: number
  readonly paddingSec: number
  readonly speedFactor: number
  readonly stamp: string
}

/**
 * 处理一个视频：探测 → silencedetect → 解析 → 按模式剪除 / 加速 / 标记。
 * @param run - 本次运行上下文。
 * @param video - 上传的视频。
 * @param settings - 本次提交的字段取值。
 * @returns 该视频的结果行。
 */
async function processVideo(run: ToolRun, video: UploadedInput, settings: VideoSettings): Promise<Record<string, unknown>> {
  const info = await run.probeStrict(video.relative)
  const total = info.durationSec
  const source = run.absolute(video.relative)
  const capture = await run.ffmpegCapture([
    '-hide_banner', '-nostats',
    '-i', source,
    '-vn',
    '-af', `silencedetect=noise=${settings.silenceDb}dB:d=${settings.minSilenceSec}`,
    '-f', 'null', '-',
  ], `检测静音：${video.name}`)
  if (capture.code !== 0) {
    const detail = (capture.stderr || capture.stdout).trim().slice(-400)
    throw new Error(`静音检测失败：${video.name} 可能没有音轨或文件已损坏。请换用带声音的视频；若所有视频都失败，请到「应用设置 → 环境监测」修复 FFmpeg${detail ? `（ffmpeg：${detail}）` : ''}`)
  }
  const silences = parseSilencedetect(capture.stderr, total)
  const silenceDuration = silences.reduce((sum, span) => sum + (span.end - span.start), 0)
  if (silences.length === 0) {
    run.log(`未检测到静音：${video.name}`)
    return { video: video.name, mode: settings.mode, message: '未检测到静音', source_duration: round(total) }
  }
  const shrunk = shrinkSilence(silences, settings.paddingSec, total)

  if (settings.mode === 'mark') {
    const speech = keepSpans(total, shrunk)
    const speechDuration = speech.reduce((sum, span) => sum + (span.end - span.start), 0)
    return {
      video: video.name,
      mode: 'mark',
      message: `检测到 ${silences.length} 处静音`,
      source_duration: round(total),
      silence_segments: silences.length,
      silence_duration: round(silenceDuration),
      silence_ratio_percent: total > 0 ? round((silenceDuration / total) * 100, 1) : 0,
      speech_segments: speech.length,
      speech_duration: round(speechDuration),
      silences: silences.map(span => ({ start: round(span.start), end: round(span.end), duration: round(span.end - span.start) })),
      speech: speech.map(span => ({ start: round(span.start), end: round(span.end) })),
    }
  }

  if (shrunk.length === 0) {
    run.log(`静音都短于两侧缓冲，没有可剪除的区间：${video.name}`)
    return {
      video: video.name,
      mode: settings.mode,
      message: '静音段都短于两侧缓冲，没有可剪除的区间；可减小「两侧缓冲」后重试',
      source_duration: round(total),
      silence_segments: silences.length,
    }
  }

  const plan = settings.mode === 'speed-up'
    ? speedPlan(total, shrunk, settings.speedFactor)
    : keepSpans(total, shrunk).map(span => ({ ...span, speed: 1 }))
  if (plan.length === 0) {
    throw new Error(`剪除后没有剩余内容：${video.name} 全程都低于静音阈值。请把「静音阈值」调低（如 -45 dB）或缩短「最短静音」后重试`)
  }
  const outputDuration = plan.reduce((sum, item) => sum + (item.end - item.start) / item.speed, 0)
  if (outputDuration < 0.2) {
    throw new Error(`剪除后成片过短：${video.name} 只剩 ${outputDuration.toFixed(2)} 秒。请把「静音阈值」调低或缩短「最短静音」后重试`)
  }

  const final = await run.asset(`silence-cut-${settings.stamp}-${settings.index}.mp4`)
  const parts: string[] = []
  for (const [partIndex, item] of plan.entries()) {
    run.log(`第 ${settings.index + 1}/${settings.count} 个视频：第 ${partIndex + 1}/${plan.length} 段（${item.start.toFixed(2)}–${item.end.toFixed(2)} 秒${item.speed > 1 ? `，${item.speed}x` : ''}）`)
    const direct = plan.length === 1
    const target = direct ? final.path : (await run.asset(`silence-cut-part-${settings.stamp}-${settings.index}-${partIndex}.mp4`)).path
    await encodeSpan(run, {
      source,
      span: item,
      speed: item.speed,
      target,
      label: `剪辑第 ${partIndex + 1}/${plan.length} 段`,
    })
    parts.push(target)
  }
  if (parts.length > 1) {
    const list = await run.save(`silence-cut-${settings.stamp}-${settings.index}.txt`, Buffer.from(concatList(parts), 'utf8'))
    await run.ffmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', list.path, '-c', 'copy', '-movflags', '+faststart', final.path], '拼接剪除后的视频')
  }

  const output = await run.probe(final.relative)
  return {
    video: video.name,
    mode: settings.mode,
    message: settings.mode === 'speed-up' ? `静音段已加速 ${settings.speedFactor}x` : `已剪除 ${silences.length} 处静音`,
    source_duration: round(total),
    output_duration: round(output.durationSec > 0 ? output.durationSec : outputDuration),
    silence_segments: silences.length,
    silence_duration: round(silenceDuration),
    time_saved_percent: total > 0 ? round(((total - outputDuration) / total) * 100, 1) : 0,
    segments: plan.length,
    video_url: final.url,
    video_relative: final.relative,
  }
}

async function runSilenceCut(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const settings = {
    mode: oneOf(input.mode, MODES, 'remove'),
    silenceDb: clampNumber(input.silenceDb, -35, -60, -10),
    minSilenceSec: clampNumber(input.minSilenceSec, 0.5, 0.2, 10),
    paddingSec: clampNumber(input.paddingSec, 0.1, 0, 1),
    speedFactor: clampNumber(input.speedFactor, 2.5, 1.5, 8),
    stamp: Date.now().toString(36),
  }
  const results: Array<Record<string, unknown>> = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `处理第 ${index + 1}/${videos.length} 个视频`)
    results.push(await processVideo(run, video, { ...settings, index, count: videos.length }))
  }
  run.progress(videos.length, videos.length, '完成')
  return { mode: settings.mode, count: results.length, results }
}

/** 静音剪除：silencedetect 检测后按区间删除、加速或仅标记静音。 */
export const silenceCutExecutor: ToolExecutor = {
  fields: [
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 10,
      label: { zh: '视频', en: 'Videos' },
      hint: { zh: '支持批量；逐条检测静音并处理。', en: 'Batch supported; each video is analysed and processed.' },
    },
    {
      key: 'mode',
      type: 'select',
      defaultValue: 'remove',
      label: { zh: '处理方式', en: 'Mode' },
      hint: { zh: '删除：直接剪掉静音；加速：静音段快进；标记：只输出静音区间。', en: 'Remove cuts silence, speed-up fast-forwards it, mark only reports it.' },
      options: [
        { value: 'remove', label: { zh: '删除静音', en: 'Remove' } },
        { value: 'speed-up', label: { zh: '加速静音', en: 'Speed up' } },
        { value: 'mark', label: { zh: '仅标记', en: 'Mark only' } },
      ],
    },
    {
      key: 'silenceDb',
      type: 'number',
      defaultValue: -35,
      min: -60,
      max: -10,
      step: 1,
      label: { zh: '静音阈值（dB）', en: 'Silence floor (dB)' },
      hint: { zh: '低于该音量算静音；值越低越严格，底噪大时上调。', en: 'Levels below this count as silence; lower is stricter, raise it for noisy audio.' },
    },
    {
      key: 'minSilenceSec',
      type: 'number',
      defaultValue: 0.5,
      min: 0.2,
      max: 10,
      step: 0.1,
      label: { zh: '最短静音（秒）', en: 'Min silence (s)' },
      hint: { zh: '短于该值的停顿不处理，避免剪碎正常换气。', en: 'Shorter pauses are left alone so breathing is not chopped.' },
    },
    {
      key: 'paddingSec',
      type: 'number',
      defaultValue: 0.1,
      min: 0,
      max: 1,
      step: 0.05,
      label: { zh: '两侧缓冲（秒）', en: 'Padding (s)' },
      hint: { zh: '静音两侧保留给语音的余量，防止剪掉字头字尾。', en: 'Speech kept on each side of a silence so words are not clipped.' },
    },
    {
      key: 'speedFactor',
      type: 'number',
      defaultValue: 2.5,
      min: 1.5,
      max: 8,
      step: 0.5,
      when: { key: 'mode', equals: 'speed-up' },
      label: { zh: '加速倍速', en: 'Speed factor' },
      hint: { zh: '静音段快进的倍数；超过 2 倍会自动拆成多级 atempo。', en: 'How fast silent parts play; above 2x is split into an atempo chain.' },
    },
  ],
  run: runSilenceCut,
}
