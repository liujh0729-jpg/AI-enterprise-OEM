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

/** 简单表格：单线边框、按列数均分页宽，首行可加粗。 */
function tableXml(rows: string[][], header: boolean): string {
  const columns = Math.max(1, ...rows.map(row => row.length))
  const colWidth = Math.floor(9360 / columns)
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`)
    .join('')
  const body = rows.map((row, rowIndex) => {
    const cells = Array.from({ length: columns }, (_, index) => row[index] ?? '')
    return `<w:tr>${cells.map(cell => `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/></w:tcPr>${cellParagraphXml(cell, header && rowIndex === 0)}</w:tc>`).join('')}</w:tr>`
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

/** 富文本段落样式：正文、六级标题、引用、无序 / 有序列表。 */
export type DocxParagraphStyle = 'normal' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'quote' | 'bullet' | 'number'

/** 内嵌图片：媒体类型、base64 数据（不含 data: 前缀）与显示宽度（像素）。 */
export interface DocxImage {
  mime: string
  base64: string
  width: number
}

/**
 * 富文本块：段落（同格式片段）或表格；图片按显示宽度换算成 EMU 内联绘制。
 */
export type DocxRichBlock =
  | {
    kind: 'paragraph'
    style: DocxParagraphStyle
    runs: DocxRun[]
    align?: 'left' | 'center' | 'right' | 'justify'
    /** 左缩进（磅）。 */
    indent?: number
  }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'image'; image: DocxImage }
  | { kind: 'page-break' }

/** 页面设置（A4 固定；四边页边距单位为磅，1 磅 = 20 twips）。 */
export interface DocxPageSettings {
  marginTop: number
  marginRight: number
  marginBottom: number
  marginLeft: number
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
  normal: 24, h1: 36, h2: 30, h3: 26, h4: 24, h5: 22, h6: 22, quote: 24, bullet: 24, number: 24,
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
  const align = block.align && block.align !== 'left' ? `<w:jc w:val="${block.align}"/>` : ''
  const spacing = block.style === 'normal' ? '<w:spacing w:after="120" w:line="360" w:lineRule="auto"/>' : ''
  const listIndent = block.style === 'bullet' || block.style === 'number'
    ? `<w:ind w:left="${720 + indent}" w:hanging="360"/>`
    : indent ? `<w:ind w:left="${indent}"/>` : ''
  const quote = block.style === 'quote'
    ? '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="BFBFBF"/></w:pBdr>'
    : ''
  const prefix = block.style === 'bullet' ? '• ' : ''
  const runs = prefix
    ? [{ ...block.runs[0], text: prefix }, ...block.runs.slice(1)]
    : block.runs
  return `<w:p><w:pPr>${heading ? `<w:pStyle w:val="Heading${heading}"/><w:outlineLvl w:val="${heading - 1}"/>` : ''}${spacing}${align}${listIndent}${quote}</w:pPr>${runsXml(runs, size, linkRel)}</w:p>`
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
  if (block.kind === 'table') return tableXml(block.rows, true) + '<w:p/>'
  if (block.kind === 'page-break') return PAGE_BREAK_XML
  if (block.kind === 'image') return imageXml(block.image, imageRelId, imageIndex)
  return richParagraphXml(block, linkRel)
}

/** 页边距（磅）转 sectPr；A4 纸张固定。 */
function pageSettingsXml(page: DocxPageSettings | undefined): string {
  const twips = (points: number | undefined): number => Math.max(0, Math.round((Number(points) || 0) * 20))
  const margins = page
    ? ` w:top="${twips(page.marginTop)}" w:right="${twips(page.marginRight)}" w:bottom="${twips(page.marginBottom)}" w:left="${twips(page.marginLeft)}" w:header="720" w:footer="720" w:gutter="0"`
    : ' w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"'
  return `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar${margins}/></w:sectPr>`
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
export function buildRichDocx(blocks: DocxRichBlock[], page?: DocxPageSettings): Uint8Array {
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
  /** 已写入的图片扩展名 → 媒体类型，用于 [Content_Types].xml 的 Default 项。 */
  const mediaTypes = new Map<string, string>()
  const body: string[] = []
  let imageIndex = 0
  for (const block of blocks) {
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
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
${body.join('\n')}
${pageSettingsXml(page)}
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
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...mediaTypes].map(([ext, type]) => `<Default Extension="${ext}" ContentType="${type}"/>`).join('')}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${imageRels.join('')}${linkRels.join('')}</Relationships>`
  return zipStore([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rels) },
    { name: 'word/document.xml', data: encoder.encode(documentXml) },
    { name: 'word/styles.xml', data: encoder.encode(stylesXml) },
    { name: 'word/_rels/document.xml.rels', data: encoder.encode(documentRels) },
    ...media,
  ])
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
