/**
 * 配方 → 剪辑草稿计划：把配方里的镜头表变成一条可预览、可确认的 EDL，
 * 用户确认后再按需把素材片段加进本地剪辑项目（非破坏：先生成计划，不直接改草稿）。
 *
 * EDL 是纯数据（每行：序号、起止、时长、来源），导出为 CSV 供其它工具使用；
 * 落到剪辑项目时复用 AIPDDCut 的 addClip，一次一段、逐段报告。
 *
 * @module reverse/edl-draft
 */
import type { Recipe } from './contract.js'

/** 一条剪辑决策：时间线位置与对应的素材。 */
export interface EdlEntry {
  /** 序号，从 1 开始。 */
  readonly index: number
  /** 时间线上的开始（毫秒）。 */
  readonly startMs: number
  /** 时间线上的结束（毫秒）。 */
  readonly endMs: number
  /** 片段时长（毫秒）。 */
  readonly durationMs: number
  /** 素材绝对路径；配方只有时间时为空串。 */
  readonly source: string
  /** 从素材开头裁掉多少毫秒。 */
  readonly trimStartMs: number
  /** 备注（镜头或节拍说明）。 */
  readonly note: string
}

/** 生成 EDL 的选项。 */
export interface EdlOptions {
  /** 素材列表：与镜头一一对应；少于镜头数时后面的镜头没有素材。 */
  readonly sources?: readonly string[]
  /** 是否按镜头的原始相对时间保留间隙；默认连续排列。 */
  readonly keepGaps?: boolean
}

/**
 * 把配方镜头表转成 EDL。
 * @param recipe - 配方（时长与镜头起止）。
 * @param options - 素材与排列方式。
 * @returns 逐条剪辑决策，时间从 0 开始、单位毫秒。
 */
export function recipeToEdl (recipe: Recipe, options: EdlOptions = {}): EdlEntry[] {
  const entries: EdlEntry[] = []
  let cursor = 0
  recipe.shots.forEach((shot, index) => {
    const start = Math.max(0, Math.round(shot.start * 1000))
    const end = Math.max(start, Math.round(shot.end * 1000))
    const duration = end - start
    if (duration <= 0) return
    const timelineStart = options.keepGaps === true ? start : cursor
    entries.push({
      index: entries.length + 1,
      startMs: timelineStart,
      endMs: timelineStart + duration,
      durationMs: duration,
      source: options.sources?.[index] ?? '',
      trimStartMs: 0,
      note: `镜头 ${String(index + 1)}（参考 ${(shot.start).toFixed(2)}–${(shot.end).toFixed(2)}s）`,
    })
    cursor = timelineStart + duration
  })
  return entries
}

/**
 * 导出 EDL 为 CSV（无表头，与剪辑器一致的列：start,end,duration,source,trim,note）。
 * @param entries - EDL。
 * @returns CSV 文本。
 */
export function edlCsv (entries: readonly EdlEntry[]): string {
  const cell = (value: string | number): string => {
    const text = String(value)
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  return entries.map(entry => [entry.startMs / 1000, entry.endMs / 1000, entry.durationMs / 1000, entry.source, entry.trimStartMs / 1000, entry.note].map(cell).join(',')).join('\n') + '\n'
}

/** EDL 的校验问题。 */
export function validateEdl (entries: readonly EdlEntry[]): string[] {
  const problems: string[] = []
  if (entries.length === 0) problems.push('EDL 为空：配方没有可用镜头')
  entries.forEach((entry, index) => {
    if (entry.endMs <= entry.startMs) problems.push(`第 ${String(index + 1)} 条时长不为正`)
    const previous = entries[index - 1]
    if (previous !== undefined && entry.startMs < previous.endMs) problems.push(`第 ${String(index + 1)} 条与前一条在时间线上重叠`)
    if (entry.source === '') problems.push(`第 ${String(index + 1)} 条没有素材（只做时间规划时正常）`)
  })
  return problems
}

/** 一段要加入剪辑项目的素材。 */
export interface EdlClipInput {
  readonly path: string
  readonly startMs: number
  readonly durationMs: number
  readonly trimStartMs: number
}

/**
 * 把 EDL 里带素材的条目转成 addClip 的输入。
 * @param entries - EDL。
 * @returns 可直接逐条提交的片段列表（没有素材的条目被跳过）。
 */
export function edlClipInputs (entries: readonly EdlEntry[]): EdlClipInput[] {
  return entries
    .filter(entry => entry.source !== '')
    .map(entry => ({ path: entry.source, startMs: entry.startMs, durationMs: entry.durationMs, trimStartMs: entry.trimStartMs }))
}
