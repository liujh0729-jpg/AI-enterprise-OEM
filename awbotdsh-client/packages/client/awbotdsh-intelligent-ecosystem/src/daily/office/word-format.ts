import type {
  WordBlock,
  WordDoc,
  WordPage,
  WordParagraphBlock,
  WordRun,
  WordTableBlock,
  WordTableStyle,
} from '../word-types.ts'

export type WordFormatPreset = 'official' | 'report' | 'clean'
export type WordBlankLineMode = 'delete-single' | 'keep-single' | 'preserve'

export interface WordFormatOptions {
  preset?: string
  normalizePunctuation?: boolean
  blankLineMode?: string
  formatTables?: boolean
  smartTableAlign?: boolean
  formatAttachments?: boolean
  formatSignature?: boolean
  normalizeDate?: boolean
  pageSetup?: boolean
  bodyFont?: string
  bodySize?: number
  lineSpacing?: number
  titleFont?: string
  titleSize?: number
  h1Font?: string
  h1Size?: number
  h2Font?: string
  h2Size?: number
  firstLineIndentChars?: number
}

export interface ResolvedWordFormatOptions {
  preset: WordFormatPreset
  normalizePunctuation: boolean
  blankLineMode: WordBlankLineMode
  formatTables: boolean
  smartTableAlign: boolean
  formatAttachments: boolean
  formatSignature: boolean
  normalizeDate: boolean
  pageSetup: boolean
  bodyFont: string
  bodySize: number
  lineSpacing: number
  h1Font: string
  h1Size: number
  h2Font: string
  h2Size: number
  titleFont: string
  titleSize: number
  titleLineSpacing: number
  subtitleFont: string
  subtitleSize: number
  subtitleLineSpacing: number
  captionFont: string
  captionSize: number
  tableFont: string
  tableHeaderFont: string
  tableSize: number
  tableLineSpacing: number
  attachmentFont: string
  attachmentSize: number
  firstLineIndentChars: number
  margins?: { top: number; right: number; bottom: number; left: number }
}

export interface WordFormatResult {
  doc: WordDoc
  changes: string[]
  preset: WordFormatPreset
}

interface PresetConfig {
  bodyFont: string
  bodySize: number
  lineSpacing: number
  h1Font: string
  h1Size: number
  h2Font: string
  h2Size: number
  titleFont: string
  titleSize: number
  titleLineSpacing: number
  subtitleFont: string
  subtitleSize: number
  subtitleLineSpacing: number
  captionFont: string
  captionSize: number
  tableFont: string
  tableHeaderFont: string
  tableSize: number
  tableLineSpacing: number
  attachmentFont: string
  attachmentSize: number
  firstLineIndentChars: number
  margins?: { top: number; right: number; bottom: number; left: number }
  pageSetup: boolean
}

const PRESETS: Record<WordFormatPreset, PresetConfig> = {
  official: {
    bodyFont: '仿宋_GB2312', bodySize: 16, lineSpacing: 28,
    h1Font: '黑体', h1Size: 16, h2Font: '楷体_GB2312', h2Size: 16,
    titleFont: '方正小标宋简体', titleSize: 22, titleLineSpacing: 33,
    subtitleFont: '楷体_GB2312', subtitleSize: 16, subtitleLineSpacing: 33,
    captionFont: '黑体', captionSize: 14,
    tableFont: '仿宋_GB2312', tableHeaderFont: '仿宋_GB2312', tableSize: 12, tableLineSpacing: 22,
    attachmentFont: '黑体', attachmentSize: 16,
    firstLineIndentChars: 2,
    margins: { top: 105, right: 74, bottom: 99, left: 79 },
    pageSetup: true,
  },
  report: {
    bodyFont: '宋体', bodySize: 12, lineSpacing: 24,
    h1Font: '黑体', h1Size: 16, h2Font: '黑体', h2Size: 14,
    titleFont: '黑体', titleSize: 22, titleLineSpacing: 30,
    subtitleFont: '楷体', subtitleSize: 14, subtitleLineSpacing: 28,
    captionFont: '黑体', captionSize: 12,
    tableFont: '宋体', tableHeaderFont: '黑体', tableSize: 10.5, tableLineSpacing: 20,
    attachmentFont: '黑体', attachmentSize: 16,
    firstLineIndentChars: 2,
    margins: { top: 72, right: 72, bottom: 72, left: 72 },
    pageSetup: true,
  },
  clean: {
    bodyFont: '宋体', bodySize: 12, lineSpacing: 24,
    h1Font: '黑体', h1Size: 15, h2Font: '黑体', h2Size: 13,
    titleFont: '黑体', titleSize: 20, titleLineSpacing: 28,
    subtitleFont: '宋体', subtitleSize: 12, subtitleLineSpacing: 24,
    captionFont: '黑体', captionSize: 11,
    tableFont: '宋体', tableHeaderFont: '黑体', tableSize: 10.5, tableLineSpacing: 20,
    attachmentFont: '黑体', attachmentSize: 15,
    firstLineIndentChars: 2,
    pageSetup: false,
  },
}

