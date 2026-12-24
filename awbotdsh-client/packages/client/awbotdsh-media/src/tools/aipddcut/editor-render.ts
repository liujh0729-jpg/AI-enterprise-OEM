/**
 * 剪辑文档的真实导出渲染：把 EditorDocumentRecord 渲染成 MP4 / WAV / FCPXML 文件。
 *
 * 只做「纯文件输出」：不安装剪映草稿。排版沿用导出弹窗的设置语义——
 * 输出尺寸（分辨率 × 画幅）、编码、质量（CRF）、是否含音频、响度、入出点范围；
 * 时间线上的视频/图片轨道按位置缩放叠加，文字片段用 drawtext 烧录，音频片段按音量/淡入淡出/均衡器/响度统一混合。
 *
 * 所有 ffmpeg 参数都通过数组传递、不经过 shell；文字与路径参数按 ffmpeg 转义规则处理，
 * 避免 Windows 盘符冒号、引号与特殊字符破坏滤镜图。
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { escapeFilterQuoted, quoteFilterPath } from '../../media/filter-escape.js'
import { editorRoot, type EditorClipRecord, type EditorDocumentRecord, type EditorTrackRecord } from './editor-persist.js'
import { toFcpXml, type NleTimeline } from './nle-export.js'
import { ffmpegCommand } from './process.js'

/** 导出格式：视频 / 音频 / 时间线工程。 */
export type RenderFormat = 'mp4' | 'wav' | 'fcpxml'
/** 编码：H.264 / HEVC。 */
export type RenderCodec = 'h264' | 'hevc'
/** 质量档位：高质量 / 网页小体积。 */
export type RenderQuality = 'high' | 'web'

/** 渲染选项（由导出弹窗的设置转换而来）。 */
export interface RenderOptions {
  readonly format?: RenderFormat
  /** 输出画布尺寸；缺省用文档尺寸。 */
  readonly width?: number
  readonly height?: number
  readonly codec?: RenderCodec
  readonly quality?: RenderQuality
  readonly includeAudio?: boolean
  /** 响度统一目标：'none' 关闭，'-14' / '-16' / '-23' 为 LUFS。 */
  readonly loudness?: string
  /** 只导出时间线入出点范围（文档没有入出点时为整条时间线）。 */
  readonly rangeOnly?: boolean
  /** 输出文件路径（含文件名）；不传时写到当前文档的导出目录。 */
  readonly outputPath?: string
  /** 输出文件名（不含扩展名）；缺省用文档名。 */
  readonly name?: string
  /** 取消信号。 */
  readonly signal?: AbortSignal
}

/** 渲染结果。 */
export interface RenderResult {
  readonly format: RenderFormat
  readonly outputPath: string
  readonly width: number
  readonly height: number
  readonly durationUs: number
  readonly warnings: readonly string[]
}

/** 编码器名与质量档位 → CRF（质量越高数值越小）。 */
const QUALITY_CRF: Readonly<Record<RenderQuality, number>> = { high: 18, web: 26 }
/** 音频采样率（与 WAV 导出估算统一）。 */
const AUDIO_RATE = 48000
/** 输出画布边长的允许范围（与 editor-persist 的 exportCanvasSize 一致）。 */
const MIN_CANVAS_SIZE = 16
const MAX_CANVAS_SIZE = 7680

/**
 * 导出画布边长：优先用给出的尺寸，必须是 16..7680 的有限数字并四舍五入；
 * 缺失、非法或越界时回退到文档尺寸（与 exportEditorDraft 的 exportCanvasSize 同一口径）。
 */
function canvasSize(value: number | undefined, fallback: number): number {
  const safeFallback = Number.isFinite(fallback) && fallback > 0
    ? Math.min(MAX_CANVAS_SIZE, Math.max(MIN_CANVAS_SIZE, Math.round(fallback)))
    : 1920
  if (typeof value !== 'number' || !Number.isFinite(value)) return safeFallback
  if (value < MIN_CANVAS_SIZE || value > MAX_CANVAS_SIZE) return safeFallback
  return Math.round(value)
}

/** 一组字体的粗体与常规候选路径。 */
interface FontSet {
  readonly bold: readonly string[]
  readonly regular: readonly string[]
}

