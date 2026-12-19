import { escapeXml } from '../shared/xml.ts'
/**
 * 无依赖的最小 DOCX 生成：ZIP（store 方式）+ WordprocessingML 块。
 * 支持多级标题、正文段落、项目符号与简单表格；Word / WPS 可直接打开。
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xFF] ?? 0) ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}

interface ZipEntry {
  name: string
  data: Uint8Array
}

/** 生成 store（不压缩）ZIP；文件名固定 UTF-8，不含目录项。 */
export function zipStore(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.name)
    const crc = crc32(entry.data)
    const local = new Uint8Array(30 + name.length + entry.data.length)
    const localView = new DataView(local.buffer)
    localView.setUint32(0, 0x04034b50, true)
    localView.setUint16(4, 20, true)
    localView.setUint16(6, 0x0800, true)
    localView.setUint16(8, 0, true)
    localView.setUint16(10, 0, true)
    localView.setUint16(12, 0, true)
    localView.setUint32(14, crc, true)
    localView.setUint32(18, entry.data.length, true)
    localView.setUint32(22, entry.data.length, true)
    localView.setUint16(26, name.length, true)
    localView.setUint16(28, 0, true)
    local.set(name, 30)
    local.set(entry.data, 30 + name.length)
    locals.push(local)

    const central = new Uint8Array(46 + name.length)
    const centralView = new DataView(central.buffer)
    centralView.setUint32(0, 0x02014b50, true)
    centralView.setUint16(4, 20, true)
    centralView.setUint16(6, 20, true)
    centralView.setUint16(8, 0x0800, true)
    centralView.setUint16(10, 0, true)
    centralView.setUint16(12, 0, true)
    centralView.setUint16(14, 0, true)
    centralView.setUint32(16, crc, true)
    centralView.setUint32(20, entry.data.length, true)
    centralView.setUint32(24, entry.data.length, true)
    centralView.setUint16(28, name.length, true)
    centralView.setUint16(30, 0, true)
    centralView.setUint16(32, 0, true)
    centralView.setUint16(34, 0, true)
    centralView.setUint16(36, 0, true)
    centralView.setUint32(38, 0, true)
    centralView.setUint32(42, offset, true)
    central.set(name, 46)
    centrals.push(central)
    offset += local.length
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0)
  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054b50, true)
  endView.setUint16(8, entries.length, true)
  endView.setUint16(10, entries.length, true)
  endView.setUint32(12, centralSize, true)
  endView.setUint32(16, offset, true)
  const total = offset + centralSize + end.length
  const out = new Uint8Array(total)
  let cursor = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, cursor)
    cursor += part.length
  }
  return out
}

export interface DocxParagraph {
  text: string
  /** 0 为正文；1-6 为标题级别。 */
  heading?: number
}

/** 文档块：段落 / 标题（heading 1-6）、项目符号项、简单表格。 */
export type DocxBlock =
  | { kind: 'paragraph'; text: string; heading?: number }
  | { kind: 'bullet'; text: string; level?: number }
  | { kind: 'table'; rows: string[][]; header?: boolean }

const FONT = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>'

const HEADING_SIZE: Readonly<Record<number, number>> = { 1: 36, 2: 30, 3: 26, 4: 24, 5: 22, 6: 22 }

function paragraphXml(item: DocxParagraph): string {
  const heading = Math.max(0, Math.min(6, Math.floor(item.heading ?? 0)))
  const size = heading ? HEADING_SIZE[heading] ?? 22 : 24
  const bold = heading > 0 ? '<w:b/>' : ''
  const style = heading > 0 ? `<w:pStyle w:val="Heading${heading}"/>` : ''
  return `<w:p><w:pPr>${style}<w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr>${FONT}${bold}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${escapeXml(item.text)}</w:t></w:r></w:p>`
}

/** 项目符号段落：用字符项目符号与缩进，不额外引入 numbering 部件。 */
function bulletXml(text: string, level = 0): string {
  const indent = 360 + Math.max(0, Math.min(4, Math.floor(level))) * 360
  return `<w:p><w:pPr><w:spacing w:after="60" w:line="360" w:lineRule="auto"/><w:ind w:left="${indent}" w:hanging="180"/></w:pPr><w:r><w:rPr>${FONT}<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t xml:space="preserve">• ${escapeXml(text)}</w:t></w:r></w:p>`
}

function cellParagraphXml(text: string, bold: boolean): string {
  return `<w:p><w:pPr><w:spacing w:after="0" w:line="300" w:lineRule="auto"/></w:pPr><w:r><w:rPr>${FONT}${bold ? '<w:b/>' : ''}<w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
}

function cellAlignOf(rows: string[][], rowIndex: number, columnIndex: number, text: string, alignment: DocxTableStyle['alignment']): 'left' | 'center' | 'right' {
  if (alignment === 'left' || alignment === 'center' || alignment === 'right') return alignment
  if (alignment !== 'smart') return 'left'
  if (rowIndex === 0) return 'center'
  if (text.includes('合计') || text.includes('总计')) return 'center'
  const header = rows[0] ?? []
  const serialColumn = header.findIndex(cell => cell.includes('序号') || cell.trim() === '序')
  if (serialColumn >= 0 && columnIndex === serialColumn) return 'center'
  if (/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(text.trim())) return 'right'
  return text.trim().length <= 4 ? 'center' : 'left'
}

function richTableCellParagraphXml(
  rows: string[][],
  rowIndex: number,
  columnIndex: number,
  text: string,
  headerBold: boolean,
  style: DocxTableStyle | undefined,
): string {
  const isHeader = rowIndex === 0
  const font = isHeader ? (style?.headerFontFamily ?? style?.fontFamily) : style?.fontFamily
  const fontSize = style?.fontSize ?? 11
  const bold = isHeader && headerBold
  const align = style ? cellAlignOf(rows, rowIndex, columnIndex, text, style.alignment ?? 'smart') : undefined
  const halfPoints = Math.max(2, Math.round(fontSize * 2))
  const rFonts = font
    ? `<w:rFonts w:ascii="${escapeXml(font)}" w:hAnsi="${escapeXml(font)}" w:eastAsia="${escapeXml(font)}"/>`
    : FONT
  const spacing = style?.lineSpacing
    ? `<w:spacing w:after="0" w:line="${Math.max(1, Math.round(style.lineSpacing * 20))}" w:lineRule="exact"/>`
    : '<w:spacing w:after="0" w:line="300" w:lineRule="auto"/>'
  return `<w:p><w:pPr>${align && align !== 'left' ? `<w:jc w:val="${align}"/>` : ''}${spacing}</w:pPr>`
    + `<w:r><w:rPr>${rFonts}${bold ? '<w:b/>' : ''}<w:sz w:val="${halfPoints}"/><w:szCs w:val="${halfPoints}"/></w:rPr>`
    + `<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
}

