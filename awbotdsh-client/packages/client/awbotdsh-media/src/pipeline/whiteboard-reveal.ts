/**
 * SRT 驱动的白板分区揭示（熔炼自 aipdd-srt-whiteboard-animation）。
 *
 * 核心编排思想：
 * - 按字幕叙事把画面分成区域，每个区域有 `startMs` 与时长；
 * - 区域串行作画：下一区域从上一区域结束处开始（可加呼吸间隔）；
 * - 每个区域的允许掩码 = 自己的矩形 - 后续区域 - 保护区，保证后续区域不提前露线；
 * - 区域内 ink → color 两段（权重 2:1）。
 * 这里是纯函数：只计算时序与掩码，渲染由现有白板画面负责。
 */

/** 一个字幕条。 */
export interface SubtitleCue {
  readonly index: number
  readonly startMs: number
  readonly endMs: number
  readonly text: string
}

/** 一个可绘制区域（原图像素坐标，整数）。 */
export interface RevealRegion {
  readonly id: string
  readonly label: string
  /** 该区域对应的字幕文本。 */
  readonly subtitle: string
  /** 叙事顺序，从 1 起连续。 */
  readonly sequence: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** 需要避让的保护区（例如交叠的主体）。 */
  readonly protectedRegions: readonly { readonly x: number; readonly y: number; readonly width: number; readonly height: number }[]
}

/** 一个区域排好后的时序。 */
export interface RevealTiming {
  readonly id: string
  readonly startMs: number
  readonly durationMs: number
  /** 起笔段时长（ink）。 */
  readonly inkMs: number
  /** 添彩段时长（color）。 */
  readonly colorMs: number
}

/**
 * 把 SRT 解析成带毫秒时间的字幕条。
 * 时间戳解析复用本文件的 `timeToMs`，块切分沿用 `subtitle-align` 的既有 parseSrt 形态。
 * @param text - SRT 内容。
 */
export function parseSrtCues(text: string): SubtitleCue[] {
  const blocks = text.replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n').trim().split(/\n{2,}/u)
  const cues: SubtitleCue[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    const timingIndex = lines.findIndex(line => line.includes('-->'))
    if (timingIndex < 0) continue
    const [from = '', to = ''] = (lines[timingIndex] ?? '').split('-->').map(part => part.trim())
    const startMs = timeToMs(from)
    const endMs = timeToMs(to)
    if (startMs === null || endMs === null || endMs <= startMs) continue
    const body = lines.slice(timingIndex + 1).join(' ').trim()
    if (!body) continue
    cues.push({ index: cues.length + 1, startMs, endMs, text: body })
  }
  return cues
}

/** `HH:MM:SS,mmm` → 毫秒；非法返回 null。 */
export function timeToMs(stamp: string): number | null {
  const match = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/u.exec(stamp)
  if (!match) return null
  const [, hh = '0', mm = '0', ss = '0', ms = '0'] = match
  return ((Number(hh) * 60 + Number(mm)) * 60 + Number(ss)) * 1000 + Number(ms.padEnd(3, '0'))
}

/** 一幕：一组字幕条与总时长。 */
export interface SceneGroup {
  readonly sceneIndex: number
  readonly startMs: number
  readonly endMs: number
  readonly sceneDurationMs: number
  readonly cues: readonly SubtitleCue[]
}

/**
 * 按目标跨度把字幕分幕（默认 25–35 秒/幕，在句末处切）。
 * @param cues - 字幕条。
 * @param options - 目标/最小/最大秒数。
 */
export function groupScenes(
  cues: readonly SubtitleCue[],
  options: { targetSec?: number; minSec?: number; maxSec?: number } = {},
): SceneGroup[] {
  const target = (options.targetSec ?? 30) * 1000
  const min = (options.minSec ?? 25) * 1000
  const max = (options.maxSec ?? 35) * 1000
  const groups: SubtitleCue[][] = []
  let current: SubtitleCue[] = []
  for (const cue of cues) {
    const start = current[0]?.startMs ?? cue.startMs
    const span = cue.endMs - start
    if (current.length > 0 && (span > max || (span > target && cue.startMs - start >= min))) {
      groups.push(current)
      current = []
    }
    current.push(cue)
  }
  if (current.length > 0) groups.push(current)
  return groups.map((group, index) => {
    const startMs = group[0]?.startMs ?? 0
    const endMs = group.at(-1)?.endMs ?? startMs
    return { sceneIndex: index, startMs, endMs, sceneDurationMs: endMs - startMs, cues: group }
  })
}