/** 各平台常见的中文字体候选：粗体优先，其次常规体。 */
const FONT_CANDIDATES: Readonly<Record<string, FontSet>> = {
  win32: {
    bold: ['C:/Windows/Fonts/msyhbd.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/arialbd.ttf'],
    regular: ['C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/simsun.ttc', 'C:/Windows/Fonts/arial.ttf'],
  },
  darwin: {
    bold: ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Medium.ttc', '/Library/Fonts/Arial Bold.ttf'],
    regular: ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Light.ttc', '/Library/Fonts/Arial.ttf'],
  },
  linux: {
    bold: ['/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
    regular: ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'],
  },
}

/** 选本机存在的中文字体文件（优先支持中文的字体）；找不到返回空串，交给 ffmpeg 默认字体。 */
export function pickFontFile(bold: boolean): string {
  const set = FONT_CANDIDATES[process.platform] ?? { bold: [], regular: [] }
  const list = bold ? [...set.bold, ...set.regular] : set.regular
  for (const file of list) {
    if (existsSync(file)) return file
  }
  return ''
}
/** 单条 ffmpeg 命令的超时（1 小时）。 */
const FFMPEG_TIMEOUT_MS = 60 * 60_000
/** 找不到 ffmpeg / ffprobe 时的统一提示（与仓库其它工具同一口径）。 */
const FFMPEG_MISSING_MESSAGE = '未找到 ffmpeg：请到「应用设置 → 环境监测」一键安装 FFmpeg，或在创作设置里填写 FFmpeg 路径后重启客户端'

/** ffmpeg 执行参数：有取消信号时透传，超时统一 1 小时。 */
function ffmpegRunOptions(signal: AbortSignal | undefined): { timeoutMs: number; signal?: AbortSignal } {
  return signal === undefined ? { timeoutMs: FFMPEG_TIMEOUT_MS } : { signal, timeoutMs: FFMPEG_TIMEOUT_MS }
}

/** ffprobe 可执行文件：优先与已配置的 ffmpeg 同目录，否则用 PATH 里的 ffprobe。 */
function ffprobeCommand(): string {
  const ffmpegPath = ffmpegCommand()
  if (ffmpegPath === 'ffmpeg') return 'ffprobe'
  const dir = dirname(ffmpegPath)
  return join(dir, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
}

/**
 * 运行 ffmpeg，非零退出即失败；可传取消信号与超时。
 * 与 reverse/process 的 ffmpeg 同一行为，但命令来自 `ffmpegCommand()`，遵循用户配置的 FFMPEG_PATH。
 */
function runFfmpeg(args: readonly string[], options: { timeoutMs: number; signal?: AbortSignal }): Promise<void> {
  return new Promise((resolve, reject) => {
    const command = ffmpegCommand()
    const { signal, timeoutMs } = options
    if (signal?.aborted === true) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('任务已取消'))
      return
    }
    const child = spawn(command, ['-hide_banner', '-nostdin', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${command} 执行超时（${Math.round(timeoutMs / 1000)} 秒）`))
    }, timeoutMs)
    const abort = (): void => {
      child.kill('SIGKILL')
      reject(signal?.reason instanceof Error ? signal.reason : new Error('任务已取消'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.once('error', (error) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(FFMPEG_MISSING_MESSAGE))
        return
      }
      reject(new Error(`${command} 启动失败：${error.message}`))
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (code === 0) { resolve(); return }
      reject(new Error(`ffmpeg 失败：${(stderr || stdout).trim().slice(-600)}`))
    })
  })
}

/** 运行 ffprobe 并解析 JSON（命令取 ffprobeCommand）。 */
function runFfprobeJson<T>(file: string, args: readonly string[], options: { signal?: AbortSignal } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const command = ffprobeCommand()
    const { signal } = options
    if (signal?.aborted === true) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('任务已取消'))
      return
    }
    const child = spawn(command, ['-v', 'error', ...args, '-of', 'json', file], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${command} 执行超时`)) }, 60_000)
    const abort = (): void => { child.kill('SIGKILL'); reject(new Error('任务已取消')) }
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.once('error', (error) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(FFMPEG_MISSING_MESSAGE))
        return
      }
      reject(new Error(`${command} 启动失败：${error.message}`))
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (code !== 0) { reject(new Error(`ffprobe 失败：${stderr.trim().slice(-400)}`)); return }
      try {
        resolve(JSON.parse(stdout) as T)
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  })
}