/** 简单表格：单线边框、按列数均分页宽，首行可加粗；可选统一样式。 */
function tableXml(rows: string[][], header: boolean, style?: DocxTableStyle): string {
  const columns = Math.max(1, ...rows.map(row => row.length))
  const colWidth = Math.floor(9360 / columns)
  const borderColor = style?.borderColor?.replace(/^#/, '').toUpperCase() ?? 'BFBFBF'
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>`)
    .join('')
  const body = rows.map((row, rowIndex) => {
    const cells = Array.from({ length: columns }, (_, index) => row[index] ?? '')
    return `<w:tr>${cells.map((cell, columnIndex) => `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/></w:tcPr>${style ? richTableCellParagraphXml(rows, rowIndex, columnIndex, cell, header && rowIndex === 0, style) : cellParagraphXml(cell, header && rowIndex === 0)}</w:tc>`).join('')}</w:tr>`
  }).join('')
  const grid = Array.from({ length: columns }, () => `<w:gridCol w:w="${colWidth}"/>`).join('')
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`
}

function blockXml(block: DocxBlock): string {
  if (block.kind === 'bullet') return bulletXml(block.text, block.level ?? 0)
  // 表格后补一个空段落，避免正文以表格结尾时部分阅读器排版异常
  if (block.kind === 'table') return tableXml(block.rows, block.header !== false) + '<w:p/>'
  return paragraphXml({ text: block.text, ...(block.heading === undefined ? {} : { heading: block.heading }) })
}

/** 去掉行内轻量 Markdown 标记（加粗）；表格与列表按块处理。 */
function stripInline(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, '$1')
}

/** Markdown 转文档块：`#` 标题（1-6）、`-`/`*` 列表、`|` 表格、其余按正文段落。 */
export function blocksFromMarkdown(markdown: string): DocxBlock[] {
  const out: DocxBlock[] = []
  let table: string[][] = []
  const flushTable = (): void => {
    if (!table.length) return
    out.push({ kind: 'table', rows: table, header: true })
    table = []
  }
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (/^\|.*\|$/.test(trimmed)) {
      const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
      if (cells.length && cells.every(cell => /^:?-{2,}:?$/.test(cell))) continue
      table.push(cells)
      continue
    }
    flushTable()
    if (!trimmed) continue
    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/)
    if (heading?.[2] !== undefined && heading[1]) {
      out.push({ kind: 'paragraph', text: stripInline(heading[2]), heading: heading[1].length })
      continue
    }
    const bullet = trimmed.match(/^[-*+]\s+(.*)$/)
    if (bullet?.[1] !== undefined) {
      out.push({ kind: 'bullet', text: stripInline(bullet[1]) })
      continue
    }
    out.push({ kind: 'paragraph', text: stripInline(trimmed) })
  }
  flushTable()
  return out
}

/** Markdown 文本转段落：`#` 标题、空行分段，其余按正文。 */
export function paragraphsFromMarkdown(markdown: string): DocxParagraph[] {
  const out: DocxParagraph[] = []
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const heading = trimmed.match(/^(#{1,3})\s+(.*)$/)
    if (heading?.[2] !== undefined && heading[1]) out.push({ text: heading[2], heading: heading[1].length })
    else out.push({ text: trimmed.replace(/^[-*]\s+/, '• ').replace(/\*\*([^*]+)\*\*/g, '$1') })
  }
  return out
}

/** 组装完整 DOCX 字节（段落模型，保留原有行为）。 */
export function buildDocx(paragraphs: DocxParagraph[], title = ''): Uint8Array {
  return buildDocxFromBlocks(paragraphs.map(paragraph => ({
    kind: 'paragraph' as const,
    text: paragraph.text,
    ...(paragraph.heading === undefined ? {} : { heading: paragraph.heading }),
  })), title)
}

/**
 * 富文本行内片段（与 word-types 的 WordRun 同构；此处独立声明，保持 docx 模块不依赖 Word 域）。
 */
export interface DocxRun {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  /** `RRGGBB` 六位十六进制（不带 #）。 */
  color?: string
  /** Office 命名色或 `RRGGBB`。 */
  highlight?: string
  fontFamily?: string
  /** 字号（磅）。 */
  fontSize?: number
  /** 超链接地址：导出为 `w:hyperlink` + 外部关系，文字按 Hyperlink 样式显示。 */
  href?: string
}

/** 富文本段落样式：正文、六级标题、引用、列表、目录缓存样式。 */
export type DocxParagraphStyle = 'normal' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'quote' | 'bullet' | 'number' | 'toc1' | 'toc2' | 'toc3'

/** 内嵌图片：媒体类型、base64 数据（不含 data: 前缀）与显示宽度（像素）。 */
export interface DocxImage {
  mime: string
  base64: string
  width: number
}

export type DocxTableStyle = {
  fontFamily?: string
  fontSize?: number
  headerFontFamily?: string
  headerBold?: boolean
  lineSpacing?: number
  alignment?: 'left' | 'center' | 'right' | 'smart'
  borderColor?: string
}

/** 富文本块：段落（同格式片段）、表格或图片；图片按显示宽度换算成 EMU 内联绘制。 */
export type DocxRichBlock =
  | {
    kind: 'paragraph'
    style: DocxParagraphStyle
    runs: DocxRun[]
    align?: 'left' | 'center' | 'right' | 'justify'
    /** 左缩进（磅）。 */
    indent?: number
    /** 首行缩进（磅）。 */
    firstLineIndent?: number
    /** 固定行距（磅）。 */
    lineSpacing?: number
    /** 批注 id 列表：导出为包裹整段的 commentRangeStart/End。 */
    commentIds?: string[]
  }
  | { kind: 'table'; rows: string[][]; style?: DocxTableStyle }
  | { kind: 'image'; image: DocxImage }
  | { kind: 'page-break' }
  | { kind: 'toc'; title: string; minLevel: number; maxLevel: number; entries: Array<{ level: number; text: string }> }
  | { kind: 'footnote-ref'; footnoteId: string }
  | { kind: 'bookmark'; name: string }
  | { kind: 'bookmark-ref'; target: string; text?: string }

export interface DocxDocumentMeta {
  title?: string
  subject?: string
  author?: string
  keywords?: string
  category?: string
  company?: string
  description?: string
  lastModifiedBy?: string
  comments?: Array<{ id: string; text: string; author: string; initials?: string }>
  /** 脚注：id 与正文，按文档里的 footnote-ref 顺序编号。 */
  footnotes?: Array<{ id: string; text: string; author?: string }>
}

/** 页面设置（A4 固定；四边页边距单位为磅，1 磅 = 20 twips；页眉页脚为纯文本）。 */
export interface DocxPageSettings {
  marginTop: number
  marginRight: number
  marginBottom: number
  marginLeft: number
  header?: string
  footer?: string
}

/** 图片扩展名与内容类型：只接受 CommonMark 常引用的几种位图。 */
const IMAGE_FORMATS: Readonly<Record<string, { ext: string; type: string }>> = {
  'image/png': { ext: 'png', type: 'image/png' },
  'image/jpeg': { ext: 'jpeg', type: 'image/jpeg' },
  'image/gif': { ext: 'gif', type: 'image/gif' },
}

/** Office 命名高亮色对应的底色；未知名称回退到浅黄。 */
const HIGHLIGHT_COLORS: Readonly<Record<string, string>> = {
  yellow: 'FFFF00',
  green: '00FF00',
  cyan: '00FFFF',
  magenta: 'FF00FF',
  blue: '0000FF',
  red: 'FF0000',
  gray: '808080',
  lightGray: 'D3D3D3',
  black: '000000',
}

const STYLE_SIZE: Readonly<Record<DocxParagraphStyle, number>> = {
  normal: 24, h1: 36, h2: 30, h3: 26, h4: 24, h5: 22, h6: 22, quote: 24, bullet: 24, number: 24, toc1: 24, toc2: 24, toc3: 24,
}

const HEADING_LEVEL: Readonly<Record<string, number>> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 }

