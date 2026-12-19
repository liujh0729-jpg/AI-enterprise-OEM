/**
 * FFmpeg 编辑适配器：把常用剪辑动作规划成经过校验的 ffmpeg 参数，再按需执行。
 *
 * 设计取自 CLI-Anything（Apache-2.0，HKUDS）的媒体 harness 约定：先规划、可预演、
 * 再执行；拼接前必须保证每段编码参数一致（编码、尺寸、帧率、像素格式、时间基），
 * 否则 ffmpeg 会悄悄截断输出。所有参数以数组传递，不经过 shell。
 *
 * @module harness/adapters/ffmpeg
 */
import { finiteNumber, insideRoot, nonEmptyString, oneOf } from '../validate.js'
import { HarnessError } from '../output.js'
import { ffmpeg, ffprobeJson } from '../../reverse/process.js'

/** 一次规划的产物：参数、输出路径与提示。 */
export interface PlannedCommand {
  readonly args: readonly string[]
  readonly outputPath: string
  /** 不致命但要知道的问题（例如拼接段编码不一致）。 */
  readonly warnings: readonly string[]
}

/** 允许的视频编码（白名单，防止把任意参数塞进命令行）。 */
export const VIDEO_CODECS = ['libx264', 'libx265', 'h264_nvenc', 'hevc_nvenc', 'libvpx-vp9', 'prores_ks'] as const
/** 允许的音频编码。 */
export const AUDIO_CODECS = ['aac', 'libmp3lame', 'libopus', 'pcm_s16le'] as const

/** 规划参数：路径都已由调用方给出根目录，用于防逃逸。 */
export interface PlanOptions {
  /** 输出路径必须落在这个根目录内。 */
  readonly root: string
}

/** 一段待拼接的素材。 */
export interface ConcatSegment {
  readonly path: string
  /** 起始与结束（秒）；省略表示整段。 */
  readonly start?: number
  readonly end?: number
}

/** 转码参数。 */
export interface TranscodeOptions {
  readonly input: string
  readonly outputPath: string
  readonly videoCodec?: typeof VIDEO_CODECS[number]
  readonly audioCodec?: typeof AUDIO_CODECS[number]
  readonly crf?: number
  readonly preset?: string
  readonly audioBitrate?: string
}

/** 绝对路径（含盘符或前导分隔符）一律拒绝：所有输入输出都相对项目根。 */
function relativePath (value: unknown, field: string): string {
  const path = nonEmptyString(value, field, { maxLength: 1_024 }).replace(/\\/g, '/')
  if (/^([A-Za-z]:|\/)/.test(path)) throw new HarnessError('invalid-input', `${field}: 必须是相对路径（relative path），收到 ${path}`)
  return path
}

/** 把相对路径解析到根目录并防逃逸。 */
function resolveIn (root: string, relative: string, field: string): string {
  return insideRoot(relative, root, field)
}

/**
 * 时间区间：起止都是有限秒数，结束必须晚于开始。
 * @param start - 起始秒。
 * @param end - 结束秒（可选，省略表示到片尾）。
 * @returns 规范化后的区间。
 */
export function timeRange (start: unknown, end: unknown): { start: number; end?: number } {
  const from = finiteNumber(start, 'start', { min: 0 })
  if (end === undefined || end === null || end === '') return { start: from }
  const to = finiteNumber(end, 'end', { min: 0 })
  if (to <= from) throw new HarnessError('invalid-input', `end（${String(to)}s）必须晚于 start（${String(from)}s）`)
  return { start: from, end: to }
}

/**
 * 规划一次裁剪（精确到帧边界的重编码裁剪）。
 * @param options - 输入输出与区间。
 * @param root - 项目根目录（路径防逃逸）。
 */
export function buildTrimPlan (
  options: { readonly input: string; readonly outputPath: string; readonly start: unknown; readonly end?: unknown },
  root: string,
): PlannedCommand {
  const input = resolveIn(root, relativePath(options.input, 'input'), 'input')
  const output = resolveIn(root, relativePath(options.outputPath, 'outputPath'), 'outputPath')
  const { start, end } = timeRange(options.start, options.end)
  const args = [
    '-y', '-ss', start.toFixed(3), '-i', input,
    ...end === undefined ? [] : ['-t', (end - start).toFixed(3)],
    // 重编码而不是 -c copy：copy 只能在关键帧处切开，裁剪点会漂移。
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart',
    output,
  ]
  return { args, outputPath: output, warnings: [] }
}

