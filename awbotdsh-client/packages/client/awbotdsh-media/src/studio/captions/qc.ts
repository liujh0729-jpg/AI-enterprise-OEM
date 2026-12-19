/**
 * 字幕质量检查（纯函数）。
 *
 * 参考 OpenReel `captions/caption-qc.ts` 的问题模型重写为我们的领域类型：
 * 只依赖 cue 列表，不读文件、不渲染。检查项：
 * - 阅读速度：每秒字符数（CPS）与每分钟词数（WPM）超限；
 * - 版面：每行字符数、行数超限；
 * - 时长：过短、过长；
 * - 间隙：两条 cue 之间过短的间隙（可能闪烁）与重叠。
 *
 * 所有阈值都有默认值，调用方可按平台（如抖音 9:16 竖屏）覆盖。
 */

/** 一条待检查的字幕。 */
export interface CaptionCue {
  /** 稳定 id；问题条目靠它定位。 */
  readonly id: string
  /** 入点（秒）。 */
  readonly startSec: number
  /** 出点（秒）。 */
  readonly endSec: number
  /** 文本，可含换行。 */
  readonly text: string
}

export type CaptionIssueKind = 'cps' | 'wpm' | 'line-length' | 'line-count' | 'min-duration' | 'max-duration' | 'min-gap' | 'overlap' | 'empty'

export interface CaptionIssue {
  readonly cueId: string
  readonly kind: CaptionIssueKind
  /** 实际值（超限时）或 0（结构问题）。 */
  readonly value: number
  /** 阈值；结构问题为 0。 */
  readonly limit: number
  /** 可读的中文提示。 */
  readonly message: string
}

export interface CaptionQcOptions {
  /** 每秒字符上限（含空格）。默认 17。 */
  readonly maxCps?: number
  /** 每分钟词数上限。默认 180。 */
  readonly maxWpm?: number
  /** 每行字符上限。默认 42。 */
  readonly maxCharsPerLine?: number
  /** 每条最大行数。默认 2。 */
  readonly maxLines?: number
  /** 最短时长（秒）。默认 20 帧 @ 24fps ≈ 0.833。 */
  readonly minDuration?: number
  /** 最长时长（秒）。默认 7。 */
  readonly maxDuration?: number
  /** 最短间隙（秒）；小于它但不重叠时提示。默认 2 帧 @ 24fps ≈ 0.083。 */
  readonly minGap?: number
}

const DEFAULTS: Required<CaptionQcOptions> = {
  maxCps: 17,
  maxWpm: 180,
  maxCharsPerLine: 42,
  maxLines: 2,
  minDuration: 20 / 24,
  maxDuration: 7,
  minGap: 2 / 24,
}

/** 词数：中文按字计，拉丁文本按空白分词。 */
export function wordCount(text: string): number {
  const cjk = text.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/gu)?.length ?? 0
  const latin = text.replace(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/gu, ' ').trim().split(/\s+/u).filter(Boolean).length
  return cjk + latin
}

const linesOf = (text: string): string[] => text.split(/\r?\n/u)

/**
 * 检查一组字幕。
 *
 * 返回按入点顺序排列的问题列表；空列表表示全部通过。
 * @param cues - 字幕列表（不必已排序）。
 * @param options - 阈值覆盖。
 */
export function checkCaptions(cues: readonly CaptionCue[], options: CaptionQcOptions = {}): CaptionIssue[] {
  const limits = { ...DEFAULTS, ...options }
  const issues: CaptionIssue[] = []
  const push = (cue: CaptionCue, kind: CaptionIssueKind, value: number, limit: number, message: string): void => {
    issues.push({ cueId: cue.id, kind, value: Math.round(value * 100) / 100, limit, message })
  }
  const sorted = [...cues].sort((left, right) => left.startSec - right.startSec)
  for (const [index, cue] of sorted.entries()) {
    const text = cue.text.trim()
    if (!text) {
      push(cue, 'empty', 0, 0, '字幕内容为空')
      continue
    }
    const duration = Math.max(0, cue.endSec - cue.startSec)
    const lines = linesOf(text)
    const chars = text.replace(/\r?\n/gu, '').length
    if (duration > 0) {
      const cps = chars / duration
      if (cps > limits.maxCps) push(cue, 'cps', cps, limits.maxCps, `阅读速度过快：${cps.toFixed(1)} 字/秒（上限 ${limits.maxCps}）`)
      const wpm = (wordCount(text) / duration) * 60
      if (wpm > limits.maxWpm) push(cue, 'wpm', wpm, limits.maxWpm, `语速过快：${Math.round(wpm)} 词/分（上限 ${limits.maxWpm}）`)
    }
    const longest = Math.max(...lines.map(line => line.length))
    if (longest > limits.maxCharsPerLine) push(cue, 'line-length', longest, limits.maxCharsPerLine, `单行过长：${longest} 字（上限 ${limits.maxCharsPerLine}）`)
    if (lines.length > limits.maxLines) push(cue, 'line-count', lines.length, limits.maxLines, `行数过多：${lines.length} 行（上限 ${limits.maxLines}）`)
    if (duration < limits.minDuration) push(cue, 'min-duration', duration, limits.minDuration, `时长过短：${duration.toFixed(2)} 秒（下限 ${limits.minDuration.toFixed(2)}）`)
    if (duration > limits.maxDuration) push(cue, 'max-duration', duration, limits.maxDuration, `时长过长：${duration.toFixed(2)} 秒（上限 ${limits.maxDuration}）`)
    const next = sorted[index + 1]
    if (next) {
      const gap = next.startSec - cue.endSec
      if (gap < 0) push(cue, 'overlap', -gap, 0, `与下一条重叠 ${(-gap).toFixed(2)} 秒`)
      else if (gap < limits.minGap) push(cue, 'min-gap', gap, limits.minGap, `与下一条间隙过短：${gap.toFixed(2)} 秒（下限 ${limits.minGap.toFixed(2)}）`)
    }
  }
  return issues
}

/** 问题按 cue 归组，供界面按行展开。 */
export function groupIssues(issues: readonly CaptionIssue[]): Map<string, CaptionIssue[]> {
  const grouped = new Map<string, CaptionIssue[]>()
  for (const issue of issues) {
    const list = grouped.get(issue.cueId) ?? []
    list.push(issue)
    grouped.set(issue.cueId, list)
  }
  return grouped
}