/** 六位十六进制颜色校验：不合法返回空串（忽略样式而不是写出坏 XML）。 */
function hexColor(value: string | undefined): string {
  return typeof value === 'string' && /^[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : ''
}

/** 超链接文字颜色（Word 默认的 Hyperlink 蓝）。 */
const HYPERLINK_COLOR = '0563C1'

/** 行内字符格式：字体、粗斜体、下划线、删除线、颜色、高亮、字号；带 href 的片段附 Hyperlink 字符样式。 */
function runPropertiesXml(run: DocxRun, size: number): string {
  const font = run.fontFamily
    ? `<w:rFonts w:ascii="${escapeXml(run.fontFamily)}" w:hAnsi="${escapeXml(run.fontFamily)}" w:eastAsia="${escapeXml(run.fontFamily)}"/>`
    : FONT
  const linked = Boolean(run.href)
  const color = hexColor(run.color) || (linked ? HYPERLINK_COLOR : '')
  const highlight = run.highlight
    ? HIGHLIGHT_COLORS[run.highlight] ?? hexColor(run.highlight)
    : ''
  const halfPoints = Math.max(2, Math.round((run.fontSize ?? size / 2) * 2))
  return [
    font,
    linked ? '<w:rStyle w:val="Hyperlink"/>' : '',
    run.bold ? '<w:b/>' : '',
    run.italic ? '<w:i/>' : '',
    run.strike ? '<w:strike/>' : '',
    run.underline || linked ? '<w:u w:val="single"/>' : '',
    color ? `<w:color w:val="${color}"/>` : '',
    highlight ? `<w:shd w:val="clear" w:color="auto" w:fill="${highlight}"/>` : '',
    `<w:sz w:val="${halfPoints}"/><w:szCs w:val="${halfPoints}"/>`,
  ].join('')
}

/** 关系 id 分配器：同一个 URL 只建一条关系；没有可用 id 时不写链接。 */
type LinkRel = (href: string) => string

/** 行内片段：`w:t` 保留空白；空片段不输出；带 href 的片段包在 `w:hyperlink` 里。 */
function runsXml(runs: DocxRun[], size: number, linkRel: LinkRel): string {
  return runs
    .filter(run => run.text !== '')
    .map((run) => {
      const core = `<w:r><w:rPr>${runPropertiesXml(run, size)}</w:rPr><w:t xml:space="preserve">${escapeXml(run.text)}</w:t></w:r>`
      const relId = run.href ? linkRel(run.href) : ''
      return relId ? `<w:hyperlink r:id="${relId}" w:history="1">${core}</w:hyperlink>` : core
    })
    .join('')
}

/** 富文本段落：标题带 OutlineLvl（大纲侧栏与导航可读），列表用编号与缩进，引用加左边框。 */
function richParagraphXml(block: Extract<DocxRichBlock, { kind: 'paragraph' }>, linkRel: LinkRel): string {
  const size = STYLE_SIZE[block.style]
  const heading = HEADING_LEVEL[block.style]
  const indent = Math.max(0, Math.round(block.indent ?? 0)) * 20
  const firstLine = Math.max(0, Math.round(block.firstLineIndent ?? 0)) * 20
  const align = block.align && block.align !== 'left' ? `<w:jc w:val="${block.align}"/>` : ''
  const lineSpacing = block.lineSpacing
    ? `<w:spacing w:before="0" w:after="0" w:line="${Math.max(1, Math.round(block.lineSpacing * 20))}" w:lineRule="exact"/>`
    : block.style === 'normal' ? '<w:spacing w:after="120" w:line="360" w:lineRule="auto"/>' : ''
  const listIndent = block.style === 'bullet' || block.style === 'number'
    ? `<w:ind w:left="${720 + indent}" w:hanging="360"/>`
    : indent || firstLine
      ? `<w:ind${indent ? ` w:left="${indent}"` : ''}${firstLine ? ` w:firstLine="${firstLine}"` : ''}/>`
      : ''
  const quote = block.style === 'quote'
    ? '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="BFBFBF"/></w:pBdr>'
    : ''
  const prefix = block.style === 'bullet' ? '• ' : ''
  const runs = prefix
    ? [{ ...block.runs[0], text: prefix }, ...block.runs.slice(1)]
    : block.runs
  const commentIds = block.commentIds ?? []
  const openComments = commentIds.map(id => `<w:commentRangeStart w:id="${escapeXml(id)}"/>`).join('')
  const closeComments = commentIds.map(id => `<w:commentRangeEnd w:id="${escapeXml(id)}"/><w:r><w:commentReference w:id="${escapeXml(id)}"/></w:r>`).join('')
  return `<w:p><w:pPr>${heading ? `<w:pStyle w:val="Heading${heading}"/><w:outlineLvl w:val="${heading - 1}"/>` : ''}${lineSpacing}${align}${listIndent}${quote}</w:pPr>${openComments}${runsXml(runs, size, linkRel)}${closeComments}</w:p>`
}

/** 目录域：TOC 指令 + 缓存条目；Word 打开后可右键更新目录。 */
function tocXml(block: Extract<DocxRichBlock, { kind: 'toc' }>): string {
  const instruction = ` TOC \\o "${block.minLevel}-${block.maxLevel}" \\h \\z \\u `
  const title = `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">${escapeXml(block.title)}</w:t></w:r></w:p>`
  if (!block.entries.length) {
    return `${title}<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${escapeXml(instruction)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>请在 Word 中更新目录</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`
  }
  const entries = block.entries.map((entry, index) => {
    const begin = index === 0 ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">' + escapeXml(instruction) + '</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' : ''
    const end = index === block.entries.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : ''
    return `<w:p><w:pPr><w:ind w:left="${Math.max(0, entry.level - 1) * 360}"/></w:pPr>${begin}<w:r><w:t xml:space="preserve">${escapeXml(entry.text)}</w:t></w:r>${end}</w:p>`
  }).join('')
  return `${title}${entries}`
}

/** 图片段落：EMU 按 9525 EMU/像素换算，高度按 4:3 兜底（不解析图片尺寸）。 */
function imageXml(image: DocxImage, relId: string, index: number): string {
  const widthPx = Math.min(900, Math.max(16, Math.round(image.width) || 480))
  const cx = widthPx * 9525
  const cy = Math.round(cx * 3 / 4)
  return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${index}" name="Picture ${index}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${index}" name="image${index}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
}

const PAGE_BREAK_XML = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'

/** 富文本块的 XML；图片的关系 id 由调用方预先分配，超链接关系由 linkRel 按需登记。 */
function richBlockXml(block: DocxRichBlock, imageRelId: string, imageIndex: number, linkRel: LinkRel): string {
  if (block.kind === 'table') return tableXml(block.rows, true, block.style) + '<w:p/>'
  if (block.kind === 'page-break') return PAGE_BREAK_XML
  if (block.kind === 'image') return imageXml(block.image, imageRelId, imageIndex)
  if (block.kind === 'toc') return tocXml(block)
  if (block.kind === 'bookmark') return `<w:p><w:bookmarkStart w:id="${imageIndex}" w:name="${escapeXml(block.name)}"/><w:bookmarkEnd w:id="${imageIndex}"/></w:p>`
  if (block.kind === 'bookmark-ref') return bookmarkRefXml(block)
  if (block.kind === 'footnote-ref') return ''
  return richParagraphXml(block, linkRel)
}

/** 交叉引用：REF 域，缓存显示文字；打开 Word 后可按 F9 更新。 */
function bookmarkRefXml(block: Extract<DocxRichBlock, { kind: 'bookmark-ref' }>): string {
  const label = escapeXml(block.text || block.target)
  return `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF ${escapeXml(block.target)} \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t xml:space="preserve">${label}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`
}

/** 页边距（磅）转 sectPr；A4 纸张固定；页眉页脚通过关系 id 引用。 */
function pageSettingsXml(page: DocxPageSettings | undefined, headerRelId = '', footerRelId = ''): string {
  const twips = (points: number | undefined): number => Math.max(0, Math.round((Number(points) || 0) * 20))
  const margins = page
    ? ` w:top="${twips(page.marginTop)}" w:right="${twips(page.marginRight)}" w:bottom="${twips(page.marginBottom)}" w:left="${twips(page.marginLeft)}" w:header="720" w:footer="720" w:gutter="0"`
    : ' w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"'
  const refs = (headerRelId ? `<w:headerReference w:type="default" r:id="${headerRelId}"/>` : '')
    + (footerRelId ? `<w:footerReference w:type="default" r:id="${footerRelId}"/>` : '')
  return `<w:sectPr>${refs}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar${margins}/></w:sectPr>`
}

/** 页眉 / 页脚部件 XML：单段落居中。 */
function headerFooterXml(tag: 'hdr' | 'ftr', text: string): string {
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n').map(line =>
    `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${paragraphs}</w:${tag}>`
}

/** 解码 base64 图片数据；不合法时抛出可读错误。 */
function base64Bytes(base64: string): Uint8Array {
  const clean = base64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '')
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new Error('图片数据不是合法的 base64')
  }
  return new Uint8Array(Buffer.from(clean, 'base64'))
}

