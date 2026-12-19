/**
 * 渲染/导出设置的纯函数：分辨率预设、编码与封装组合、码率推荐、
 * 文件名模板展开与帧范围校验。
 *
 * 组件只负责收集输入；所有换算与钳制都在这里完成，便于单测。
 */

import type {
  StageContainer,
  StageExportFormat,
  StageExportSettings,
  StageRenderSettings,
  StageResolution,
  StageResolutionPreset,
  StageVideoCodec,
  StageWhiteModelLevel,
} from '../../../contract/stage.ts'

/* ── 分辨率预设 ─────────────────────────────────────────────── */

/** 一档分辨率预设。`custom` 时以用户输入的宽高为准。 */
export interface ResolutionPreset {
  readonly preset: StageResolutionPreset
  readonly label: string
  readonly width: number
  readonly height: number
}

const P720: ResolutionPreset = { preset: '1280x720', label: '720p · 1280×720', width: 1280, height: 720 }
const P1080: ResolutionPreset = { preset: '1920x1080', label: '1080p · 1920×1080', width: 1920, height: 1080 }
const P1440: ResolutionPreset = { preset: '2560x1440', label: '1440p · 2560×1440', width: 2560, height: 1440 }
const P4K: ResolutionPreset = { preset: '3840x2160', label: '4K · 3840×2160', width: 3840, height: 2160 }
const PORTRAIT: ResolutionPreset = { preset: '1080x1920', label: '竖屏 · 1080×1920', width: 1080, height: 1920 }
const CUSTOM: ResolutionPreset = { preset: 'custom', label: '自定义', width: 1920, height: 1080 }

/** 分辨率预设表：720p / 1080p / 1440p / 4K / 竖屏 / 自定义。 */
export const RESOLUTION_PRESETS: readonly ResolutionPreset[] = [P720, P1080, P1440, P4K, PORTRAIT, CUSTOM]

/** 自定义宽高的可输入区间（像素）。 */
export const RESOLUTION_RANGE = { min: 16, max: 7680 } as const

/** 按预设 id 取预设；未知 id 回退 1080p。 */
export function resolutionPreset(preset: StageResolutionPreset): ResolutionPreset {
  return RESOLUTION_PRESETS.find(item => item.preset === preset) ?? P1080
}

/** 把一个宽高钳制到合法像素区间并取整。 */
function pixel(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(RESOLUTION_RANGE.max, Math.max(RESOLUTION_RANGE.min, Math.round(value)))
}

/**
 * 解析最终分辨率。
 * @param preset 预设 id；`custom` 时以 width/height 为准。
 * @param width 自定义宽度（缺省 1920）。
 * @param height 自定义高度（缺省 1080）。
 */
export function resolveResolution(preset: StageResolutionPreset, width?: number, height?: number): StageResolution {
  const base = resolutionPreset(preset)
  if (preset !== 'custom') return { preset, width: base.width, height: base.height }
  return { preset, width: pixel(width, base.width), height: pixel(height, base.height) }
}

/* ── 编码与封装 ─────────────────────────────────────────────── */

/** 全部编码（顺序即下拉顺序）。 */
export const CODECS: readonly StageVideoCodec[] = ['h264', 'h265', 'vp9', 'av1', 'prores']

/** 全部封装。 */
export const CONTAINERS: readonly StageContainer[] = ['mp4', 'webm', 'mov']

/** 编码的中文名。 */
export const CODEC_LABELS: Readonly<Record<StageVideoCodec, string>> = {
  h264: 'H.264',
  h265: 'H.265 (HEVC)',
  vp9: 'VP9',
  av1: 'AV1',
  prores: 'ProRes',
}

/** 封装的中文名。 */
export const CONTAINER_LABELS: Readonly<Record<StageContainer, string>> = {
  mp4: 'MP4',
  webm: 'WebM',
  mov: 'MOV',
}

/** 编码 → 合法封装，第一个是推荐封装。 */
const CONTAINERS_BY_CODEC: Readonly<Record<StageVideoCodec, readonly StageContainer[]>> = {
  h264: ['mp4', 'mov'],
  h265: ['mp4', 'mov'],
  vp9: ['webm'],
  av1: ['mp4', 'webm'],
  prores: ['mov'],
}

/** 该编码可用的封装（第一个是推荐）。 */
export function containerOptionsFor(codec: StageVideoCodec): readonly StageContainer[] {
  return CONTAINERS_BY_CODEC[codec]
}

/** 编码与封装是否合法组合（如 h265 只进 mp4/mov，vp9 只进 webm）。 */
export function isCodecContainerValid(codec: StageVideoCodec, container: StageContainer): boolean {
  return CONTAINERS_BY_CODEC[codec].includes(container)
}