const RE_HEADING_H1 = /^[一二三四五六七八九十百千万零]+\s*、/
const RE_HEADING_H2 = /^[（(][一二三四五六七八九十百千万零]+[）)]/
const RE_HEADING_H3 = /^\d+\s*[.．]/
const RE_HEADING_H4 = /^[（(]\d+[）)]/
const RE_ATTACHMENT_LABEL = /^附件(?:\s*(?:\d+|[一二三四五六七八九十百千万零]+))?(?:\s*[:：]\s*.*|\s*)$/
const RE_CAPTION = /^(?:图|表)\s*(?:\d+|[一二三四五六七八九十百千万零]+)(?:\s|[：:、.．]|$)/
const RE_ORG = new RegExp('(?:' + [
  '人民政府', '委员会', '人民法院', '人民检察院', '研究院', '研究所', '办公室', '办事处',
  '工作组', '领导小组', '指挥部', '管理局', '总公司', '分公司', '公司', '学校', '大学',
  '学院', '医院', '协会', '学会', '中心', '党委', '党组', '党支部', '党总支', '总工会',
  '工会', '团委', '政府', '省委', '市委', '县委', '区委', '乡委', '镇委', '街道办', '机关',
].join('|') + '|[部厅局处科室院所站社厂])$')
const RE_DATE_CN = /^(\d{4}|[零〇○Ｏ一二三四五六七八九十]{4})\s*年\s*([0-9零〇○Ｏ一二三四五六七八九十]{1,3})\s*月\s*([0-9零〇○Ｏ一二三四五六七八九十]{1,3})\s*日$/
const RE_DATE_NUMERIC = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/
const RE_TAIL_NOTE = /^[（(](?:此件|本文|本件|联系人|联系电话|联系方式|公开|不予公开|主动公开|依申请公开)/
const RE_TAIL_COPY = /^(?:抄送|抄报|印发机关|印发日期|印送)[：:]/

function resolvePreset(value: unknown): WordFormatPreset {
  return value === 'official' || value === 'report' || value === 'clean' ? value : 'report'
}

function resolveOptions(raw: WordFormatOptions = {}): ResolvedWordFormatOptions {
  const preset = resolvePreset(raw.preset)
  const base = PRESETS[preset]
  const blankLineMode: WordBlankLineMode = raw.blankLineMode === 'keep-single' || raw.blankLineMode === 'preserve'
    ? raw.blankLineMode
    : 'delete-single'
  const numberOr = (value: unknown, fallback: number): number => {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return {
    preset,
    normalizePunctuation: raw.normalizePunctuation ?? true,
    blankLineMode,
    formatTables: raw.formatTables ?? true,
    smartTableAlign: raw.smartTableAlign ?? true,
    formatAttachments: raw.formatAttachments ?? true,
    formatSignature: raw.formatSignature ?? true,
    normalizeDate: raw.normalizeDate ?? false,
    pageSetup: raw.pageSetup ?? base.pageSetup,
    bodyFont: raw.bodyFont?.trim() || base.bodyFont,
    bodySize: numberOr(raw.bodySize, base.bodySize),
    lineSpacing: numberOr(raw.lineSpacing, base.lineSpacing),
    h1Font: raw.h1Font?.trim() || base.h1Font,
    h1Size: numberOr(raw.h1Size, base.h1Size),
    h2Font: raw.h2Font?.trim() || base.h2Font,
    h2Size: numberOr(raw.h2Size, base.h2Size),
    titleFont: raw.titleFont?.trim() || base.titleFont,
    titleSize: numberOr(raw.titleSize, base.titleSize),
    titleLineSpacing: base.titleLineSpacing,
    subtitleFont: base.subtitleFont,
    subtitleSize: base.subtitleSize,
    subtitleLineSpacing: base.subtitleLineSpacing,
    captionFont: base.captionFont,
    captionSize: base.captionSize,
    tableFont: base.tableFont,
    tableHeaderFont: base.tableHeaderFont,
    tableSize: base.tableSize,
    tableLineSpacing: base.tableLineSpacing,
    attachmentFont: base.attachmentFont,
    attachmentSize: base.attachmentSize,
    firstLineIndentChars: numberOr(raw.firstLineIndentChars, base.firstLineIndentChars),
    ...(base.margins ? { margins: base.margins } : {}),
  }
}

function paragraphText(block: WordParagraphBlock): string {
  return block.runs.map(run => run.text).join('')
}

function isBlankBlock(block: WordBlock): boolean {
  return block.type === 'paragraph' && paragraphText(block).trim() === ''
}

function isParagraph(block: WordBlock | undefined): block is WordParagraphBlock {
  return block?.type === 'paragraph'
}

function stripLeadingWhitespace(block: WordParagraphBlock): void {
  for (const run of block.runs) {
    const next = run.text.replace(/^[\s\u3000]+/, '')
    const changed = next !== run.text
    run.text = next
    if (run.text) return
    if (changed) continue
  }
  block.runs = block.runs.filter(run => run.text !== '')
}

function setRunFont(run: WordRun, fontFamily: string, fontSize: number, bold?: 'bold' | 'normal'): void {
  run.fontFamily = fontFamily
  run.fontSize = fontSize
  if (bold === 'bold') run.bold = true
  else if (bold === 'normal') run.bold = false
}

function setBlockRunsFont(
  block: WordParagraphBlock,
  fontFamily: string,
  fontSize: number,
  bold?: 'bold' | 'normal',
): void {
  for (const run of block.runs) setRunFont(run, fontFamily, fontSize, bold)
}

function hasChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text)
}