/**
 * 富文本文档组装：行内格式、标题样式、对齐、列表、表格、内联图片与页面设置。
 * 图片以独立媒体部件写入，`document.xml.rels` 引用；不支持的图片类型直接报错，不写出坏包。
 * @param blocks 富文本块（顺序即正文顺序）。
 * @param page 页面设置；省略时用 1 英寸页边距。
 * @returns 完整 DOCX 字节（ZIP store）。
 */
function commentsXml(comments: NonNullable<DocxDocumentMeta['comments']>, idOf: Map<string, number>): string {
  const authors: string[] = []
  const items = comments.map((comment) => {
    const author = comment.author || '批注者'
    let authorId = authors.indexOf(author)
    if (authorId < 0) {
      authorId = authors.length
      authors.push(author)
    }
    return `<w:comment w:id="${idOf.get(comment.id) ?? 1}" w:author="${escapeXml(author)}" w:date="${new Date().toISOString()}" w:initials="${escapeXml(comment.initials || author.slice(0, 2))}">`
      + `<w:p><w:r><w:t xml:space="preserve">${escapeXml(comment.text)}</w:t></w:r></w:p></w:comment>`
  }).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${items}</w:comments>`
}

function corePropertiesXml(meta: DocxDocumentMeta | undefined): string {
  const props = meta ?? {}
  const parts = [
    `<dc:title>${escapeXml(props.title ?? '')}</dc:title>`,
    props.subject ? `<dc:subject>${escapeXml(props.subject)}</dc:subject>` : '',
    props.author ? `<dc:creator>${escapeXml(props.author)}</dc:creator>` : '',
    props.keywords ? `<cp:keywords>${escapeXml(props.keywords)}</cp:keywords>` : '',
    props.description ? `<dc:description>${escapeXml(props.description)}</dc:description>` : '',
    props.category ? `<cp:category>${escapeXml(props.category)}</cp:category>` : '',
    props.lastModifiedBy ? `<cp:lastModifiedBy>${escapeXml(props.lastModifiedBy)}</cp:lastModifiedBy>` : '',
  ].filter(Boolean).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${parts}</cp:coreProperties>`
}

