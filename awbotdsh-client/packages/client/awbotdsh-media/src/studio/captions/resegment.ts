/**
 * 按阅读速度重分段（纯函数）。
 *
 * 参考 OpenReel `captions/caption-resegment.ts` 的思想：翻译或重写会让文本变长，
 * 原时间段可能读不完。本函数保持每条 cue 的原时间段，按顺序两步修正：
 * 1. 读得太快时先借用后一条之前的静音（不超过 `maxDuration`）；
 * 2. 文本超过版面（行数 × 行宽）或时长超过上限时，在句、逗、词边界切分成
 *    多条 cue，按文本长度分配原时间段。
 * 已在所有限制内的 cue 原样返回；纯函数、确定性。
 */

import type { CaptionCue } from './qc.ts'

export interface ResegmentOptions {
  /** 每秒字符上限。默认 17。 */
  readonly maxCps?: number
  /** 每行字符上限。默认 42。 */
  readonly maxCharsPerLine?: number
  /** 每条最大行数。默认 2。 */
  readonly maxLines?: number
  /** 拆分后单条最短时长（秒）。默认 5/6。 */
  readonly minDuration?: number
  /** 单条最长时长（秒）。默认 7。 */
  readonly maxDuration?: number
}

const DEFAULTS: Required<ResegmentOptions> = {
  maxCps: 17,
  maxCharsPerLine: 42,
  maxLines: 2,
  minDuration: 5 / 6,
  maxDuration: 7,
}

/** 拆分边界优先级：句末 > 逗号/顿号 > 空白。返回切点位置（切在标点之后）。 */
function splitPoints(text: string): number[] {
  const points: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === undefined) continue
    if (/[。！？!?；;]/u.test(char)) points.push(index + 1)
    else if (/[，、,:：]/u.test(char)) points.push(index + 1)
    else if (char === ' ' && index > 0) points.push(index)
  }
  return points
}

/** 把一段文本切成 n 份：优先句读，其次词，均分字符数兜底。 */
function partition(text: string, parts: number): string[] {
  if (parts <= 1) return [text]
  const out: string[] = []
  let rest = text
  for (let remaining = parts; remaining > 1; remaining -= 1) {
    const wanted = rest.length / remaining
    const points = splitPoints(rest).filter(point => point >= wanted * 0.5 && point <= wanted * 1.5)
    const cut = points.length
      ? points.reduce((best, point) => (Math.abs(point - wanted) < Math.abs(best - wanted) ? point : best), points[0] ?? Math.round(wanted))
      : Math.round(wanted)
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  out.push(rest)
  return out.filter(Boolean)
}

/**
 * 重分段一组字幕。
 * @param cues - 字幕列表；按入点排序后处理。
 * @param options - 阈值覆盖。
 * @returns 新 cue 列表；id 形如 `<原 id>-<序号>`，不拆分时保留原 id。
 */
export function resegmentCaptions(cues: readonly CaptionCue[], options: ResegmentOptions = {}): CaptionCue[] {
  const limits = { ...DEFAULTS, ...options }
  const sorted = [...cues].sort((left, right) => left.startSec - right.startSec)
  const out: CaptionCue[] = []
  for (const [index, cue] of sorted.entries()) {
    const text = cue.text.trim()
    const next = sorted[index + 1]
    const start = cue.startSec
    let end = Math.max(start, cue.endSec)
    if (!text) {
      out.push(cue)
      continue
    }
    const duration = Math.max(0.001, end - start)
    const readable = (span: number): number => span * limits.maxCps
    // 1. 先借静音：最多借到下一条开始，且不超过 maxDuration。
    if (text.length > readable(duration) && next) {
      const borrow = Math.min(next.startSec - end, limits.maxDuration - duration)
      if (borrow > 0) end += borrow
    }
    const span = end - start
    const fitsLayout = text.length <= limits.maxCharsPerLine * limits.maxLines
    if (text.length <= readable(span) && fitsLayout && span <= limits.maxDuration) {
      out.push({ ...cue, startSec: start, endSec: end })
      continue
    }
    // 2. 切分：条数由阅读速度、版面与时长共同决定。
    const bySpeed = Math.ceil(text.length / Math.max(1, readable(span)))
    const byLayout = Math.ceil(text.length / (limits.maxCharsPerLine * limits.maxLines))
    const byDuration = Math.ceil(span / limits.maxDuration)
    let parts = Math.max(2, bySpeed, byLayout, byDuration)
    // 切分是启发式的：不满足阅读速度就再加一片，直到满足或达到上限。
    // 零时长区间没有可用时间，跳过加片（否则比值无穷大，循环退化）。
    let chunks = partition(text, parts)
    if (span > 0) {
      while (parts < text.length && chunks.some(chunk => chunk.length / (span / chunks.length) > limits.maxCps)) {
        parts += 1
        chunks = partition(text, parts)
      }
    }
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0) || 1
    // 先按字符比例分配，再让超速的分片从后面可读的分片借时间（不改变总时长）。
    const spans = chunks.map(chunk => (chunk.length / total) * span)
    for (let pass = 0; pass < 4; pass += 1) {
      for (let index = 0; index < chunks.length - 1; index += 1) {
        const chunk = chunks[index]
        const follower = chunks[index + 1]
        const current = spans[index]
        const nextSpan = spans[index + 1]
        if (!chunk || !follower || current === undefined || nextSpan === undefined) continue
        const needed = chunk.length / limits.maxCps
        const surplus = nextSpan - follower.length / limits.maxCps
        if (needed > current && surplus > 0) {
          const take = Math.min(needed - current, surplus)
          spans[index] = current + take
          spans[index + 1] = nextSpan - take
        }
      }
    }
    let cursor = start
    for (const [chunkIndex, chunk] of chunks.entries()) {
      const isLast = chunkIndex === chunks.length - 1
      const chunkEnd = isLast ? end : Math.min(end, cursor + (spans[chunkIndex] ?? 0))
      out.push({ id: `${cue.id}-${chunkIndex + 1}`, startSec: cursor, endSec: chunkEnd, text: chunk })
      cursor = chunkEnd
    }
  }
  return out
}