function isDigitOrLatin(char: string): boolean {
  if (!char) return false
  const code = char.codePointAt(0) ?? 0
  return (
    (char >= '0' && char <= '9')
    || (char >= 'A' && char <= 'Z')
    || (char >= 'a' && char <= 'z')
    || (code >= 0xFF10 && code <= 0xFF19)
    || (code >= 0xFF21 && code <= 0xFF3A)
    || (code >= 0xFF41 && code <= 0xFF5A)
  )
}

function prevNonSpace(text: string, index: number): string {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (!/\s/.test(text[i] ?? '')) return text[i] ?? ''
  }
  return ''
}

function nextNonSpace(text: string, index: number): string {
  for (let i = index + 1; i < text.length; i += 1) {
    if (!/\s/.test(text[i] ?? '')) return text[i] ?? ''
  }
  return ''
}

function isAfterDigitOrLatin(text: string, index: number): boolean {
  return isDigitOrLatin(prevNonSpace(text, index))
}

function isBeforeDigitOrLatin(text: string, index: number): boolean {
  return isDigitOrLatin(nextNonSpace(text, index))
}

function normalizeEllipsis(text: string): string {
  const dots = new Set(['.', '．', '。'])
  let out = ''
  let index = 0
  while (index < text.length) {
    const char = text[index] ?? ''
    if (!dots.has(char)) {
      out += char
      index += 1
      continue
    }
    let end = index + 1
    while (end < text.length && dots.has(text[end] ?? '')) end += 1
    const segment = text.slice(index, end)
    out += end - index >= 3 && !isAfterDigitOrLatin(text, index) ? '……' : segment
    index = end
  }
  return out
}

function normalizeBracketPairs(text: string, openChars: Record<string, string>, closeChars: Record<string, string>): string {
  const chars = text.split('')
  const stack: number[] = []
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i] ?? ''
    if (ch in openChars) stack.push(i)
    else if (ch in closeChars && stack.length) {
      const openIndex = stack.pop()
      if (openIndex === undefined) continue
      const content = chars.slice(openIndex + 1, i).join('')
      if (!hasChinese(content)) continue
      if (isAfterDigitOrLatin(chars.join(''), openIndex)) continue
      if (isBeforeDigitOrLatin(chars.join(''), i)) continue
      const openChar = chars[openIndex] ?? ''
      chars[openIndex] = openChars[openChar] ?? openChar
      chars[i] = closeChars[ch] ?? ch
    }
  }
  return chars.join('')
}