/**
 * 区域串行排时序：按 sequence 依次作画，每段 2:1 分 ink/color，可加呼吸间隔。
 * 总时长不够时按比例压缩，而不是让后段消失。
 * @param regions - 区域（顺序无关，按 sequence 排序）。
 * @param sceneDurationMs - 本幕总时长（来自字幕跨度）。
 * @param options - 呼吸间隔与收尾停留。
 * @returns 每区域时序；末尾保证至少停留 `holdMs`。
 */
export function sequenceReveals(
  regions: readonly RevealRegion[],
  sceneDurationMs: number,
  options: { breathMs?: number; holdMs?: number } = {},
): { timings: RevealTiming[]; holdMs: number } {
  const breath = Math.max(0, options.breathMs ?? 150)
  const hold = Math.max(0, options.holdMs ?? 500)
  const ordered = [...regions].sort((left, right) => left.sequence - right.sequence)
  if (ordered.length === 0) return { timings: [], holdMs: Math.max(0, sceneDurationMs) }
  const usable = Math.max(ordered.length * 300, sceneDurationMs - hold - breath * (ordered.length - 1))
  // 权重：区域越大画得越久，但每段至少 300ms。非有限/非正的尺寸按 1 处理，避免 NaN 污染时间轴。
  const weights = ordered.map(region => {
    const area = region.width * region.height
    return Number.isFinite(area) && area > 0 ? Math.max(1, Math.sqrt(area)) : 1
  })
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0)
  const timings: RevealTiming[] = []
  let cursor = 0
  ordered.forEach((region, index) => {
    const durationMs = Math.max(300, Math.round((weights[index] ?? 1) / weightSum * usable))
    const inkMs = Math.round(durationMs * (2 / 3))
    timings.push({ id: region.id, startMs: cursor, durationMs, inkMs, colorMs: durationMs - inkMs })
    cursor += durationMs + breath
  })
  const tail = Math.max(0, sceneDurationMs - (cursor - breath))
  return { timings, holdMs: tail }
}

/** 矩形。 */
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/**
 * 计算一个区域的允许掩码：自身矩形扣除后续区域与保护区。
 * 用矩形列表表达（渲染器按顺序做 destination-out），不做像素级布尔运算。
 * @param region - 当前区域。
 * @param later - 后续区域（sequence 更大）。
 * @returns 允许区域与需要扣掉的矩形。
 */
export function allowedMask(region: RevealRegion, later: readonly RevealRegion[]): { allow: Rect; subtract: Rect[] } {
  const allow: Rect = { x: region.x, y: region.y, width: region.width, height: region.height }
  const subtract = [
    ...later.map(item => ({ x: item.x, y: item.y, width: item.width, height: item.height })),
    ...region.protectedRegions,
  ].filter(rect => overlaps(allow, rect))
  return { allow, subtract }
}

/** 两个矩形是否相交。 */
export function overlaps(left: Rect, right: Rect): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height
}

/**
 * 校验区域：整数像素坐标、在画布内、sequence 从 1 起连续。
 * @param regions - 区域。
 * @param canvas - 画布尺寸（必须等于原图像素尺寸）。
 */
export function validateRegions(regions: readonly RevealRegion[], canvas: { width: number; height: number }): string[] {
  const problems: string[] = []
  const sequences = regions.map(region => region.sequence).sort((a, b) => a - b)
  sequences.forEach((value, index) => { if (value !== index + 1) problems.push(`sequence 应从 1 起连续：第 ${index + 1} 个是 ${value}`) })
  for (const region of regions) {
    const where = `区域 ${region.id || region.label}`
    if (![region.x, region.y, region.width, region.height].every(Number.isInteger)) problems.push(`${where}：坐标必须是整数像素`)
    if (region.width <= 0 || region.height <= 0) problems.push(`${where}：尺寸必须为正`)
    if (region.x < 0 || region.y < 0 || region.x + region.width > canvas.width || region.y + region.height > canvas.height) problems.push(`${where}：超出画布`)
  }
  return problems
}