/** 时间区间（微秒）。 */
interface UsRange {
  readonly startUs: number
  readonly endUs: number
}

/** 媒体探测结果。 */
interface ProbeInfo {
  readonly hasVideo: boolean
  readonly hasAudio: boolean
  readonly durationSec: number
  readonly width: number
  readonly height: number
}

/** 时间线总时长（微秒）。 */
function timelineDurationUs(doc: EditorDocumentRecord): number {
  let max = 0
  for (const clip of doc.clips) {
    const end = clip.startUs + Math.max(0, clip.durationUs)
    if (end > max) max = end
  }
  return max
}

/** 有效导出区间（微秒）：开启 rangeOnly 且有合法入出点时取区间，否则整条时间线。 */
export function exportRange(doc: EditorDocumentRecord, rangeOnly: boolean): UsRange {
  const total = timelineDurationUs(doc)
  const inUs = Number(doc.inUs)
  const outUs = Number(doc.outUs)
  const hasRange = Number.isFinite(inUs) && Number.isFinite(outUs) && inUs >= 0 && outUs > inUs
  if (rangeOnly && hasRange) return { startUs: Math.min(inUs, total), endUs: Math.min(outUs, total) }
  return { startUs: 0, endUs: total }
}

/** 微秒 → ffmpeg 秒数字符串。 */
function sec(us: number): string {
  return (Math.max(0, us) / 1_000_000).toFixed(6)
}

/** 音量 → 线性增益（负值/非法按静音 0 处理，上限 4 倍）。 */
function gain(volume: number): number {
  if (!Number.isFinite(volume) || volume <= 0) return 0
  return Math.min(4, volume)
}

/** 有限数字或回退值。 */
function finite(value: unknown, fallback: number): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

/** 视频调色滤镜（曝光 → brightness、对比度、饱和度）。 */
export function gradeFilters(clip: EditorClipRecord): string[] {
  const exposure = finite(clip.exposure, 0)
  const contrast = finite(clip.contrast, 0)
  const saturation = finite(clip.saturation, 0)
  const eq: string[] = []
  if (exposure !== 0) eq.push(`brightness=${(exposure * 0.15).toFixed(4)}`)
  if (contrast !== 0) eq.push(`contrast=${(1 + contrast / 100).toFixed(4)}`)
  if (saturation !== 0) eq.push(`saturation=${(1 + saturation / 100).toFixed(4)}`)
  return eq.length > 0 ? [`eq=${eq.join(':')}`] : []
}

/** 音频滤镜：音量、淡入淡出、三段均衡器、低切。 */
export function audioFilters(clip: EditorClipRecord, baseUs: number): string[] {
  const filters: string[] = []
  const volume = gain(clip.volume)
  if (volume !== 1) filters.push(`volume=${volume.toFixed(4)}`)
  const fadeIn = finite(clip.fadeInUs, 0)
  const fadeOut = finite(clip.fadeOutUs, 0)
  const localStartUs = Math.max(0, clip.startUs - baseUs)
  if (fadeIn > 0) filters.push(`afade=t=in:st=${sec(localStartUs)}:d=${sec(fadeIn)}`)
  if (fadeOut > 0) {
    filters.push(`afade=t=out:st=${sec(Math.max(0, localStartUs + clip.durationUs - fadeOut))}:d=${sec(fadeOut)}`)
  }
  const bass = finite(clip.eqBass, 0)
  const mid = finite(clip.eqMid, 0)
  const treble = finite(clip.eqTreble, 0)
  if (bass !== 0 || mid !== 0 || treble !== 0) {
    filters.push(
      `equalizer=f=120:t=q:w=1:g=${bass.toFixed(2)}`,
      `equalizer=f=1000:t=q:w=1:g=${mid.toFixed(2)}`,
      `equalizer=f=8000:t=q:w=1:g=${treble.toFixed(2)}`,
    )
  }
  if (clip.eqCutRumble === true) filters.push('highpass=f=80')
  return filters
}

/** 响度统一滤镜：'none' 或非法值返回空串；否则单遍 loudnorm。 */
export function loudnessFilter(loudness: string | undefined): string {
  const value = loudness ?? 'none'
  if (!/^-\d+(\.\d+)?$/.test(value)) return ''
  return `loudnorm=I=${value}:TP=-1.5:LRA=11`
}