function normalizeQuotePairs(
  text: string,
  quoteChars: Set<string>,
  leftQuote: string,
  rightQuote: string,
  skipInnerLatin = false,
): string {
  const chars = text.split('')
  let openIndex: number | null = null
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i] ?? ''
    if (!quoteChars.has(ch)) continue
    const prevLatin = isAfterDigitOrLatin(text, i)
    const nextLatin = isBeforeDigitOrLatin(text, i)
    if (skipInnerLatin && prevLatin && nextLatin) continue
    if (openIndex === null) {
      if (prevLatin) continue
      openIndex = i
      continue
    }
    const content = chars.slice(openIndex + 1, i).join('')
    if (hasChinese(content) && !isAfterDigitOrLatin(text, openIndex) && !isBeforeDigitOrLatin(text, i)) {
      chars[openIndex] = leftQuote
      chars[i] = rightQuote
    }
    openIndex = null
  }
  return chars.join('')
}

/** 保守修复中文语境中的标点：括号、省略号、引号与常见半角标点。 */
export function normalizeChinesePunctuation(text: string): string {
  if (!text || !hasChinese(text)) return text
  if (/https?:\/\/|www\.|\S+@\S+\./.test(text)) return text
  let result = normalizeBracketPairs(text, { '(': '（', '（': '（' }, { ')': '）', '）': '）' })
  result = normalizeBracketPairs(result, { '[': '［', '［': '［' }, { ']': '］', '］': '］' })
  result = normalizeEllipsis(result)
  result = normalizeQuotePairs(result, new Set(['"', '“', '”', '„', '‟', '「', '」']), '“', '”')
  result = normalizeQuotePairs(result, new Set(["'", '‘', '’', '‚', '‛']), '‘', '’', true)
  const map: Record<string, string> = { ',': '，', '.': '。', '．': '。', ';': '；', ':': '：', '?': '？', '!': '！' }
  const chars = result.split('')
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i] ?? ''
    if (!(ch in map)) continue
    if (ch === '.' || ch === '．' || ch === '。') {
      const prev = chars[i - 1] ?? ''
      const next = chars[i + 1] ?? ''
      const dotChars = new Set(['.', '．', '。'])
      if (dotChars.has(prev) || dotChars.has(next)) continue
    }
    if (isAfterDigitOrLatin(result, i)) continue
    chars[i] = map[ch] ?? ch
  }
  return chars.join('')
}

function normalizeRunsPunctuation(block: WordParagraphBlock): boolean {
  let changed = false
  for (const run of block.runs) {
    if (run.href) continue
    const next = normalizeChinesePunctuation(run.text)
    if (next !== run.text) {
      run.text = next
      changed = true
    }
  }
  return changed
}

function normalizeTablePunctuation(block: WordTableBlock): boolean {
  let changed = false
  block.rows = block.rows.map(row => row.map((cell) => {
    const next = normalizeChinesePunctuation(cell)
    if (next !== cell) changed = true
    return next
  }))
  return changed
}

function cleanBlankLines(blocks: WordBlock[], mode: WordBlankLineMode): { blocks: WordBlock[]; removed: number } {
  if (mode === 'preserve') return { blocks, removed: 0 }
  const out: WordBlock[] = []
  let blankRun: WordBlock[] = []
  let removed = 0
  const flush = (): void => {
    if (!blankRun.length) return
    if (mode === 'keep-single' || blankRun.length > 1) {
      const keep = blankRun[blankRun.length - 1]
      if (keep) out.push(keep)
      removed += blankRun.length - 1
    } else {
      removed += 1
    }
    blankRun = []
  }
  for (const block of blocks) {
    if (isBlankBlock(block)) blankRun.push(block)
    else {
      flush()
      out.push(block)
    }
  }
  flush()
  if (!out.length) {
    out.push({ id: blocks[0]?.id ?? `blank-${Date.now()}`, type: 'paragraph', style: 'normal', runs: [] })
  }
  return { blocks: out, removed }
}

function fontInfoOf(block: WordParagraphBlock): { fontFamily?: string; fontSize?: number } {
  for (const run of block.runs) {
    if (!run.text.trim()) continue
    return {
      ...(run.fontFamily ? { fontFamily: run.fontFamily } : {}),
      ...(typeof run.fontSize === 'number' ? { fontSize: run.fontSize } : {}),
    }
  }
  return {}
}

function sameFontInfo(a: { fontFamily?: string; fontSize?: number }, b: { fontFamily?: string; fontSize?: number }): boolean {
  const fontSame = !a.fontFamily || !b.fontFamily || a.fontFamily === b.fontFamily
  const sizeSame = !a.fontSize || !b.fontSize || a.fontSize === b.fontSize
  return fontSame && sizeSame
}

function isHeadingStart(text: string): boolean {
  return RE_HEADING_H1.test(text) || RE_HEADING_H2.test(text) || RE_HEADING_H3.test(text) || RE_HEADING_H4.test(text)
}