/**
 * 规划一次拼接：统一重编码每一段，再按顺序接成一条。
 * @param options - 段列表与输出。
 * @param root - 项目根目录。
 * @returns 参数（filter_complex concat）、输出与提示（段编码不一致等）。
 */
export function buildConcatPlan (
  options: { readonly segments: readonly ConcatSegment[]; readonly outputPath: string },
  root: string,
): PlannedCommand {
  const segments = options.segments
  if (!Array.isArray(segments) || segments.length === 0) throw new HarnessError('invalid-input', 'segments: 至少要有一段（at least one segment）')
  const output = resolveIn(root, relativePath(options.outputPath, 'outputPath'), 'outputPath')
  const warnings: string[] = []
  const inputs: string[] = []
  const filters: string[] = []
  segments.forEach((segment, index) => {
    const path = resolveIn(root, relativePath(segment.path, `segments[${index}].path`), `segments[${index}].path`)
    inputs.push('-i', path)
    const range = segment.start === undefined ? undefined : timeRange(segment.start, segment.end)
    const trim = range === undefined
      ? ''
      : `trim=start=${range.start.toFixed(3)}${range.end === undefined ? '' : `:end=${range.end.toFixed(3)}`},setpts=PTS-STARTPTS,`
    filters.push(`[${String(index)}:v]${trim}scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p[v${String(index)}]`)
    filters.push(`[${String(index)}:a]${trim === '' ? '' : trim.replace('setpts=PTS-STARTPTS,', 'asetpts=PTS-STARTPTS,')}aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${String(index)}]`)
  })
  if (segments.length > 1) warnings.push(`${String(segments.length)} 段会被统一重编码为 1280×720 / 30fps / yuv420p / 48kHz 立体声后再拼接，避免参数不一致导致输出被截断`)
  const pairs = segments.map((_, index) => `[v${String(index)}][a${String(index)}]`).join('')
  filters.push(`${pairs}concat=n=${String(segments.length)}:v=1:a=1[vout][aout]`)
  const args = [
    '-y', ...inputs,
    '-filter_complex', filters.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    output,
  ]
  return { args, outputPath: output, warnings }
}

/**
 * 规划一次转码。
 * @param options - 输入输出、编码与质量。
 * @param root - 项目根目录。
 */
export function buildTranscodePlan (options: TranscodeOptions, root: string): PlannedCommand {
  const input = resolveIn(root, relativePath(options.input, 'input'), 'input')
  const output = resolveIn(root, relativePath(options.outputPath, 'outputPath'), 'outputPath')
  const videoCodec = options.videoCodec === undefined ? 'libx264' : oneOf(options.videoCodec, VIDEO_CODECS, 'videoCodec')
  const audioCodec = options.audioCodec === undefined ? 'aac' : oneOf(options.audioCodec, AUDIO_CODECS, 'audioCodec')
  const crf = options.crf === undefined ? 20 : finiteNumber(options.crf, 'crf', { min: 0, max: 51 })
  const preset = options.preset === undefined ? 'veryfast' : oneOf(options.preset, ['ultrafast', 'veryfast', 'fast', 'medium', 'slow'], 'preset')
  const audioBitrate = options.audioBitrate === undefined ? '192k' : nonEmptyString(options.audioBitrate, 'audioBitrate', { pattern: /^\d{2,4}k$/, patternHint: '形如 192k' })
  const args = [
    '-y', '-i', input,
    '-c:v', videoCodec, '-preset', preset, '-crf', String(crf),
    '-c:a', audioCodec, '-b:a', audioBitrate,
    '-movflags', '+faststart',
    output,
  ]
  return { args, outputPath: output, warnings: [] }
}

/**
 * 规划一次音频提取。
 * @param options - 输入输出与格式。
 * @param root - 项目根目录。
 */
export function buildExtractAudioPlan (options: { readonly input: string; readonly outputPath: string }, root: string): PlannedCommand {
  const input = resolveIn(root, relativePath(options.input, 'input'), 'input')
  const output = resolveIn(root, relativePath(options.outputPath, 'outputPath'), 'outputPath')
  const ext = output.split('.').pop()?.toLowerCase() ?? ''
  const codec = ext === 'mp3' ? ['-c:a', 'libmp3lame', '-q:a', '2'] : ext === 'wav' ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '192k']
  return { args: ['-y', '-i', input, '-vn', ...codec, output], outputPath: output, warnings: [] }
}

/**
 * 规划一次缩略图提取。
 * @param options - 输入、时刻、宽度与输出。
 * @param root - 项目根目录。
 */
