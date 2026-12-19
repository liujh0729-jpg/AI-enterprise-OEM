/**
 * 全能格式转换的正交编解码器：统一成 Table / Lines / Html / Markdown / DocxBlocks 这些中间表示后再组合，
 * 避免为每个「源 → 目标」组合单独写一遍。PDF 读取走宿主已带的 pdfjs，PDF 写出复用 shared/pdf。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/convert/readers
 */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { blocksFromMarkdown, importDocxParagraphs } from '../docx.ts'
import { readCentralDirectory, extractEntry, readXlsx } from '../xlsx-codec.ts'

/** 表格中间表示：首行当作表头。 */
export type Table = string[][]

/** 纯文本行。 */
export interface Lines {
  lines: string[]
}

/** 宽松解码：先按 UTF-8 试解，非法字节回退 GB18030（国内表格/文本常见编码）。 */
export function decodeLoose (bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

/** 把 zip 目录读成「条目名 → 字节」，只解压需要的条目。 */
function unzipEntries (bytes: Uint8Array, wanted: (name: string) => boolean): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Map<string, Uint8Array>()
  for (const entry of readCentralDirectory(bytes)) {
    if (!wanted(entry.name)) continue
    out.set(entry.name, extractEntry(bytes, view, entry))
  }
  return out
}

/** 解析最小 HTML：解码实体、去标签、把块级标签与 <br> 换成换行。 */
export function htmlToText (html: string): string {
  const withoutHead = html
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  const withBreaks = withoutHead
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table|section|article|blockquote|pre)>/gi, '\n')
    .replace(/<td[^>]*>/gi, '\t')
  return decodeEntities(withBreaks.replace(/<[^>]+>/g, ''))
    .split('\n').map(line => line.replace(/[ \t]+$/u, '')).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function decodeEntities (text: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' }
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return named[body.toLowerCase()] ?? whole
  })
}

/** HTML 里第一个 <table> 的单元格，作为表格中间表示；没有表格时返回 null。 */
export function htmlToTable (html: string): Table | null {
  const table = /<table[\s\S]*?<\/table>/i.exec(html)
  if (!table) return null
  const rows: Table = []
  for (const rowMatch of table[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
    const cells: string[] = []
    for (const cell of rowMatch[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)) {
      cells.push(decodeEntities(cell[1]?.replace(/<[^>]+>/g, '') ?? '').trim())
    }
    if (cells.length) rows.push(cells)
  }
  return rows.length ? rows : null
}

/** RFC 4180 CSV 解析：支持引号、转义引号与引号内换行。 */
export function parseCsv (text: string): Table {
  const rows: Table = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const source = text.replace(/^\uFEFF/, '')
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { cell += '"'; index += 1 } else quoted = false
      } else cell += char
      continue
    }
    if (char === '"') quoted = true
    else if (char === ',') { row.push(cell); cell = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += char
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row) }
  // 丢掉完全空白的尾行，保留有内容的空单元格。
  while (rows.length && rows[rows.length - 1]?.every(value => value === '')) rows.pop()
  return rows
}

/** 表格写成 CSV：含逗号、引号或换行的单元格加引号。 */
export function toCsv (rows: Table): string {
  return rows.map(row => row.map(cell => /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell).join(',')).join('\n')
}

/** 表格写成 Markdown：首行做表头，列数按最宽一行对齐。 */
export function toMarkdownTable (rows: Table): string {
  if (!rows.length) return ''
  const width = Math.max(...rows.map(row => row.length))
  const pad = (row: string[]): string[] => [...row, ...Array.from({ length: width - row.length }, () => '')]
  const escape = (value: string): string => value.replace(/\|/g, '\\|').replace(/\n/g, ' ')
  const lines = [`| ${pad(rows[0] ?? []).map(escape).join(' | ')} |`, `| ${Array.from({ length: width }, () => '---').join(' | ')} |`]
  for (const row of rows.slice(1)) lines.push(`| ${pad(row).map(escape).join(' | ')} |`)
  return lines.join('\n')
}

/** 表格写成 HTML：首行用 th，其余 td。 */
export function toHtmlTable (rows: Table): string {
  const body = rows.map((row, index) => {
    const tag = index === 0 ? 'th' : 'td'
    return `<tr>${row.map(cell => `<${tag}>${escapeHtml(cell)}</${tag}>`).join('')}</tr>`
  }).join('\n')
  return wrapHtml(`<table border="1" cellpadding="6" style="border-collapse:collapse;font-size:12px">\n${body}\n</table>`)
}