function isAttachmentLabel(text: string): boolean {
  return RE_ATTACHMENT_LABEL.test(text.trim())
}

function parseDateText(text: string): { year: number; month: number; day: number } | null {
  const trimmed = text.trim()
  const numeric = trimmed.match(RE_DATE_NUMERIC)
  if (numeric) {
    const year = Number(numeric[1])
    const month = Number(numeric[2])
    const day = Number(numeric[3])
    return validDate(year, month, day)
  }
  const cn = trimmed.match(RE_DATE_CN)
  if (cn) {
    const year = chineseNumber(cn[1] ?? '', true)
    const month = chineseNumber(cn[2] ?? '')
    const day = chineseNumber(cn[3] ?? '')
    if (year === null || month === null || day === null) return null
    return validDate(year, month, day)
  }
  return null
}

function validDate(year: number, month: number, day: number): { year: number; month: number; day: number } | null {
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return { year, month, day }
}

const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, '○': 0, Ｏ: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

function chineseNumber(value: string, year = false): number | null {
  const text = value.trim()
  if (/^\d+$/.test(text)) {
    if (year && text.length !== 4) return null
    return Number(text)
  }
  if (year) {
    if (text.length !== 4) return null
    let out = ''
    for (const ch of text) {
      const digit = CN_DIGITS[ch]
      if (digit === undefined) return null
      out += String(digit)
    }
    return Number(out)
  }
  for (const ch of text) {
    if (ch === '十') continue
    if (CN_DIGITS[ch] === undefined) return null
  }
  if (text.includes('十')) {
    const parts = text.split('十')
    if (parts.length !== 2) return null
    const left = parts[0] ? CN_DIGITS[parts[0]] : 1
    const right = parts[1] ? CN_DIGITS[parts[1]] : 0
    if (left === undefined || right === undefined) return null
    return left * 10 + right
  }
  if (text.length === 1) return CN_DIGITS[text] ?? null
  if (text.length === 2) {
    const a = CN_DIGITS[text[0] ?? '']
    const b = CN_DIGITS[text[1] ?? '']
    if (a === undefined || b === undefined) return null
    return a * 10 + b
  }
  return null
}

function isTailText(text: string): boolean {
  return (RE_TAIL_NOTE.test(text) && /[）)]$/.test(text)) || RE_TAIL_COPY.test(text)
}

function splitRunsAt(runs: WordRun[], boundary: number): [WordRun[], WordRun[]] {
  const left: WordRun[] = []
  const right: WordRun[] = []
  let consumed = 0
  for (const run of runs) {
    const length = run.text.length
    if (consumed + length <= boundary) {
      left.push({ ...run })
    } else if (consumed >= boundary) {
      right.push({ ...run })
    } else {
      const cut = boundary - consumed
      if (run.text.slice(0, cut)) left.push({ ...run, text: run.text.slice(0, cut) })
      if (run.text.slice(cut)) right.push({ ...run, text: run.text.slice(cut) })
    }
    consumed += length
  }
  return [left, right]
}

function normalizeH2Brackets(block: WordParagraphBlock): boolean {
  const text = paragraphText(block)
  if (!text.startsWith('(') || text.startsWith('（')) return false
  const close = text.indexOf(')')
  if (close < 0) return false
  let changed = false
  let consumed = 0
  for (const run of block.runs) {
    let value = run.text
    let offset = 0
    for (const ch of value) {
      const absolute = consumed + offset
      if (absolute === 0 && ch === '(') {
        value = `${value.slice(0, offset)}（${value.slice(offset + 1)}`
        changed = true
      } else if (absolute === close && ch === ')') {
        value = `${value.slice(0, offset)}）${value.slice(offset + 1)}`
        changed = true
      }
      offset += ch.length
    }
    consumed += run.text.length
    run.text = value
  }
  return changed
}

/**
 * Word 智能排版：参考 Word Formatter Pro 的公文/报告规则，对现有块模型做无损格式梳理。
 * 只调整字体、字号、对齐、缩进、行距、段落样式与表格样式，不改变图片与正文内容。
 */