/**
 * ffmpeg filtergraph 里 `'…'` 引号内文本的转义（drawtext 的 text 等）。
 * 复用仓库统一的 `escapeFilterQuoted`：反斜杠统一成 `/`、转义 `:` `[` `]`、单引号按 `'\''` 闭合重开；
 * 换行替换为空格，保证滤镜图不被截断。
 */
export function escapeFilterText(text: string): string {
  return escapeFilterQuoted(text.replace(/[\r\n]+/g, ' '))
}

/** 探测媒体文件是否有视频流/音频流与尺寸时长。 */
async function probe(path: string, signal: AbortSignal | undefined): Promise<ProbeInfo> {
  try {
    const data = await runFfprobeJson<{
      format?: { duration?: string }
      streams?: Array<{ codec_type?: string; width?: number; height?: number }>
    }>(path, ['-show_entries', 'format=duration:stream=codec_type,width,height'], signal === undefined ? {} : { signal })
    const video = data.streams?.find(stream => stream.codec_type === 'video')
    const audio = data.streams?.find(stream => stream.codec_type === 'audio')
    return {
      hasVideo: video !== undefined,
      hasAudio: audio !== undefined,
      durationSec: Number(data.format?.duration) || 0,
      width: video?.width ?? 0,
      height: video?.height ?? 0,
    }
  } catch (error) {
    // ffprobe 缺失不是素材问题，不能静默当成「无法解码」：直接把安装提示抛给用户。
    if (error instanceof Error && error.message === FFMPEG_MISSING_MESSAGE) throw error
    return { hasVideo: false, hasAudio: false, durationSec: 0, width: 0, height: 0 }
  }
}

/** 文字颜色 #rrggbb → ffmpeg 颜色（0xrrggbb）；非法值回退。 */
function ffColor(value: string | undefined, fallback: string): string {
  const raw = value ?? ''
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? '0x' + raw.slice(1) : fallback
}

/** 渲染产物的数据目录：`<aipddcut 根>/editor/exports/<documentId>`。 */
export function editorExportRoot(documentId: string): string {
  return join(editorRoot(), 'exports', documentId)
}

