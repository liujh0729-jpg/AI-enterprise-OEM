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