export function formatWordDocument(input: WordDoc, rawOptions: WordFormatOptions = {}): WordFormatResult {
  const cfg = resolveOptions(rawOptions)
  const doc = structuredClone(input)
  const changes: string[] = []
  let blocks = doc.blocks.slice()

  // 1. 标点规范化
  if (cfg.normalizePunctuation) {
    let count = 0
    for (const block of blocks) {
      const changed = block.type === 'paragraph'
        ? normalizeRunsPunctuation(block)
        : block.type === 'table' ? normalizeTablePunctuation(block) : false
      if (changed) count += 1
    }
    if (count) changes.push(`规范化中文标点 ${count} 处`)
  }

  // 2. 清理段首空白与空行
  for (const block of blocks) {
    if (block.type === 'paragraph') stripLeadingWhitespace(block)
  }
  const cleaned = cleanBlankLines(blocks, cfg.blankLineMode)
  blocks = cleaned.blocks
  if (cleaned.removed > 0) changes.push(`整理空行 ${cleaned.removed} 处`)

  // 3. 附件标识前分页
  if (cfg.formatAttachments) {
    const withBreaks: WordBlock[] = []
    let inserted = 0
    for (const block of blocks) {
      if (block.type === 'paragraph' && isAttachmentLabel(paragraphText(block))) {
        const previous = withBreaks[withBreaks.length - 1]
        if (previous && previous.type !== 'page-break') {
          withBreaks.push({ id: `fmt-${withBreaks.length}-${Date.now().toString(36)}`, type: 'page-break' })
          inserted += 1
        }
      }
      withBreaks.push(block)
    }
    blocks = withBreaks
    if (inserted) changes.push(`为 ${inserted} 个附件添加分页`)
  }

  const attachmentIndices = new Set<number>()
  blocks.forEach((block, index) => {
    if (cfg.formatAttachments && isParagraph(block) && isAttachmentLabel(paragraphText(block))) attachmentIndices.add(index)
  })

  // 4. 主标题 / 副标题识别
  const titleIndices = new Set<number>()
  const subtitleIndices = new Set<number>()
  {
    let index = 0
    const limit = attachmentIndices.size ? Math.min(...attachmentIndices) : blocks.length
    while (index < limit && isBlankBlock(blocks[index] ?? { type: 'page-break', id: '' })) index += 1
    const first = blocks[index]
    if (isParagraph(first) && index < limit) {
      const text = paragraphText(first).trim()
      const align = first.align
      const plainCandidate = !align && blocks.length > 1 && text.length <= 60
        && !/[。！？!?；;，,、]$/.test(text) && !isHeadingStart(text) && !isAttachmentLabel(text)
      const centered = align === 'center'
      if ((centered || plainCandidate) && !isHeadingStart(text) && !isAttachmentLabel(text)) {
        const info = fontInfoOf(first)
        titleIndices.add(index)
        let cursor = index + 1
        while (cursor < limit) {
          const next = blocks[cursor]
          if (!isParagraph(next) || isBlankBlock(next)) break
          const nextText = paragraphText(next).trim()
          if (isHeadingStart(nextText) || isAttachmentLabel(nextText) || RE_CAPTION.test(nextText)) break
          if (next.align !== 'center') break
          if (!sameFontInfo(info, fontInfoOf(next))) break
          titleIndices.add(cursor)
          cursor += 1
        }
        while (cursor < limit && isBlankBlock(blocks[cursor] ?? { type: 'page-break', id: '' })) cursor += 1
        const sub = blocks[cursor]
        if (isParagraph(sub) && cursor < limit) {
          const subText = paragraphText(sub).trim()
          if (sub.align === 'center' && subText && !isHeadingStart(subText) && !isAttachmentLabel(subText) && !RE_CAPTION.test(subText)) {
            const subInfo = fontInfoOf(sub)
            const titleHasInfo = Boolean(info.fontFamily || info.fontSize)
            const differs = !titleHasInfo || !sameFontInfo(info, subInfo)
            if (differs) {
              subtitleIndices.add(cursor)
              let subCursor = cursor + 1
              while (subCursor < limit) {
                const next = blocks[subCursor]
                if (!isParagraph(next) || isBlankBlock(next)) break
                if (next.align !== 'center') break
                if (!sameFontInfo(subInfo, fontInfoOf(next))) break
                subtitleIndices.add(subCursor)
                subCursor += 1
              }
            }
          }
        }
      }
    }
    if (titleIndices.size) changes.push(`识别主标题 ${titleIndices.size} 行`)
    if (subtitleIndices.size) changes.push(`识别副标题 ${subtitleIndices.size} 行`)
  }

  // 5. 识别图表标题、落款
  const captionIndices = new Set<number>()
  blocks.forEach((block, index) => {
    if (!isParagraph(block) || titleIndices.has(index) || subtitleIndices.has(index)) return
    const text = paragraphText(block).trim()
    if (!RE_CAPTION.test(text)) return
    if (block.align === 'center') {
      captionIndices.add(index)
      return
    }
    const neighbor = blocks[index - 1]?.type === 'image' || blocks[index - 1]?.type === 'table'
      || blocks[index + 1]?.type === 'image' || blocks[index + 1]?.type === 'table'
    if (neighbor) captionIndices.add(index)
  })
  if (captionIndices.size) changes.push(`格式化图表标题 ${captionIndices.size} 处`)

  let signature: { unit: number; date: number } | null = null
  if (cfg.formatSignature) {
    const sectionEnd = attachmentIndices.size ? Math.min(...attachmentIndices) : blocks.length
    let cursor = sectionEnd - 1
    while (cursor >= 0) {
      const block = blocks[cursor]
      if (isParagraph(block) && isBlankBlock(block)) { cursor -= 1; continue }
      if (isParagraph(block) && isTailText(paragraphText(block).trim())) { cursor -= 1; continue }
      break
    }
    const dateBlock = blocks[cursor]
    if (isParagraph(dateBlock) && parseDateText(paragraphText(dateBlock))) {
      const dateIndex = cursor
      let unitCursor = cursor - 1
      while (unitCursor >= 0) {
        const block = blocks[unitCursor]
        if (isParagraph(block) && isBlankBlock(block)) { unitCursor -= 1; continue }
        break
      }
      const unitBlock = blocks[unitCursor]
      if (isParagraph(unitBlock)) {
        const unitText = paragraphText(unitBlock).trim()
        if (RE_ORG.test(unitText) && unitText.length <= 60 && !/[。；;：:！？!?、，,\n\t]/.test(unitText)
          && !unitText.startsWith('附件')) {
          let before = unitCursor - 1
          while (before >= 0 && isBlankBlock(blocks[before] ?? { type: 'page-break', id: '' })) before -= 1
          const previousBlock = before >= 0 ? blocks[before] : undefined
          const previousOrg = isParagraph(previousBlock) && RE_ORG.test(paragraphText(previousBlock).trim())
          if (!previousOrg) signature = { unit: unitCursor, date: dateIndex }
        }
      }
    }
  }
  if (signature) changes.push('格式化落款机关与日期')

  // 6. 格式化标题 / 副标题 / 附件 / 图表标题 / 落款
  for (const index of titleIndices) {
    const block = blocks[index]
    if (!isParagraph(block)) continue
    block.align = 'center'
    delete block.indent
    delete block.firstLineIndent
    block.lineSpacing = cfg.titleLineSpacing
    setBlockRunsFont(block, cfg.titleFont, cfg.titleSize, 'bold')
  }
  for (const index of subtitleIndices) {
    const block = blocks[index]
    if (!isParagraph(block)) continue
    block.align = 'center'
    delete block.indent
    delete block.firstLineIndent
    block.lineSpacing = cfg.subtitleLineSpacing
    setBlockRunsFont(block, cfg.subtitleFont, cfg.subtitleSize)
  }
  for (const index of captionIndices) {
    const block = blocks[index]
    if (!isParagraph(block)) continue
    block.align = 'center'
    delete block.indent
    delete block.firstLineIndent
    block.lineSpacing = cfg.tableLineSpacing
    setBlockRunsFont(block, cfg.captionFont, cfg.captionSize)
  }
  for (const index of attachmentIndices) {
    const block = blocks[index]
    if (!isParagraph(block)) continue
    block.align = 'left'
    delete block.indent
    delete block.firstLineIndent
    block.lineSpacing = cfg.lineSpacing
    setBlockRunsFont(block, cfg.attachmentFont, cfg.attachmentSize, 'bold')
  }
  if (signature) {
    for (const target of [signature.unit, signature.date]) {
      const block = blocks[target]
      if (!isParagraph(block)) continue
      block.align = 'right'
      delete block.indent
      delete block.firstLineIndent
      block.lineSpacing = cfg.lineSpacing
      setBlockRunsFont(block, cfg.bodyFont, cfg.bodySize)
    }
    const dateBlock = blocks[signature.date]
    if (cfg.normalizeDate && isParagraph(dateBlock)) {
      const parsed = parseDateText(paragraphText(dateBlock))
      if (parsed) {
        const normalized = `${String(parsed.year).padStart(4, '0')}年${parsed.month}月${parsed.day}日`
        const firstRun = dateBlock.runs[0]
        dateBlock.runs = [{ ...(firstRun ?? {}), text: normalized }]
      }
    }
  }

  // 7. 逐段识别标题与正文
  let headingCount = 0
  let bodyCount = 0
  blocks.forEach((block, index) => {
    if (!isParagraph(block) || isBlankBlock(block)) return
    if (titleIndices.has(index) || subtitleIndices.has(index) || captionIndices.has(index)
      || attachmentIndices.has(index) || signature?.unit === index || signature?.date === index) return
    const text = paragraphText(block)
    const trimmed = text.trim()
    const firstLineIndent = Math.round(cfg.firstLineIndentChars * cfg.bodySize * 10) / 10

    if (RE_HEADING_H1.test(trimmed)) {
      block.style = 'h1'
      block.align = 'justify'
      block.indent = 0
      block.firstLineIndent = firstLineIndent
      block.lineSpacing = cfg.lineSpacing
      setBlockRunsFont(block, cfg.h1Font, cfg.h1Size)
      headingCount += 1
      return
    }
    if (RE_HEADING_H2.test(trimmed)) {
      block.style = 'h2'
      block.align = 'justify'
      block.indent = 0
      block.firstLineIndent = firstLineIndent
      block.lineSpacing = cfg.lineSpacing
      const dot = trimmed.indexOf('。')
      const afterDot = dot >= 0 ? trimmed.slice(dot + 1) : ''
      if (dot >= 0 && afterDot.trim()) {
        const titleLen = dot + 1
        const [headRuns, bodyRuns] = splitRunsAt(block.runs, titleLen)
        for (const run of headRuns) setRunFont(run, cfg.h2Font, cfg.h2Size)
        for (const run of bodyRuns) setRunFont(run, cfg.bodyFont, cfg.bodySize)
        block.runs = [...headRuns, ...bodyRuns]
      } else {
        normalizeH2Brackets(block)
        setBlockRunsFont(block, cfg.h2Font, cfg.h2Size)
      }
      headingCount += 1
      return
    }
    if (RE_HEADING_H3.test(trimmed)) {
      block.style = 'h3'
      block.align = 'justify'
      block.indent = 0
      block.firstLineIndent = firstLineIndent
      block.lineSpacing = cfg.lineSpacing
      setBlockRunsFont(block, cfg.bodyFont, cfg.bodySize)
      headingCount += 1
      return
    }
    if (RE_HEADING_H4.test(trimmed)) {
      block.style = 'h4'
      block.align = 'justify'
      block.indent = 0
      block.firstLineIndent = firstLineIndent
      block.lineSpacing = cfg.lineSpacing
      setBlockRunsFont(block, cfg.bodyFont, cfg.bodySize)
      headingCount += 1
      return
    }

    if (block.style === 'bullet' || block.style === 'number') {
      block.align = 'left'
      block.firstLineIndent = 0
      block.lineSpacing = cfg.lineSpacing
      setBlockRunsFont(block, cfg.bodyFont, cfg.bodySize)
      bodyCount += 1
      return
    }
    block.lineSpacing = cfg.lineSpacing
    setBlockRunsFont(block, cfg.bodyFont, cfg.bodySize)
    if (block.align === 'center' || block.align === 'right') {
      delete block.firstLineIndent
      delete block.indent
    } else {
      block.align = 'justify'
      block.indent = 0
      block.firstLineIndent = firstLineIndent
    }
    bodyCount += 1
  })
  if (headingCount) changes.push(`格式化标题 ${headingCount} 段`)
  if (bodyCount) changes.push(`统一正文样式 ${bodyCount} 段`)

  // 8. 表格统一格式
  if (cfg.formatTables) {
    let tables = 0
    for (const block of blocks) {
      if (block.type !== 'table') continue
      const style: WordTableStyle = {
        fontFamily: cfg.tableFont,
        fontSize: cfg.tableSize,
        headerFontFamily: cfg.tableHeaderFont,
        headerBold: true,
        lineSpacing: cfg.tableLineSpacing,
        alignment: cfg.smartTableAlign ? 'smart' : 'left',
        borderColor: '000000',
      }
      block.style = style
      tables += 1
    }
    if (tables) changes.push(`统一表格格式 ${tables} 个`)
  }

  // 9. 页面设置
  if (cfg.pageSetup && cfg.margins) {
    const page: WordPage = {
      ...doc.page,
      marginTop: Math.round(cfg.margins.top),
      marginRight: Math.round(cfg.margins.right),
      marginBottom: Math.round(cfg.margins.bottom),
      marginLeft: Math.round(cfg.margins.left),
    }
    doc.page = page
    changes.push('应用页面边距')
  }

  doc.blocks = blocks
  if (!changes.length) changes.push('文档格式已符合当前规则，无需调整')
  return { doc, changes, preset: cfg.preset }
}