export function buildThumbnailPlan (
  options: { readonly input: string; readonly outputPath: string; readonly at: unknown; readonly width?: unknown },
  root: string,
): PlannedCommand {
  const input = resolveIn(root, relativePath(options.input, 'input'), 'input')
  const output = resolveIn(root, relativePath(options.outputPath, 'outputPath'), 'outputPath')
  const at = finiteNumber(options.at, 'at', { min: 0 })
  const width = options.width === undefined ? 640 : finiteNumber(options.width, 'width', { min: 16, max: 4_096 })
  return {
    args: ['-y', '-ss', at.toFixed(3), '-i', input, '-frames:v', '1', '-vf', `scale=${String(Math.round(width))}:-2`, '-q:v', '3', output],
    outputPath: output,
    warnings: [],
  }
}

/** 剪辑决策表里的一段。 */
export interface EdlClip {
  readonly source: string
  readonly in: number
  readonly out: number
  readonly track?: number
}

/**
 * 校验剪辑决策表：每段区间有效、源文件存在、同一轨道不重叠。
 * @param clips - 段落。
 * @param exists - 判断源文件是否存在的回调（测试可注入）。
 * @returns 问题列表（空表示通过）。
 */
export function validateEdl (clips: readonly EdlClip[], exists: (path: string) => boolean): string[] {
  const problems: string[] = []
  const byTrack = new Map<number, Array<{ in: number; out: number; source: string }>>()
  clips.forEach((clip, index) => {
    const range = (() => {
      try { return timeRange(clip.in, clip.out) } catch (error) { problems.push(`第 ${String(index + 1)} 段：${error instanceof Error ? error.message : String(error)}`); return undefined }
    })()
    if (!exists(clip.source)) problems.push(`第 ${String(index + 1)} 段：源文件不存在 ${clip.source}`)
    if (range?.end === undefined) return
    const track = clip.track ?? 0
    const list = byTrack.get(track) ?? []
    for (const other of list) {
      if (range.start < other.out && other.in < range.end) problems.push(`第 ${String(index + 1)} 段（${clip.source}）与 ${other.source} 在轨道 ${String(track)} 上重叠`)
    }
    list.push({ in: range.start, out: range.end, source: clip.source })
    byTrack.set(track, list)
  })
  return problems
}

/** 一条剪辑决策表规划成拼接参数：按轨道顺序压平成段。 */
export function buildEdlPlan (clips: readonly EdlClip[], output: string, root: string): PlannedCommand {
  const ordered = [...clips].sort((left, right) => (left.track ?? 0) - (right.track ?? 0) || left.in - right.in)
  const segments = ordered.map(clip => ({ path: clip.source, start: clip.in, end: clip.out }))
  return buildConcatPlan({ segments, outputPath: output }, root)
}

/**
 * 探测一个媒体文件（时长、视频流、音频流）。
 * @param file - 绝对路径。
 */
export async function probeMedia (file: string): Promise<{
  duration: number
  video?: { codec: string; width: number; height: number; fps: number }
  audio?: { codec: string; sampleRate: number }
}> {
  const data = await ffprobeJson<{
    format?: { duration?: string }
    streams?: Array<{
      codec_type?: string
      codec_name?: string
      width?: number
      height?: number
      r_frame_rate?: string
      sample_rate?: string
    }>
  }>(file, ['-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate'])
  const video = data.streams?.find(stream => stream.codec_type === 'video')
  const audio = data.streams?.find(stream => stream.codec_type === 'audio')
  const fraction = (text: string | undefined): number => {
    const [num, den] = (text ?? '').split('/')
    const value = Number(num) / Number(den || '1')
    return Number.isFinite(value) ? value : 0
  }
  return {
    duration: Number(data.format?.duration) || 0,
    ...video === undefined ? {} : { video: { codec: video.codec_name ?? '', width: video.width ?? 0, height: video.height ?? 0, fps: fraction(video.r_frame_rate) } },
    ...audio === undefined ? {} : { audio: { codec: audio.codec_name ?? '', sampleRate: Number(audio.sample_rate) || 0 } },
  }
}

/**
 * 执行一条已规划的命令。
 * @param plan - 规划产物。
 * @param options - 取消信号。
 */
export async function executePlan (plan: PlannedCommand, options: { readonly signal?: AbortSignal } = {}): Promise<{ outputPath: string }> {
  await ffmpeg([...plan.args], options.signal === undefined ? {} : { signal: options.signal })
  return { outputPath: plan.outputPath }
}