export function buildRichDocx(blocks: DocxRichBlock[], page?: DocxPageSettings, meta?: DocxDocumentMeta): Uint8Array {
  const encoder = new TextEncoder()
  const media: ZipEntry[] = []
  const imageRels: string[] = []
  /** 超链接关系：URL → 关系 id；同一 URL 只写一条关系。 */
  const linkIds = new Map<string, string>()
  const linkRels: string[] = []
  const linkRel: LinkRel = (href) => {
    const known = linkIds.get(href)
    if (known) return known
    const relId = `rIdLink${linkIds.size + 1}`
    linkIds.set(href, relId)
    linkRels.push(`<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(href)}" TargetMode="External"/>`)
    return relId
  }
  const commentIdMap = new Map<string, number>()
  for (const comment of meta?.comments ?? []) {
    if (!commentIdMap.has(comment.id)) commentIdMap.set(comment.id, commentIdMap.size + 1)
  }
  const mappedBlocks: DocxRichBlock[] = blocks.map((block) => {
    if (block.kind !== 'paragraph' || !block.commentIds?.length) return block
    const ids = block.commentIds.flatMap(id => commentIdMap.has(id) ? [String(commentIdMap.get(id))] : [])
    return ids.length ? { ...block, commentIds: ids } : { ...block, commentIds: [] }
  })
  /** 已写入的图片扩展名 → 媒体类型，用于 [Content_Types].xml 的 Default 项。 */
  const mediaTypes = new Map<string, string>()
  const body: string[] = []
  let imageIndex = 0
  let bookmarkIndex = 0
  /** 脚注 id → Word 脚注号（1 起，0 保留给分隔符）。 */
  const footnoteIds = new Map<string, number>()
  for (const block of mappedBlocks) {
    if (block.kind === 'footnote-ref' && !footnoteIds.has(block.footnoteId)) footnoteIds.set(block.footnoteId, footnoteIds.size + 1)
  }
  const footnoteItems = (meta?.footnotes ?? [])
    .filter(footnote => footnoteIds.has(footnote.id))
    .map(footnote => `<w:footnote w:id="${footnoteIds.get(footnote.id) ?? 0}"><w:p><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> ${escapeXml(footnote.text)}</w:t></w:r></w:p></w:footnote>`)
  const hasFootnotes = footnoteItems.length > 0
  for (const block of mappedBlocks) {
    if (block.kind === 'footnote-ref') {
      const number = footnoteIds.get(block.footnoteId) ?? 0
      body.push(`<w:p><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${number}"/></w:r></w:p>`)
      continue
    }
    if (block.kind === 'bookmark' || block.kind === 'bookmark-ref') {
      bookmarkIndex += 1
      body.push(richBlockXml(block, '', bookmarkIndex, linkRel))
      continue
    }
    if (block.kind !== 'image') {
      body.push(richBlockXml(block, '', 0, linkRel))
      continue
    }
    imageIndex += 1
    const format = IMAGE_FORMATS[block.image.mime]
    if (!format) throw new Error(`不支持的图片类型：${block.image.mime || '空'}（支持 PNG / JPEG / GIF）`)
    const name = `image${imageIndex}.${format.ext}`
    media.push({ name: `word/media/${name}`, data: base64Bytes(block.image.base64) })
    mediaTypes.set(format.ext, format.type)
    const relId = `rIdImg${imageIndex}`
    imageRels.push(`<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`)
    body.push(richBlockXml(block, relId, imageIndex, linkRel))
  }
  const headerText = page?.header?.trim() ?? ''
  const footerText = page?.footer?.trim() ?? ''
  const headerRelId = headerText ? 'rIdHeader' : ''
  const footerRelId = footerText ? 'rIdFooter' : ''
  const headerFooterRels = (headerRelId ? `<Relationship Id="${headerRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>` : '')
    + (footerRelId ? `<Relationship Id="${footerRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>` : '')
  const headerFooterParts = [
    ...(headerRelId ? [{ name: 'word/header1.xml', data: encoder.encode(headerFooterXml('hdr', headerText)) }] : []),
    ...(footerRelId ? [{ name: 'word/footer1.xml', data: encoder.encode(headerFooterXml('ftr', footerText)) }] : []),
  ]
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
${body.join('\n')}
${pageSettingsXml(page, headerRelId, footerRelId)}
</w:body></w:document>`
  const styleIds: DocxParagraphStyle[] = ['normal', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'quote']
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
${styleIds.map((id) => {
  const heading = HEADING_LEVEL[id]
  const halfPoints = STYLE_SIZE[id]
  return heading
    ? `<w:style w:type="paragraph" w:styleId="Heading${heading}"><w:name w:val="heading ${heading}"/><w:pPr><w:keepNext/><w:outlineLvl w:val="${heading - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${halfPoints}"/></w:rPr></w:style>`
    : `<w:style w:type="paragraph" w:styleId="${id === 'normal' ? 'Normal' : id[0]?.toUpperCase()}${id === 'normal' ? '' : id.slice(1)}"><w:name w:val="${id}"/><w:rPr><w:sz w:val="${halfPoints}"/></w:rPr></w:style>`
}).join('')}
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${HYPERLINK_COLOR}"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...mediaTypes].map(([ext, type]) => `<Default Extension="${ext}" ContentType="${type}"/>`).join('')}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${headerRelId ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ''}${footerRelId ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ''}${meta?.comments?.length ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' : ''}${hasFootnotes ? '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' : ''}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`
  const commentRel = meta?.comments?.length
    ? '<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
    : ''
  const footnoteRel = hasFootnotes
    ? '<Relationship Id="rIdFootnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>'
    : ''
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${imageRels.join('')}${linkRels.join('')}${headerFooterRels}${commentRel}${footnoteRel}</Relationships>`
  const appXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>智慧生态 AI Word</Application>${meta?.company ? `<Company>${escapeXml(meta.company)}</Company>` : ''}</Properties>`
  return zipStore([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rels) },
    { name: 'word/document.xml', data: encoder.encode(documentXml) },
    { name: 'word/styles.xml', data: encoder.encode(stylesXml) },
    { name: 'word/_rels/document.xml.rels', data: encoder.encode(documentRels) },
    { name: 'docProps/core.xml', data: encoder.encode(corePropertiesXml(meta)) },
    { name: 'docProps/app.xml', data: encoder.encode(appXml) },
    ...(meta?.comments?.length ? [{ name: 'word/comments.xml', data: encoder.encode(commentsXml(meta.comments, commentIdMap)) }] : []),
    ...(hasFootnotes ? [{ name: 'word/footnotes.xml', data: encoder.encode(footnotesXml(footnoteItems)) }] : []),
    ...headerFooterParts,
    ...media,
  ])
}

