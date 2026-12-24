/**
 * 多区间裁剪的纯逻辑：解析区间文本、切分、合并。
 *
 * 区间文本每行一段：「起点-终点」，时间点支持 `00:01:30`、`1:30`、`90`、`90.5`。
 * 用于视频裁剪工具的「按区间切出多段」：一段素材切成多段，可选分别输出或拼接。
 */

/** 一段保留区间（秒）。 */
export interface KeepRange {
  readonly start: number
  readonly end: number
}

/**
 * 解析区间文本。
 * @param raw - 每行「起点-终点」；也接受 `起点,终点` 与中文破折号。
 * @param parsePoint - 时间点解析（例如工具层的 `parseTimePoint`）；非法值返回 null。
 * @returns 有效区间（按起点排序、去除空段与重叠）。
 */
export function parseKeepRanges(raw: string, parsePoint: (value: string) => number | null): KeepRange[] {
  const rows: KeepRange[] = []
  for (const line of raw.split(/\r?\n/u)) {
    const match = /^\s*(\S+?)\s*(?:-|–|~|,|，)\s*(\S+)\s*$/u.exec(line)
    if (!match) continue
    const start = parsePoint(match[1] ?? '')
    const end = parsePoint(match[2] ?? '')
    if (start === null || end === null || end - start < 0.1) continue
    rows.push({ start: Math.min(start, end), end: Math.max(start, end) })
  }
  return mergeRanges(rows)
}

/**
 * 合并重叠或相邻的区间，并排序。
 * @param ranges - 原始区间。
 * @returns 合并后的区间。
 */
export function mergeRanges(ranges: readonly KeepRange[]): KeepRange[] {
  const sorted = [...ranges].sort((left, right) => left.start - right.start)
  const merged: KeepRange[] = []
  for (const range of sorted) {
    const last = merged.at(-1)
    if (last !== undefined && range.start <= last.end + 1e-6) {
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) }
      continue
    }
    merged.push(range)
  }
  return merged
}

/**
 * 均匀切分一段时长。
 * @param total - 总时长（秒）。
 * @param piece - 每段长度（秒）。
 * @returns 切分区间；最后一段可能更短。
 */
export function splitRange(total: number, piece: number): KeepRange[] {
  if (!(total > 0) || !(piece > 0)) return []
  const out: KeepRange[] = []
  for (let start = 0; start < total - 1e-6; start += piece) {
    out.push({ start: Math.round(start * 1000) / 1000, end: Math.round(Math.min(total, start + piece) * 1000) / 1000 })
  }
  return out
}

/** 区间总时长。 */
export function totalKept(ranges: readonly KeepRange[]): number {
  return Math.round(ranges.reduce((sum, range) => sum + (range.end - range.start), 0) * 1000) / 1000
}