function escapeHtml (value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 包一层最小 HTML 页面。 */
export function wrapHtml (body: string, title = ''): string {
  return `<!doctype html>\n<html><head><meta charset="utf-8">${title ? `<title>${escapeHtml(title)}</title>` : ''}</head><body>\n${body}\n</body></html>\n`
}

/** 表格转 JSON：首行作键；缺值或重复键退化成二维数组的字符串值。 */
export function toJsonFromTable (rows: Table): string {
  if (!rows.length) return '[]'
  const header = rows[0] ?? []
  const unique = new Set(header).size === header.length
  const data = unique && header.every(Boolean)
    ? rows.slice(1).map(row => Object.fromEntries(header.map((key, index) => [key, row[index] ?? ''])))
    : rows
  return JSON.stringify(data, null, 2)
}

/** JSON 文本展开成表格：数组对象取键并集；数组数组直接转字符串；对象写键值对。 */
export function tableFromJson (text: string): Table {
  const value = JSON.parse(text) as unknown
  if (Array.isArray(value)) {
    if (value.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
      const keys: string[] = []
      for (const item of value) for (const key of Object.keys(item as Record<string, unknown>)) if (!keys.includes(key)) keys.push(key)
      return [keys, ...value.map(item => keys.map(key => stringifyCell((item as Record<string, unknown>)[key])))]
    }
    return value.map(item => Array.isArray(item) ? item.map(stringifyCell) : [stringifyCell(item)])
  }
  if (value && typeof value === 'object') {
    return [['key', 'value'], ...Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, stringifyCell(item)])]
  }
  return [[stringifyCell(value)]]
}

function stringifyCell (value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/** 最小 Markdown 渲染：标题、段落、列表、代码块、表格与行内代码 / 粗体。 */
export function markdownToHtml (markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let inCode = false
  let list: 'ul' | 'ol' | null = null
  const closeList = (): void => { if (list) { out.push(`</${list}>`); list = null } }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (/^\s*```/.test(line)) {
      closeList()
      out.push(inCode ? '</code></pre>' : '<pre><code>')
      inCode = !inCode
      continue
    }
    if (inCode) { out.push(escapeHtml(line)); continue }
    if (!line.trim()) { closeList(); continue }
    // 表格：当前行与下一行都是管道行且下一行是分隔行。
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[index + 1] ?? '') && (lines[index + 1] ?? '').includes('-')) {
      const rows: Table = [splitPipe(line)]
      index += 2
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index] ?? '')) { rows.push(splitPipe(lines[index] ?? '')); index += 1 }
      index -= 1
      out.push(toHtmlTable(rows))
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) { closeList(); out.push(`<h${heading[1]?.length}>${inline(heading[2] ?? '')}</h${heading[1]?.length}>`); continue }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (bullet || ordered) {
      const kind = bullet ? 'ul' : 'ol'
      if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind }
      out.push(`<li>${inline((bullet ?? ordered)?.[1] ?? '')}</li>`)
      continue
    }
    closeList()
    if (/^\s*>/.test(line)) { out.push(`<blockquote>${inline(line.replace(/^\s*>\s?/, ''))}</blockquote>`); continue }
    out.push(`<p>${inline(line)}</p>`)
  }
  closeList()
  if (inCode) out.push('</code></pre>')
  return wrapHtml(out.join('\n'))
}

function splitPipe (line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

function inline (text: string): string {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
}

/** Markdown 转纯文本：去掉标记符号，保留内容与结构换行。 */
export function markdownToText (markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 从 DOCX 字节里读出段落（复用 daily 已有的 docx 导入器）；style 记成 hN 或 normal。 */
export function docxToParagraphs (bytes: Uint8Array): Array<{ text: string; style: string }> {
  const parts = unzipEntries(bytes, name => name === 'word/document.xml')
  return importDocxParagraphs(parts).map(paragraph => ({
    text: paragraph.text,
    style: paragraph.heading > 0 ? `h${paragraph.heading}` : 'normal',
  }))
}

/** 段落样式是否属于标题：兼容本仓库的 h1..h6 与 Word 的 heading / 标题 N。 */
export function headingLevel (style: string): number {
  const normalized = style.toLowerCase()
  const local = /^h([1-6])$/.exec(normalized)
  if (local) return Number(local[1])
  const word = /(?:heading|标题)\s*([1-6])/.exec(normalized)
  return word ? Number(word[1]) : 0
}

/** 从 XLSX 字节里读出首个工作表的表格（复用 daily 已有的 xlsx 读取器）。 */
export function xlsxToTable (bytes: Uint8Array): Table {
  const sheet = readXlsx(bytes).sheets[0]
  if (!sheet) return []
  return sheet.rows.map(row => row.map(cell => cell.value === null || cell.value === undefined ? '' : String(cell.value)))
}

/** 从 PDF 字节里逐页抽取文字行（pdfjs）。 */
export async function pdfToLines (bytes: Uint8Array): Promise<string[][]> {
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true, disableFontFace: true })
  const pdf = await task.promise
  const pages: string[][] = []
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const content = await page.getTextContent()
      const lines: string[] = []
      let current = ''
      for (const item of content.items) {
        if ('str' in item) current += item.str
        if ((item as { hasEOL?: boolean }).hasEOL) {
          if (current.trim()) lines.push(current.trim())
          current = ''
        }
      }
      if (current.trim()) lines.push(current.trim())
      pages.push(lines)
    }
  } finally {
    await task.destroy()
  }
  return pages
}

/** Markdown 转 DOCX 块（复用 daily 已有的 blocksFromMarkdown）。 */
export function markdownToDocxBlocks (markdown: string): ReturnType<typeof blocksFromMarkdown> {
  return blocksFromMarkdown(markdown)
}

/** 多页文字压平成一个文本串，页间空一行。 */
export function joinPages (pages: string[][]): string {
  return pages.map(lines => lines.join('\n')).filter(Boolean).join('\n\n')
}