/** 脚注部件：保留 Word 必需的 separator / continuationSeparator。 */
function footnotesXml (items: string[]): string {
  const separators = '<w:footnote w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="1"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${separators}${items.join('')}</w:footnotes>`
}

/** 组装完整 DOCX 字节：标题（多级）、段落、项目符号与表格。 */
export function buildDocxFromBlocks(blocks: DocxBlock[], title = ''): Uint8Array {
  const encoder = new TextEncoder()
  const head: DocxBlock[] = title ? [{ kind: 'paragraph', text: title, heading: 1 }] : []
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${[...head, ...blocks].map(blockXml).join('\n')}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body></w:document>`
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
${[1, 2, 3, 4, 5, 6].map(level => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr></w:style>`).join('')}
</w:styles>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  return zipStore([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rels) },
    { name: 'word/document.xml', data: encoder.encode(documentXml) },
    { name: 'word/styles.xml', data: encoder.encode(stylesXml) },
    { name: 'word/_rels/document.xml.rels', data: encoder.encode(documentRels) },
  ])
}

/** 导入用的段落：文本 + 可选标题级别（0 为正文）。 */
export interface ImportedParagraph {
  text: string
  heading: number
}

const DOCX_DECODER = new TextDecoder('utf-8', { fatal: false })

function decodeDocxText(raw: string): string {
  return raw.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|lt|gt|amp|quot|apos);/g, (match, hex: string | undefined, dec: string | undefined) => {
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
    if (dec) return String.fromCodePoint(Number.parseInt(dec, 10))
    const named: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" }
    return named[match] ?? match
  })
}

/** 从 <w:p> 段落 XML 里取文字（所有 <w:t> 拼接，<w:tab/> 记作制表符）。 */
function paragraphText(xml: string): string {
  let out = ''
  const token = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g
  let match: RegExpExecArray | null
  while ((match = token.exec(xml))) {
    if (match[1] !== undefined) out += decodeDocxText(match[1])
    else if (match[0] === '<w:tab/>') out += '\t'
    else out += '\n'
  }
  return out
}

/**
 * 读取 DOCX 脚注：返回 id（与正文 footnoteReference 的 w:id 对应）与文字。
 * @param parts 解包后的 DOCX 部件。
 */
export function importDocxFootnotes(parts: Map<string, Uint8Array>): Array<{ id: string; text: string }> {
  const bytes = parts.get('word/footnotes.xml')
  if (!bytes) return []
  const xml = DOCX_DECODER.decode(bytes)
  const out: Array<{ id: string; text: string }> = []
  for (const match of xml.matchAll(/<w:footnote\b([^>]*)>([\s\S]*?)<\/w:footnote>/g)) {
    const attrs = match[1] ?? ''
    const id = attrOf(attrs, 'w:id')
    if (!id || id === '0' || id === '1' || /w:type="/.test(attrs)) continue
    const text = [...(match[2] ?? '').matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
      .map(item => decodeDocxText(item[1] ?? '')).join('').trim()
    if (text) out.push({ id, text })
  }
  return out
}

/** 段落标题级别：优先 w:pStyle 的 Heading N / 标题 N，其次 w:outlineLvl。 */
function paragraphHeading(xml: string): number {
  const styleMatch = xml.match(/<w:pStyle\s+w:val="([^"]+)"/)
  const style = styleMatch?.[1] ?? ''
  const named = style.match(/(?:Heading|heading|标题)(\d)/)
  if (named?.[1]) return Math.min(6, Math.max(1, Number(named[1])))
  if (/^(Title|标题)$/.test(style)) return 1
  const outline = xml.match(/<w:outlineLvl\s+w:val="(\d+)"/)
  return outline?.[1] ? Math.min(6, Number(outline[1]) + 1) : 0
}

/**
 * 解析 DOCX 字节为段落列表。
 *
 * 只读正文文字与标题层级；表格按行拍平成段落，图片、批注、脚注与样式细节不导入。
 * @param parts - 已解包的 ZIP 部件（文件名 → 字节），由调用方用共享的 ZIP 解包函数取得。
 */
export function importDocxParagraphs(parts: Map<string, Uint8Array>): ImportedParagraph[] {
  const documentBytes = parts.get('word/document.xml')
  if (!documentBytes) throw new Error('不是有效的 DOCX：缺少 word/document.xml')
  const xml = DOCX_DECODER.decode(documentBytes)
  const body = xml.match(/<w:body>([\s\S]*)<\/w:body>/)?.[1] ?? xml
  const out: ImportedParagraph[] = []
  // 逐个段落读：普通段落保留标题层级；表格行（<w:tr>）内的段落先缓存，一行拍平成一句。
  let rowCells: string[] = []
  const flushRow = (): void => {
    if (!rowCells.length) return
    out.push({ text: rowCells.join(' | '), heading: 0 })
    rowCells = []
  }
  const paragraphPattern = /<w:tr[ >][\s\S]*?<\/w:tr>|<w:tc[ >][\s\S]*?<\/w:tc>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g
  let match: RegExpExecArray | null
  while ((match = paragraphPattern.exec(body))) {
    const chunk = match[0]
    if (chunk.startsWith('<w:tr')) {
      flushRow()
      const cells = chunk.match(/<w:tc[ >][\s\S]*?<\/w:tc>/g) ?? []
      for (const cell of cells) {
        const text = (cell.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g) ?? []).map(paragraphText).join(' ').trim()
        if (text) rowCells.push(text)
      }
      flushRow()
      continue
    }
    if (chunk.startsWith('<w:tc')) continue
    const text = paragraphText(chunk)
    if (!text.trim()) continue
    flushRow()
    out.push({ text, heading: paragraphHeading(chunk) })
  }
  flushRow()
  return out
}