/** 清理导出文件名：去掉非法字符、路径片段与首部点号，最长 120 字，空串回退。 */
export function exportBaseName(name: string | undefined, fallback: string): string {
  const cleaned = (name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').replace(/^\.+/, '').trim()
  return cleaned.slice(0, 120) || fallback
}

/** 三种格式的扩展名。 */
function extensionOfFormat(format: RenderFormat): string {
  return format === 'mp4' ? '.mp4' : format === 'wav' ? '.wav' : '.fcpxml'
}

/** 输出文件的默认路径（落在当前文档的导出目录下）。 */
function defaultOutputPath(doc: EditorDocumentRecord, format: RenderFormat, name?: string): string {
  const base = exportBaseName(name, exportBaseName(doc.name, 'project'))
  return join(editorExportRoot(doc.id), base + extensionOfFormat(format))
}

/** 与最终文件同目录、同扩展名的临时输出路径（保留扩展名让 ffmpeg 识别封装格式）。 */
function temporaryOutputPath(output: string): string {
  const ext = extname(output)
  const base = output.slice(0, output.length - ext.length)
  return `${base}.${randomUUID().slice(0, 8)}.tmp${ext}`
}

/** 片段在导出区间内的起止（相对区间起点，微秒）与源内偏移。 */
export function clipSpan(clip: EditorClipRecord, range: UsRange): { sourceStartUs: number; localStartUs: number; durationUs: number } {
  const visibleStartUs = Math.max(clip.startUs, range.startUs)
  const visibleEndUs = Math.min(clip.startUs + Math.max(0, clip.durationUs), range.endUs)
  return {
    sourceStartUs: Math.max(0, clip.trimStartUs + (visibleStartUs - clip.startUs)),
    localStartUs: Math.max(0, visibleStartUs - range.startUs),
    durationUs: Math.max(0, visibleEndUs - visibleStartUs),
  }
}

/** 把剪辑文档转成 NLE 时间线（FCPXML 导出用）。 */
export function editorDocumentToTimeline(doc: EditorDocumentRecord): NleTimeline {
  const trackOrder = new Map(doc.tracks.map((track, index) => [track.id, index]))
  const sorted = [...doc.clips].sort((left, right) =>
    (trackOrder.get(left.trackId) ?? 0) - (trackOrder.get(right.trackId) ?? 0) || left.startUs - right.startUs)
  const usedTracks = doc.tracks.filter(track => sorted.some(clip => clip.trackId === track.id))
  return {
    id: doc.id,
    name: doc.name ?? doc.id,
    width: doc.width,
    height: doc.height,
    fps: doc.fps,
    tracks: usedTracks.map((track: EditorTrackRecord) => ({
      kind: track.kind,
      clips: sorted.filter(clip => clip.trackId === track.id).map(clip => ({
        start: clip.startUs / 1_000_000,
        end: (clip.startUs + Math.max(0, clip.durationUs)) / 1_000_000,
        ...(clip.path !== '' ? { source: clip.path } : {}),
        ...(clip.kind === 'text' ? { text: clip.text || clip.name } : {}),
      })),
    })),
  }
}

/** 按轨道可见性、时间范围筛选参与渲染的片段。 */
function visibleClips(doc: EditorDocumentRecord, range: UsRange): EditorClipRecord[] {
  const trackById = new Map(doc.tracks.map(track => [track.id, track]))
  return doc.clips.filter((clip) => {
    if (clip.durationUs <= 0) return false
    if (clip.startUs + clip.durationUs <= range.startUs || clip.startUs >= range.endUs) return false
    const track = trackById.get(clip.trackId)
    return track !== undefined && !track.hidden
  })
}

/**
 * 视频片段滤镜链：裁剪 → 缩放 → 定位/旋转 → 不透明 → 调色 → 延迟到时间线位置。
 * 延迟前用 `settb=1/1000000` 把时间基统一为微秒，`setpts=PTS+localStartUs` 即精确延迟。
 */
export function videoFilterChain(clip: EditorClipRecord, range: UsRange, width: number, height: number, fps: number): string {
  const span = clipSpan(clip, range)
  // scale 是百分比（默认 100，范围 1..1000），与预览层 `scale(clip.scale / 100)` 一致。
  const scalePercent = finite(clip.scale, 100) > 0 ? finite(clip.scale, 100) : 100
  const scale = scalePercent / 100
  const opacity = Math.min(1, Math.max(0, finite(clip.opacity, 1)))
  const rotation = finite(clip.rotation, 0)
  const filters: string[] = [
    `trim=start=${sec(span.sourceStartUs)}:duration=${sec(span.durationUs)}`,
    'setpts=PTS-STARTPTS',
  ]
  if (clip.kind === 'image') filters.push(`fps=${fps}`)
  filters.push(`scale=${width}:${height}:force_original_aspect_ratio=decrease`)
  if (scale !== 1) filters.push(`scale=iw*${scale.toFixed(4)}:ih*${scale.toFixed(4)}`)
  if (rotation !== 0) filters.push(`rotate=${rotation}*PI/180:ow=rotw(iw):oh=roth(ih):c=none`)
  filters.push('format=rgba', `colorchannelmixer=aa=${opacity.toFixed(4)}`)
  filters.push(...gradeFilters(clip))
  if (span.localStartUs > 0) filters.push('settb=1/1000000', `setpts=PTS+${Math.round(span.localStartUs)}`)
  return filters.join(',')
}

/** 渲染视频（MP4）：视频/图片轨道按坐标叠加，文字烧录，音频混音，可选响度统一。 */
async function renderMp4(
  doc: EditorDocumentRecord,
  options: RenderOptions,
  range: UsRange,
  warnings: string[],
): Promise<{ filePath: string }> {
  const width = canvasSize(options.width, doc.width)
  const height = canvasSize(options.height, doc.height)
  const fps = Math.max(1, Math.round(doc.fps || 30))
  const durationUs = Math.max(0, range.endUs - range.startUs)
  const includeAudio = options.includeAudio !== false
  const output = options.outputPath ?? defaultOutputPath(doc, 'mp4', options.name)
  const clips = visibleClips(doc, range)
  const videoClips = clips.filter(clip => (clip.kind === 'video' || clip.kind === 'image') && clip.path !== '')
  const textClips = clips.filter(clip => clip.kind === 'text' && (clip.text || clip.name))
  // 不导出音频时不再解码任何音频输入，避免白做滤镜与 I/O。
  const audioClips = includeAudio ? clips.filter(clip => clip.kind === 'audio' && clip.path !== '') : []
  if (videoClips.length === 0 && textClips.length === 0 && audioClips.length === 0) throw new Error('时间线里没有可导出的片段')

  const inputs: string[] = []
  const filters: string[] = []
  let inputIndex = 0

  // 基础画布：黑色背景
  inputs.push('-f', 'lavfi', '-t', sec(durationUs), '-i', `color=c=black:s=${width}x${height}:r=${fps}`)
  filters.push(`[${inputIndex}:v]format=rgba[vbase]`)
  inputIndex++

  // 视频/图片片段：每个输入做时间裁剪 + 缩放 + 定位，叠加到画布
  const videoEntries: Array<{ label: string; clip: EditorClipRecord }> = []
  for (const clip of videoClips) {
    const info = await probe(clip.path, options.signal)
    if (!info.hasVideo) {
      warnings.push(`片段「${clip.name}」无法解码画面，已跳过`)
      continue
    }
    const span = clipSpan(clip, range)
    if (span.durationUs <= 0) continue
    if (clip.kind === 'image') inputs.push('-loop', '1', '-t', sec(span.durationUs), '-i', clip.path)
    else inputs.push('-i', clip.path)
    const index = inputIndex++
    const label = `v${index}`
    filters.push(`[${index}:v]${videoFilterChain(clip, range, width, height, fps)}[${label}]`)
    videoEntries.push({ label, clip })
  }

  let composed = 'vbase'
  videoEntries.forEach((entry, index) => {
    const out = index === videoEntries.length - 1 ? 'vout0' : `vov${index + 1}`
    const posX = finite(entry.clip.positionX, 0)
    const posY = finite(entry.clip.positionY, 0)
    // positionX/Y 是相对画布中心的百分比（-100..100），换算成像素偏移。
    const x = posX === 0 ? '(W-w)/2' : `(W-w)/2+${Math.round(width * posX / 100)}`
    const y = posY === 0 ? '(H-h)/2' : `(H-h)/2+${Math.round(height * posY / 100)}`
    filters.push(`[${composed}][${entry.label}]overlay=x=${x}:y=${y}:eof_action=pass:shortest=0[${out}]`)
    composed = out
  })
  if (videoEntries.length === 0) {
    filters.push('[vbase]null[vout0]')
    composed = 'vout0'
  }

  // 文字片段：drawtext 烧录（颜色、字号、加粗、描边）
  let textCount = 0
  for (const clip of textClips) {
    const rawText = (clip.text || clip.name).replace(/[\r\n]+/g, ' ')
    if (rawText.trim() === '') continue
    const text = escapeFilterText(rawText)
    const span = clipSpan(clip, range)
    if (span.durationUs <= 0) continue
    const start = sec(span.localStartUs)
    const end = sec(span.localStartUs + span.durationUs)
    const fontSize = Math.max(10, Math.min(600, finite(clip.fontSize, 48)))
    const color = ffColor(clip.color, '0xFFFFFF')
    const outlineColor = ffColor(clip.outlineColor, '0x000000')
    const outlineWidth = Math.max(0, Math.min(40, finite(clip.outlineWidth, 0)))
    const fontFile = pickFontFile(clip.bold === true)
    const fontPart = fontFile === '' ? '' : `:fontfile=${quoteFilterPath(fontFile)}`
    const border = outlineWidth > 0 ? `:borderw=${Math.round(outlineWidth)}:bordercolor=${outlineColor}` : ''
    // enable 里的逗号在滤镜图里是参数分隔符，必须转义。
    const enable = `between(t\\,${start}\\,${end})`
    // expansion=none：文字按字面量渲染，不解析 %{...} 表达式。
    const draw = `drawtext=text='${text}':expansion=none:fontcolor=${color}:fontsize=${fontSize}` +
      `:x=(w-text_w)/2:y=h*0.8:enable='${enable}'${fontPart}${border}`
    filters.push(`[${composed}]${draw}[vt${textCount}]`)
    composed = `vt${textCount}`
    textCount++
  }
  filters.push(`[${composed}]format=yuv420p[vfinal]`)

  // 音频片段：每个输入做时间裁剪 + 音量/淡入淡出/均衡器，混音后统一响度
  const audioLabels: string[] = []
  for (const clip of audioClips) {
    const info = await probe(clip.path, options.signal)
    if (!info.hasAudio && !info.hasVideo) {
      warnings.push(`片段「${clip.name}」无法解码音频，已跳过`)
      continue
    }
    const span = clipSpan(clip, range)
    if (span.durationUs <= 0) continue
    inputs.push('-i', clip.path)
    const index = inputIndex++
    const delayMs = Math.round(span.localStartUs / 1000)
    const perClip: string[] = [
      `atrim=start=${sec(span.sourceStartUs)}:duration=${sec(span.durationUs)}`,
      'asetpts=PTS-STARTPTS',
      ...audioFilters(clip, range.startUs),
    ]
    if (delayMs > 0) perClip.push(`adelay=${delayMs}|${delayMs}`)
    const label = `a${index}`
    filters.push(`[${index}:a]${perClip.join(',')}[${label}]`)
    audioLabels.push(label)
  }
  const loud = loudnessFilter(options.loudness)
  if (audioLabels.length > 0) {
    const mixInputs = audioLabels.map(label => `[${label}]`).join('')
    if (audioLabels.length > 1) filters.push(`${mixInputs}amix=inputs=${audioLabels.length}:duration=longest:normalize=0[mixed]`)
    else filters.push(`${mixInputs}anull[mixed]`)
    filters.push(`[mixed]${loud === '' ? '' : loud + ','}aresample=${AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo[afinal]`)
  } else if (includeAudio) {
    // 没有音频片段：生成静音轨，保证输出带音轨
    inputs.push('-f', 'lavfi', '-t', sec(durationUs), '-i', `anullsrc=r=${AUDIO_RATE}:cl=stereo`)
    filters.push(`[${inputIndex}:a]${loud === '' ? '' : loud + ','}anull[afinal]`)
    inputIndex++
  }

  // 先写同目录临时文件再原子重命名，避免同名并发导出互相写坏，也不让半成品出现在最终路径。
  await mkdir(dirname(output), { recursive: true })
  const temp = temporaryOutputPath(output)
  const args: string[] = ['-y', ...inputs, '-filter_complex', filters.join(';'), '-map', '[vfinal]']
  if (audioLabels.length > 0 || includeAudio) args.push('-map', '[afinal]')
  args.push('-t', sec(durationUs), '-r', String(fps))
  const crf = QUALITY_CRF[options.quality === 'web' ? 'web' : 'high']
  if (options.codec === 'hevc') args.push('-c:v', 'libx265', '-crf', String(crf), '-preset', 'medium', '-tag:v', 'hvc1')
  else args.push('-c:v', 'libx264', '-crf', String(crf), '-preset', 'medium', '-pix_fmt', 'yuv420p')
  if (audioLabels.length > 0 || includeAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', String(AUDIO_RATE))
  else args.push('-an')
  args.push('-movflags', '+faststart', temp)
  const runOptions = ffmpegRunOptions(options.signal)
  try {
    try {
      await runFfmpeg(args, runOptions)
    } catch (error) {
      // 字体文件不可用时去掉 fontfile 参数再试一次
      if (textCount > 0) {
        const fallbackArgs = args.map(arg => arg.replace(/:fontfile='[^']*'/g, ''))
        if (fallbackArgs.join('\u0000') !== args.join('\u0000')) {
          await runFfmpeg(fallbackArgs, runOptions)
        } else {
          throw error
        }
      } else {
        throw error
      }
    }
    await rename(temp, output)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
  return { filePath: output }
}

/** 渲染音频（WAV，PCM 16 位 48kHz 立体声）：只混音频轨道，忽略视频轨的声音。 */
async function renderWav(
  doc: EditorDocumentRecord,
  options: RenderOptions,
  range: UsRange,
  warnings: string[],
): Promise<string> {
  const durationUs = Math.max(0, range.endUs - range.startUs)
  const output = options.outputPath ?? defaultOutputPath(doc, 'wav', options.name)
  const audioClips = visibleClips(doc, range).filter(clip => clip.kind === 'audio' && clip.path !== '')
  if (audioClips.length === 0) throw new Error('没有音频片段，无法导出 WAV')
  const args: string[] = []
  const filters: string[] = []
  const labels: string[] = []
  let index = 0
  for (const clip of audioClips) {
    const info = await probe(clip.path, options.signal)
    if (!info.hasAudio && !info.hasVideo) {
      warnings.push(`片段「${clip.name}」无法解码音频，已跳过`)
      continue
    }
    const span = clipSpan(clip, range)
    if (span.durationUs <= 0) continue
    args.push('-i', clip.path)
    const delayMs = Math.round(span.localStartUs / 1000)
    const perClip: string[] = [
      `atrim=start=${sec(span.sourceStartUs)}:duration=${sec(span.durationUs)}`,
      'asetpts=PTS-STARTPTS',
      ...audioFilters(clip, range.startUs),
    ]
    if (delayMs > 0) perClip.push(`adelay=${delayMs}|${delayMs}`)
    filters.push(`[${index}:a]${perClip.join(',')}[a${index}]`)
    labels.push(`a${index}`)
    index++
  }
  if (labels.length === 0) throw new Error('没有可解码的音频片段')
  const loud = loudnessFilter(options.loudness)
  const mix = labels.length > 1
    ? `${labels.map(label => `[${label}]`).join('')}amix=inputs=${labels.length}:duration=longest:normalize=0[mixed]`
    : `[${labels[0]}]anull[mixed]`
  filters.push(mix)
  filters.push(`[mixed]${loud === '' ? '' : loud + ','}aresample=${AUDIO_RATE},aformat=sample_fmts=s16:channel_layouts=stereo[afinal]`)
  await mkdir(dirname(output), { recursive: true })
  const temp = temporaryOutputPath(output)
  const finalArgs = [
    '-y', ...args, '-filter_complex', filters.join(';'), '-map', '[afinal]', '-t', sec(durationUs),
    '-c:a', 'pcm_s16le', '-ar', String(AUDIO_RATE), '-ac', '2', temp,
  ]
  try {
    await runFfmpeg(finalArgs, ffmpegRunOptions(options.signal))
    await rename(temp, output)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
  return output
}

/**
 * 按选项把剪辑文档渲染成真实文件。
 * @param doc - 已保存的剪辑文档。
 * @param options - 导出设置。
 * @returns 文件路径与输出信息。
 */
export async function renderEditorDocument(doc: EditorDocumentRecord, options: RenderOptions = {}): Promise<RenderResult> {
  const format: RenderFormat = options.format === 'wav' || options.format === 'fcpxml' ? options.format : 'mp4'
  const range = exportRange(doc, options.rangeOnly === true)
  const durationUs = Math.max(0, range.endUs - range.startUs)
  if (doc.clips.length === 0 || timelineDurationUs(doc) <= 0) throw new Error('时间线为空，先添加素材')
  if (durationUs <= 0) throw new Error('导出的时间范围为空')
  const width = canvasSize(options.width, doc.width)
  const height = canvasSize(options.height, doc.height)
  const warnings: string[] = []
  if (format === 'fcpxml') {
    const output = options.outputPath ?? defaultOutputPath(doc, 'fcpxml', options.name)
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, toFcpXml(editorDocumentToTimeline(doc)), 'utf8')
    return { format, outputPath: output, width, height, durationUs, warnings }
  }
  if (format === 'wav') {
    const output = await renderWav(doc, options, range, warnings)
    return { format, outputPath: output, width, height, durationUs, warnings }
  }
  const { filePath } = await renderMp4(doc, options, range, warnings)
  return { format, outputPath: filePath, width, height, durationUs, warnings }
}

/** 检查 ffmpeg 是否可用（环境监测的同一口径）。 */
export async function ffmpegAvailable(): Promise<boolean> {
  try {
    await runFfmpeg(['-version'], { timeoutMs: 10_000 })
    return true
  } catch {
    return false
  }
}

/** 文件扩展名。 */
export function renderExtension(format: RenderFormat): string {
  return extensionOfFormat(format)
}

/** 从路径取扩展名（小写）。 */
export function extensionOf(path: string): string {
  return extname(path).toLowerCase()
}
