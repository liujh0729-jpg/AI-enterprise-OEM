/**
 * 办公文本清洗与要点提取：处理从 Word / PDF / 网页复制来的脏文本。
 * 纯函数实现，不读写文件；超长输入截断而不是抛错。
 */

export interface CleanupOptions {
  collapseSpaces?: boolean
  normalizePunctuation?: boolean
  removeControlChars?: boolean
  trimLines?: boolean
  mergeBrokenLines?: boolean
  dedupeParagraphs?: boolean
}

export interface CleanupResult {
  text: string
  changes: Array<{ kind: string; count: number }>
  before: number
  after: number
}

export interface KeyPoint {
  text: string
  score: number
  source: string
}

/** 单次清洗保留的最大字符数。 */
const MAX_CHARS = 1024 * 1024
/** 合并中文断行时的最长单行，超过则视为正常长段落。 */
const MERGE_LINE_LIMIT = 120
/** 要点提取的单句最短长度。 */
const MIN_POINT = 8
/** 要点提取的停用词与连接词。 */
const STOP_WORDS = new Set([
  '我们', '你们', '他们', '这个', '那个', '这些', '那些', '以及', '而且', '但是', '因为', '所以', '如果', '然后',
  '一个', '没有', '可以', '进行', '通过', '对于', '其中', '相关', '情况', '问题', '方面', '工作', '需要', '已经',
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'are', 'was', 'were', 'have', 'has', 'not', 'you', 'will',
])
/** 要点提取的信号词：出现时加分。 */
const SIGNAL_WORDS = ['结论', '合计', '重要', '必须', '风险', '增长', '下降', '完成', '建议', '注意', '总计', '同比', '环比']

function countMatches (text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0
}

function tally (map: Map<string, number>, kind: string, count: number): void {
  if (count <= 0) return
  map.set(kind, (map.get(kind) ?? 0) + count)
}

/** 中文语境下把半角标点转全角；英文语境不动。 */
function normalizePunctuation (text: string): { text: string; changed: number } {
  let changed = 0
  const map: Record<string, string> = { ',': '，', '.': '。', ':': '：', ';': '；', '?': '？', '!': '！' }
  const out = text.replace(/([\u4e00-\u9fff])([,.!:;?])(?=[\u4e00-\u9fff]|$)/g, (_whole, before: string, mark: string) => {
    changed += 1
    return `${before}${map[mark] ?? mark}`
  })
  const collapsed = out.replace(/。[。\s]*。/g, '。').replace(/([！？])\1{2,}/g, '$1$1')
  return { text: collapsed, changed: changed + (out.length - collapsed.length > 0 ? 1 : 0) }
}

/** 合并被硬换行拆开的中文行。 */
function mergeBrokenLines (lines: string[]): { lines: string[]; merged: number } {
  const out: string[] = []
  let merged = 0
  for (const line of lines) {
    const previous = out[out.length - 1]
    const trimmed = line.trim()
    if (
      previous !== undefined && previous.trim() !== '' && trimmed !== '' &&
      previous.trim().length <= MERGE_LINE_LIMIT &&
      /[\u4e00-\u9fff]$/.test(previous.trim()) && /^[\u4e00-\u9fff（(]/.test(trimmed) &&
      !/[。！？；：!?;:）)]$/.test(previous.trim()) && !/^(#|\d+[.、)]|[-*•])/.test(trimmed)
    ) {
      out[out.length - 1] = previous.trimEnd() + trimmed
      merged += 1
      continue
    }
    out.push(line)
  }
  return { lines: out, merged }
}

/**
 * 清洗办公文本。
 * @param text - 原始文本。
 * @param options - 清洗开关；默认全部开启，dedupeParagraphs 默认关闭。
 * @returns 清洗后的文本、按类型汇总的变更次数与前后字符数。
 */
export function cleanupOfficeText (text: string, options: CleanupOptions = {}): CleanupResult {
  const before = text.length
  const changes = new Map<string, number>()
  let value = text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) : text
  if (text.length > MAX_CHARS) tally(changes, 'truncated', text.length - MAX_CHARS)
  if (options.removeControlChars !== false) {
    const cleaned = value.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    tally(changes, 'control-chars', value.length - cleaned.length)
    value = cleaned
  }
  if (options.collapseSpaces !== false) {
    const collapsed = value.replace(/[ \t\u00A0]+/g, ' ')
    tally(changes, 'collapsed-spaces', Math.max(0, countMatches(value, /[ \t\u00A0]{2,}/g)))
    value = collapsed
  }
  if (options.trimLines !== false) {
    const lines = value.split('\n')
    const trailing = lines.reduce((sum, line) => sum + (line.length - line.trimEnd().length), 0)
    tally(changes, 'trimmed-lines', trailing)
    value = lines.map(line => line.trimEnd()).join('\n')
  }
  if (options.normalizePunctuation !== false) {
    const normalized = normalizePunctuation(value)
    tally(changes, 'punctuation', normalized.changed)
    value = normalized.text
  }
  let lines = value.split('\n')
  if (options.mergeBrokenLines !== false) {
    const merged = mergeBrokenLines(lines)
    tally(changes, 'merged-lines', merged.merged)
    lines = merged.lines
  }
  if (options.dedupeParagraphs === true) {
    const seen = new Set<string>()
    const kept: string[] = []
    let removed = 0
    for (const line of lines) {
      const key = line.trim()
      if (key && seen.has(key)) { removed += 1; continue }
      if (key) seen.add(key)
      kept.push(line)
    }
    tally(changes, 'duplicate-paragraphs', removed)
    lines = kept
  }
  value = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return {
    text: value,
    changes: [...changes.entries()].map(([kind, count]) => ({ kind, count })),
    before,
    after: value.length,
  }
}