/** 读 DOCX 的页面边距与页眉页脚（纯文本）；没有对应部件时字段缺省。 */
export function importDocxPageSettings(parts: Map<string, Uint8Array>): {
  marginTop: number
  marginRight: number
  marginBottom: number
  marginLeft: number
  header?: string
  footer?: string
} | null {
  const bytes = parts.get('word/document.xml')
  if (!bytes) return null
  const xml = DOCX_DECODER.decode(bytes)
  const tag = xml.match(/<w:pgMar\b[^>]*>/)?.[0]
  if (!tag) return null
  const twips = (name: string, fallback: number): number => {
    const matched = tag.match(new RegExp(`\\b${name}\\s*=\\s*"(-?[0-9]+)"`))
    const value = matched?.[1] === undefined ? NaN : Number(matched[1])
    return Number.isFinite(value) ? Math.max(0, Math.round(value / 20)) : fallback
  }
  const headerFooterText = (kind: 'header' | 'footer'): string | undefined => {
    const relsData = parts.get('word/_rels/document.xml.rels')
    if (!relsData) return undefined
    const relsXml = DOCX_DECODER.decode(relsData)
    const re = new RegExp(`<Relationship\\b[^>]*Type="[^"]*/${kind}"[^>]*>`)
    const rel = relsXml.match(re)?.[0] ?? ''
    const target = rel.match(/\bTarget="([^"]+)"/)?.[1]
    if (!target) return undefined
    const path = target.startsWith('/') ? target.replace(/^\/+/, '') : `word/${target.replace(/^\.\//, '')}`
    const file = parts.get(path)
    if (!file) return undefined
    const text = [...DOCX_DECODER.decode(file).matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)]
      .map(match => decodeDocxText(match[1] ?? ''))
      .join('')
    const trimmed = text.trim()
    return trimmed ? trimmed.slice(0, 2000) : undefined
  }
  const header = headerFooterText('header')
  const footer = headerFooterText('footer')
  return {
    marginTop: twips('top', 72),
    marginRight: twips('right', 72),
    marginBottom: twips('bottom', 72),
    marginLeft: twips('left', 72),
    ...(header ? { header } : {}),
    ...(footer ? { footer } : {}),
  }
}

function docxFlag(properties: string, tag: string): boolean {
  const match = properties.match(new RegExp(`<w:${tag}\\b([^>]*?)\\/?>`))
  if (!match) return false
  const val = match[1]?.match(/w:val\s*=\s*"([^"]*)"/)?.[1]
  return val === undefined || (val !== '0' && val !== 'false' && val !== 'none')
}

function parseDocxRun(runBody: string, href?: string): DocxRun | null {
  const props = runBody.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/)?.[1] ?? ''
  let text = ''
  for (const token of runBody.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g)) {
    if (token[1] !== undefined) text += decodeDocxText(token[1])
    else if (token[0] === '<w:tab/>') text += '\t'
    else text += '\n'
  }
  if (!text) return null
  const run: DocxRun = { text }
  if (docxFlag(props, 'b')) run.bold = true
  if (docxFlag(props, 'i')) run.italic = true
  if (docxFlag(props, 'strike')) run.strike = true
  if (docxFlag(props, 'u')) run.underline = true
  const color = props.match(/<w:color\b[^>]*w:val="([0-9a-fA-F]{6})"/)?.[1]
  if (color) run.color = color.toUpperCase()
  const fill = props.match(/<w:shd\b[^>]*w:fill="([0-9a-fA-F]{6})"/)?.[1]
  if (fill) run.highlight = fill.toUpperCase()
  const fonts = props.match(/<w:rFonts\b[^>]*>/)?.[0] ?? ''
  const family = fonts.match(/w:eastAsia="([^"]*)"/)?.[1] || fonts.match(/w:ascii="([^"]*)"/)?.[1]
  if (family) run.fontFamily = decodeDocxText(family)
  const size = props.match(/<w:sz\b[^>]*w:val="([0-9]+)"/)?.[1]
  if (size) run.fontSize = Math.max(2, Number(size) / 2)
  if (href) run.href = href
  return run
}

function parseDocxParagraphRuns(paragraphXml: string, rels: Map<string, { target: string }>): DocxRun[] {
  const runs: DocxRun[] = []
  const token = /<w:hyperlink\b[^>]*r:id="([^"]+)"[^>]*>([\s\S]*?)<\/w:hyperlink>|<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g
  for (const match of paragraphXml.matchAll(token)) {
    if (match[2] !== undefined) {
      const href = rels.get(match[1] ?? '')?.target
      for (const inner of match[2].matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g)) {
        const run = parseDocxRun(inner[1] ?? '', href)
        if (run) runs.push(run)
      }
    } else {
      const run = parseDocxRun(match[3] ?? '')
      if (run) runs.push(run)
    }
  }
  return runs
}