/** 该编码的推荐封装（如 vp9 → webm、h265 → mp4）。 */
export function suggestContainer(codec: StageVideoCodec): StageContainer {
  return CONTAINERS_BY_CODEC[codec][0] ?? 'mp4'
}

/* ── 码率推荐 ──────────────────────────────────────────────── */

/** 码率推荐系数：每像素每帧的比特数（经验值，偏保守的高质量）。 */
const BITS_PER_PIXEL_FRAME = 0.12

/** 码率上下限（kbps），与契约 normalize 一致。 */
export const BITRATE_RANGE = { min: 500, max: 200000 } as const

/**
 * 按分辨率与帧率推荐码率（kbps），取整到 500 并钳制到合法区间。
 * @param resolution 输出分辨率。
 * @param fps 帧率（非法值按 30）。
 */
export function recommendedBitrateKbps(
  resolution: { readonly width: number; readonly height: number },
  fps: number,
): number {
  const width = Math.max(1, Math.round(resolution.width))
  const height = Math.max(1, Math.round(resolution.height))
  const rate = Math.max(1, Number.isFinite(fps) ? fps : 30)
  const raw = (width * height * rate * BITS_PER_PIXEL_FRAME) / 1000
  const rounded = Math.round(raw / 500) * 500
  return Math.min(BITRATE_RANGE.max, Math.max(BITRATE_RANGE.min, rounded))
}

/** 码率显示：≥1000 kbps 时换算成 Mbps。 */
export function formatBitrate(kbps: number): string {
  const value = Math.max(0, Math.round(kbps))
  return value >= 1000 ? `${(value / 1000).toFixed(1)} Mbps` : `${value} kbps`
}

/** 帧数换算成时长（秒，保留一位小数）；帧率非法时按 30。 */
export function framesToSeconds(frames: number, fps: number): number {
  const rate = fps > 0 ? fps : 30
  return Math.round((Math.max(0, frames) / rate) * 10) / 10
}

/* ── 文件名模板 ────────────────────────────────────────────── */

/** 模板里认识的占位符。 */
export const FILE_NAME_TOKENS = [
  'title', 'shot', 'date', 'stageId', 'frame', 'fps', 'width', 'height', 'codec', 'container', 'ext',
] as const

export type FileNameToken = (typeof FILE_NAME_TOKENS)[number]

/** 占位符取值；缺省或展开后为空的占位符原样保留。 */
export type FileNameValues = Partial<Record<FileNameToken, string | number>>

