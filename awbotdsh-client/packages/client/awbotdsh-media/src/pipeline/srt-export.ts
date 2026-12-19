/**
 * SRT 导出：按时间排序、裁切重叠相邻字幕、毫秒级进位安全的格式化。
 *
 * 移植自 lemo-opuscar（MIT，代码部分见其 LICENSE 第 4 条）core/render/srt.py。
 * 播放器对同时出现的两条字幕表现不一（叠字、闪烁或只显示一条），
 * 所以相邻 cue 重叠时把前一条的结束裁到后一条的开始。

/** 一条待导出的字幕。 */
export interface ExportCue {
  readonly start: number
  readonly end: number
  readonly text: string
}

/**
 * 秒 → SRT 时间码。先把整个值取整到毫秒再拆分，
 * 避免 1.9996 秒被拆成 `00:00:01,999` 而不是 `00:00:02,000`（丢进位）。
 * @param seconds - 秒，负数按 0。
 */
export function formatSrtTime(seconds: number): string {
  const ms = Math.round(Math.max(0, seconds) * 1000)
  const pad = (value: number, size = 2): string => String(Math.floor(value)).padStart(size, '0')
  return `${pad(ms / 3_600_000)}:${pad((ms / 60_000) % 60)}:${pad((ms / 1000) % 60)},${pad(ms % 1000, 3)}`
}

/**
 * 整理 cue：按开始时间排序，把与前一条重叠的起点裁掉。
 * 完全重叠（后一条开始不晚于前一条结束）时后一条会被压成零长度，此时丢弃它并返回警告。
 * @param cues - 原始 cue。
 * @returns 整理后的 cue 与警告文本。
 */
export function tidyCues(cues: readonly ExportCue[]): { cues: ExportCue[]; warnings: string[] } {
  const sorted = [...cues].sort((a, b) => a.start - b.start)
  const out: ExportCue[] = []
  const warnings: string[] = []
  for (const cue of sorted) {
    const previous = out[out.length - 1]
    if (previous !== undefined && cue.start < previous.end) {
      const clipped: ExportCue = { ...previous, end: cue.start }
      if (clipped.end - clipped.start < 0.001) {
        out.pop()
        warnings.push(`丢弃零长度字幕：${previous.text.slice(0, 20)}`)
      } else {
        out[out.length - 1] = clipped
      }
    }
    if (cue.end - cue.start >= 0.001) out.push(cue)
    else warnings.push(`丢弃零长度字幕：${cue.text.slice(0, 20)}`)
  }
  return { cues: out, warnings }
}

/**
 * 导出 SRT 文本。
 * @param cues - 字幕列表（无需预先排序）。
 * @param options - `tidy` 默认 true：裁切重叠并丢弃零长度 cue。
 * @returns SRT 文本与警告。
 */
export function toSrt(cues: readonly ExportCue[], options: { tidy?: boolean } = {}): { srt: string; warnings: string[] } {
  const { cues: list, warnings } = options.tidy === false
    ? { cues: [...cues].sort((a, b) => a.start - b.start), warnings: [] as string[] }
    : tidyCues(cues)
  const srt = list.map((cue, index) => `${index + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${cue.text.trim()}\n`).join('\n')
  return { srt, warnings }
}