function attrOf(tag: string, name: string): string | null {
  return tag.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`))?.[1] ?? null
}

/**
 * 富文本 DOCX 解析：保留标题、对齐、缩进、引用、列表前缀、行内格式、超链接、表格、内联图片与分页。
 * 不支持的复杂部件（批注、修订标记、脚注、文本框等）会被安全忽略。
 */
export function importDocxRichBlocks(parts: Map<string, Uint8Array>): DocxRichBlock[] {
  const documentBytes = parts.get('word/document.xml')
  if (!documentBytes) throw new Error('不是有效的 DOCX：缺少 word/document.xml')
  const xml = DOCX_DECODER.decode(documentBytes)
  const body = xml.match(/<w:body>([\s\S]*)<\/w:body>/)?.[1] ?? xml
  const rels = new Map<string, { target: string }>()
  const relsXml = parts.get('word/_rels/document.xml.rels')
  if (relsXml) {
    const decoded = DOCX_DECODER.decode(relsXml)
    for (const match of decoded.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = attrOf(match[0], 'Id')
      const target = attrOf(match[0], 'Target')
      if (id && target) rels.set(id, { target })
    }
  }
  const blocks: DocxRichBlock[] = []
  const mediaTarget = (target: string): string => {
    if (target.startsWith('/')) return target.replace(/^\/+/, '')
    const normalized = target.replace(/\\/g, '/')
    const base = normalized.startsWith('word/') ? normalized : `word/${normalized.replace(/^\.\//, '')}`
    return base
  }
  const imageFrom = (paragraphXml: string): DocxRichBlock | null => {
    const embed = paragraphXml.match(/<a:blip\b[^>]*r:embed="([^"]+)"/)?.[1]
    if (!embed) return null
    const rel = rels.get(embed)
    if (!rel) return null
    const bytes = parts.get(mediaTarget(rel.target))
    if (!bytes || bytes.length > 6_000_000) return null
    const ext = rel.target.split('.').pop()?.toLowerCase() ?? ''
    const mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ''
    if (!mime) return null
    const extent = paragraphXml.match(/<wp:extent\b[^>]*>/)?.[0] ?? ''
    const cx = Number(attrOf(extent, 'cx') ?? 0)
    const width = Math.max(16, Math.min(900, Math.round((cx || 480 * 9525) / 9525)))
    return { kind: 'image', image: { mime, base64: Buffer.from(bytes).toString('base64'), width } }
  }
  const parseTable = (tableXml: string): DocxRichBlock | null => {
    const rows: string[][] = []
    for (const rowMatch of tableXml.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)) {
      const cells: string[] = []
      for (const cellMatch of (rowMatch[1] ?? '').matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)) {
        const text = [...(cellMatch[1] ?? '').matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)]
          .map(item => parseDocxParagraphRuns(item[0], rels).map(run => run.text).join(''))
          .filter(Boolean)
          .join('\n')
        cells.push(text)
      }
      if (cells.length) rows.push(cells)
    }
    if (!rows.length) return null
    const columns = Math.max(1, ...rows.map(row => row.length))
    return { kind: 'table', rows: rows.map(row => Array.from({ length: columns }, (_, index) => row[index] ?? '')) }
  }
  const tokens = body.matchAll(/<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)
  for (const token of tokens) {
    const chunk = token[0]
    if (chunk.startsWith('<w:tbl')) {
      const table = parseTable(chunk)
      if (table) blocks.push(table)
      continue
    }
    const paragraphXml = chunk
    const pPr = paragraphXml.match(/<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/)?.[1] ?? ''
    const runs = parseDocxParagraphRuns(paragraphXml, rels)
    const rawText = runs.map(run => run.text).join('')
    const hasPageBreak = /<w:br\b[^>]*w:type="page"/.test(paragraphXml)
    if (hasPageBreak && !rawText.trim()) {
      blocks.push({ kind: 'page-break' })
      continue
    }
    if (!rawText.trim()) {
      const image = imageFrom(paragraphXml)
      if (image) blocks.push(image)
      continue
    }
    let style: DocxParagraphStyle = 'normal'
    const pStyle = attrOf(pPr.match(/<w:pStyle\b[^>]*>/)?.[0] ?? '', 'w:val') ?? ''
    const namedHeading = pStyle.match(/(?:Heading|heading|标题)\s*(\d)/)
    if (namedHeading?.[1]) style = `h${Math.min(6, Math.max(1, Number(namedHeading[1])))}` as DocxParagraphStyle
    else if (/^(?:Title|标题)$/.test(pStyle)) style = 'h1'
    else if (/Quote|IntenseQuote|引用/i.test(pStyle) || /<w:pBdr\b[^>]*>[\s\S]*<w:left\b/.test(pPr)) style = 'quote'
    const outline = attrOf(pPr.match(/<w:outlineLvl\b[^>]*>/)?.[0] ?? '', 'w:val')
    if (!namedHeading && outline !== null && style === 'normal') {
      const level = Number(outline) + 1
      if (level >= 1 && level <= 6) style = `h${level}` as DocxParagraphStyle
    }
    if (runs[0]?.text.startsWith('• ')) {
      style = 'bullet'
      runs[0].text = runs[0].text.slice(2)
    } else if (/ListBullet/i.test(pStyle)) style = 'bullet'
    else if (/ListNumber/i.test(pStyle)) style = 'number'
    const jc = attrOf(pPr.match(/<w:jc\b[^>]*>/)?.[0] ?? '', 'w:val')
    const align = jc === 'center' ? 'center' : jc === 'right' ? 'right' : jc === 'both' || jc === 'distribute' ? 'justify' : undefined
    const indTag = pPr.match(/<w:ind\b[^>]*>/)?.[0] ?? ''
    const leftTwips = Number(attrOf(indTag, 'w:left') ?? 0)
    let indent = style === 'bullet' || style === 'number'
      ? Math.max(0, Math.round((leftTwips - 720) / 20))
      : Math.max(0, Math.round(leftTwips / 20))
    if (indent > 360) indent = 360
    const firstLineTwips = Number(attrOf(indTag, 'w:firstLine') ?? 0)
    const firstLineIndent = Number.isFinite(firstLineTwips) && firstLineTwips > 0
      ? Math.round((firstLineTwips / 20) * 10) / 10
      : undefined
    const spacingTag = pPr.match(/<w:spacing\b[^>]*>/)?.[0] ?? ''
    const lineRule = attrOf(spacingTag, 'w:lineRule')
    const lineTwips = Number(attrOf(spacingTag, 'w:line') ?? 0)
    const lineSpacing = (lineRule === 'exact' || lineRule === 'atLeast') && Number.isFinite(lineTwips) && lineTwips > 0
      ? Math.round((lineTwips / 20) * 10) / 10
      : undefined
    blocks.push({
      kind: 'paragraph', style, runs,
      ...(align ? { align } : {}),
      ...(indent ? { indent } : {}),
      ...(firstLineIndent ? { firstLineIndent } : {}),
      ...(lineSpacing ? { lineSpacing } : {}),
    })
  }
  return blocks
}