function splitPoints (text: string): Array<{ text: string; source: string }> {
  const out: Array<{ text: string; source: string }> = []
  for (const paragraph of text.split(/\n+/)) {
    const source = paragraph.trim().slice(0, 20)
    const pieces = paragraph.split(/(?<=[。！？；.!?;])|\n/)
    for (const piece of pieces) {
      const sentence = piece.replace(/\s+/g, ' ').trim()
      if (sentence.length >= MIN_POINT) out.push({ text: sentence.slice(0, 300), source })
    }
  }
  return out
}

function scoreOf (sentence: string, frequency: Map<string, number>): number {
  let score = 0
  for (const [token, count] of frequency) {
    if (sentence.toLowerCase().includes(token)) score += Math.min(count, 5) * 0.4
  }
  if (/\d/.test(sentence)) score += 1.2
  if (/\d+%|\d+\.\d+/.test(sentence)) score += 0.6
  if (/\d{4}[-/年]\d{1,2}/.test(sentence)) score += 0.8
  for (const word of SIGNAL_WORDS) if (sentence.includes(word)) score += 1
  const length = sentence.length
  if (length >= 20 && length <= 120) score += 1
  else if (length > 200) score -= 0.5
  return Math.max(0, score)
}

/**
 * 提取关键要点：按句打分（词频、数字、信号词、长度），去重后取前 N 条。
 * @param text - 原始文本。
 * @param limit - 返回条数，默认 10，上限 30。
 * @returns 按分数从高到低排序的要点。
 */
export function extractKeyPoints (text: string, limit = 10): KeyPoint[] {
  const bounded = text.slice(0, MAX_CHARS)
  const candidates = splitPoints(bounded)
  if (!candidates.length) return []
  const frequency = new Map<string, number>()
  for (const candidate of candidates) {
    for (const token of candidate.text.toLowerCase().split(/[\s，。！？；：、,.!?;:()（）【】"“”'‘’]+/)) {
      if (token.length < 2 || STOP_WORDS.has(token)) continue
      frequency.set(token, (frequency.get(token) ?? 0) + 1)
    }
  }
  const seen = new Set<string>()
  const points: KeyPoint[] = []
  for (const candidate of candidates) {
    const key = candidate.text.replace(/\s+/g, '')
    if (seen.has(key)) continue
    seen.add(key)
    points.push({
      text: candidate.text,
      score: Math.round(scoreOf(candidate.text, frequency) * 100) / 100,
      source: candidate.source,
    })
  }
  const cap = Math.max(1, Math.min(30, Math.floor(limit || 10)))
  return points
    .sort((a, b) => b.score - a.score || a.text.localeCompare(b.text))
    .slice(0, cap)
}