/** 文件名里不允许的字符（按 Windows 最严：\ / : * ? " < > |）。 */
const ILLEGAL_FILE_CHARS = /[\\/:*?"<>|]/gu

/** 清洗一段取值，避免模板展开后产生非法文件名。 */
export function sanitizeFileSegment(value: string): string {
  return value.replace(ILLEGAL_FILE_CHARS, '_').trim()
}

/**
 * 展开文件名模板：`{title}-{shot}-{date}` → `片名-001-20260101`。
 * 未知占位符与没有取值的占位符保持原样，便于用户看出缺什么。
 */
export function expandFileNamePattern(pattern: string, values: FileNameValues): string {
  return pattern.replace(/\{(\w+)\}/gu, (match, name: string) => {
    const token = FILE_NAME_TOKENS.find(item => item === name)
    if (token === undefined) return match
    const value = values[token]
    if (value === undefined) return match
    const text = sanitizeFileSegment(String(value))
    return text === '' ? match : text
  })
}

/* ── 帧范围 ────────────────────────────────────────────────── */

/** 帧范围的校验结果。 */
export interface FrameRangeResult {
  /** 钳制后的起始帧（含）。 */
  readonly start: number
  /** 钳制后的结束帧（含）。 */
  readonly end: number
  /** start < end，即至少一帧。 */
  readonly valid: boolean
  /** 输入是否被钳制到时间轴范围。 */
  readonly clamped: boolean
}

/** 把帧号钳制到 [0, total] 的整数。 */
function frameOf(value: number, total: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(total, Math.max(0, Math.round(value)))
}

/**
 * 校验帧范围：start < end，并钳制到时间轴长度。
 * @param start 起始帧（含）。
 * @param end 结束帧（含）。
 * @param timelineFrames 时间轴总帧数。
 */
export function validateFrameRange(start: number, end: number, timelineFrames: number): FrameRangeResult {
  const total = Math.max(1, Math.round(Number.isFinite(timelineFrames) ? timelineFrames : 1))
  const rawStart = Number.isFinite(start) ? Math.round(start) : 0
  const rawEnd = Number.isFinite(end) ? Math.round(end) : total
  const clampedStart = frameOf(rawStart, total)
  const clampedEnd = frameOf(rawEnd, total)
  return {
    start: clampedStart,
    end: clampedEnd,
    valid: clampedStart < clampedEnd,
    clamped: clampedStart !== rawStart || clampedEnd !== rawEnd,
  }
}

/* ── 选项表 ────────────────────────────────────────────────── */

/** 白模档位（可多选）的中文名。 */
export const WHITE_MODEL_LEVELS: readonly { readonly value: StageWhiteModelLevel; readonly label: string }[] = [
  { value: 'basic', label: '基础代理' },
  { value: 'detail', label: '细节' },
  { value: 'texture', label: '纹理' },
  { value: 'rig', label: '绑定' },
]

/** 导出产物的中文名。 */
export const EXPORT_FORMATS: readonly { readonly value: StageExportFormat; readonly label: string }[] = [
  { value: 'video', label: '视频' },
  { value: 'png-sequence', label: 'PNG 序列' },
  { value: 'glb', label: 'GLB 模型' },
  { value: 'blend', label: 'Blender 工程' },
  { value: 'json', label: 'JSON 数据' },
]

/** 封装对应的扩展名（文件名模板的 `{ext}`）。 */
export function fileExtension(container: StageContainer): string {
  return container
}

/* ── 对话框草稿：渲染与导出共用一组字段 ────────────────────── */

/**
 * 「导出设置」对话框里正在编辑的全部字段。
 *
 * 渲染设置与导出设置的重名字段（分辨率、帧率、编码、封装、帧范围、
 * 文件名、输出目录）只编辑一次，确认时同时写入两份设置；导出只额外
 * 拥有产物格式 `formats`，渲染只额外拥有码率、白模档位与附带开关。
 */
export interface ExportDraft {
  readonly preset: StageResolutionPreset
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly codec: StageVideoCodec
  readonly container: StageContainer
  readonly bitrateKbps: number
  readonly frameStart: number
  readonly frameEnd: number
  readonly whiteModelLevels: readonly StageWhiteModelLevel[]
  readonly includeBlendProject: boolean
  readonly includePrompt: boolean
  readonly includeSourceModel: boolean
  readonly fileNamePattern: string
  readonly outputDir: string
  readonly formats: readonly StageExportFormat[]
}

/** 确认后同时交给渲染与导出的两份设置。 */
export interface ExportDraftSettings {
  readonly render: StageRenderSettings
  readonly exportSettings: StageExportSettings
}

/** 帧率合法区间，与契约一致。 */
export const FPS_RANGE = { min: 1, max: 240 } as const

/** 从已有设置生成草稿；重名字段以渲染设置为准。 */
export function draftFromSettings(render: StageRenderSettings, exportSettings: StageExportSettings): ExportDraft {
  return {
    preset: render.resolution.preset,
    width: render.resolution.width,
    height: render.resolution.height,
    fps: render.fps,
    codec: render.codec,
    container: render.container,
    bitrateKbps: render.bitrateKbps,
    frameStart: render.frameStart,
    frameEnd: render.frameEnd,
    whiteModelLevels: [...render.whiteModelLevels],
    includeBlendProject: render.includeBlendProject,
    includePrompt: render.includePrompt,
    includeSourceModel: render.includeSourceModel,
    fileNamePattern: render.fileNamePattern,
    outputDir: render.outputDir,
    formats: [...exportSettings.formats],
  }
}

/** 把草稿收成合法设置：分辨率解析、帧率/码率钳制、编码封装纠偏、帧范围校验。 */
export function draftToSettings(draft: ExportDraft, timelineFrames: number): ExportDraftSettings {
  const resolution = resolveResolution(draft.preset, draft.width, draft.height)
  const container = isCodecContainerValid(draft.codec, draft.container) ? draft.container : suggestContainer(draft.codec)
  const range = validateFrameRange(draft.frameStart, draft.frameEnd, timelineFrames)
  const fps = Math.min(FPS_RANGE.max, Math.max(FPS_RANGE.min, Math.round((Number.isFinite(draft.fps) ? draft.fps : 30) * 1000) / 1000))
  const bitrateKbps = Math.min(BITRATE_RANGE.max, Math.max(BITRATE_RANGE.min, Math.round(draft.bitrateKbps)))
  const whiteModelLevels = [...new Set(draft.whiteModelLevels)]
  const shared = {
    resolution,
    fps,
    codec: draft.codec,
    container,
    frameStart: range.start,
    frameEnd: range.end,
    fileNamePattern: draft.fileNamePattern,
    outputDir: draft.outputDir,
  }
  return {
    render: {
      ...shared,
      bitrateKbps,
      whiteModelLevels,
      includeBlendProject: draft.includeBlendProject,
      includePrompt: draft.includePrompt,
      includeSourceModel: draft.includeSourceModel,
    },
    exportSettings: { ...shared, formats: [...new Set(draft.formats)] },
  }
}
