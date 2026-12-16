/**
 * 零依赖 XLSX 读写：ZIP 中央目录 + inflateRaw 读，zipStore 写。
 * 覆盖数据面与常用版式：值、公式（含缓存值）、内联/共享字符串、布尔、合并单元格、
 * 列宽 / 行高、冻结窗格与基础单元格样式（粗体、斜体、下划线、颜色、填充、对齐、数字格式）；
 * 图表、数据透视、宏一律不解析、不执行。
 */
import { randomUUID } from 'node:crypto'
import { escapeXml } from '../shared/xml.ts'
import { inflateRawSync } from 'node:zlib'
import type {
  CellAlign,
  CellPrimitive,
  CellStyle,
  ExcelCell,
  ExcelSheet,
  FrozenPane,
  XlsxMeta,
  XlsxReadResult,
} from './excel-types.ts'
import { zipStore } from './docx.ts'

/** 解析与写出的硬上限：超限直接报错，避免把损坏包读成巨型数组。 */
export const XLSX_LIMITS = {
  maxRows: 20_000,
  maxColumns: 256,
  maxCells: 200_000,
  /** 单个 ZIP 部件解压后的大小上限。 */
  maxPartBytes: 32 * 1024 * 1024,
  maxEntries: 512,
} as const

const decoder = new TextDecoder('utf-8', { fatal: false })
const encoder = new TextEncoder()

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
/** ZIP 注释最大 64 KiB，EOCD 固定在尾部该范围内。 */
const EOCD_SEARCH = 65_557

function decodeXml(text: string): string {
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|lt|gt|amp|quot|apos);/g, (match, hex: string | undefined, dec: string | undefined) => {
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
    if (dec) return String.fromCodePoint(Number.parseInt(dec, 10))
    const named: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" }
    return named[match] ?? match
  })
}

function attribute(tag: string, name: string): string | null {
  const matched = tag.match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`))
  return matched?.[1] === undefined ? null : decodeXml(matched[1])
}

/** 1-based 列号转列字母（A、Z、AA）。 */
export function columnName(column: number): string {
  let rest = Math.max(1, Math.floor(column))
  let out = ''
  while (rest > 0) {
    const modulo = (rest - 1) % 26
    out = String.fromCharCode(65 + modulo) + out
    rest = Math.floor((rest - 1) / 26)
  }
  return out
}

/** 列字母转 1-based 列号；非法返回 0。 */
export function columnIndex(letters: string): number {
  if (!/^[A-Za-z]{1,3}$/.test(letters)) return 0
  let value = 0
  for (const char of letters.toUpperCase()) value = value * 26 + (char.charCodeAt(0) - 64)
  return value
}

/** 解析 A1 单元格引用；越界或格式不符返回 null。 */
export function parseA1(ref: string): { row: number; column: number } | null {
  const matched = ref.trim().toUpperCase().match(/^([A-Z]{1,3})([1-9][0-9]{0,6})$/)
  if (!matched?.[1] || !matched[2]) return null
  const column = columnIndex(matched[1])
  const row = Number(matched[2])
  if (column < 1 || column > XLSX_LIMITS.maxColumns || row < 1 || row > XLSX_LIMITS.maxRows) return null
  return { row, column }
}

/** 行列（1-based）转 A1 引用。 */
export function formatA1(row: number, column: number): string {
  return `${columnName(column)}${row}`
}

/** ZIP 中央目录里的一项：名称、压缩方式与偏移，供解包时定位。 */
export interface ZipEntryRef {
  name: string
  method: number
  compressedSize: number
  uncompressedSize: number
  localOffset: number
}

/** 读 ZIP 中央目录：XLSX 与 DOCX 都是同一种 ZIP 包，解包逻辑共用。 */
export function readCentralDirectory(bytes: Uint8Array): ZipEntryRef[] {
  if (bytes.length < 22) throw new Error('不是有效的 XLSX：文件太小')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  const lowest = Math.max(0, bytes.length - 22 - EOCD_SEARCH)
  for (let cursor = bytes.length - 22; cursor >= lowest; cursor -= 1) {
    if (view.getUint32(cursor, true) === EOCD_SIGNATURE) {
      eocd = cursor
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的 XLSX：找不到 ZIP 目录（可能是旧版 .xls 或加密文件）')
  const count = view.getUint16(eocd + 10, true)
  const offset = view.getUint32(eocd + 16, true)
  if (count > XLSX_LIMITS.maxEntries) throw new Error(`工作簿部件过多（${count} 个）`)
  if (offset === 0xFFFFFFFF || count === 0xFFFF) throw new Error('不支持 ZIP64 工作簿')
  const entries: ZipEntryRef[] = []
  let cursor = offset
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length) throw new Error('不是有效的 XLSX：ZIP 目录被截断')
    if (view.getUint32(cursor, true) !== CENTRAL_SIGNATURE) throw new Error('不是有效的 XLSX：ZIP 目录签名错误')
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength))
    entries.push({
      name,
      method: view.getUint16(cursor + 10, true),
      compressedSize: view.getUint32(cursor + 20, true),
      uncompressedSize: view.getUint32(cursor + 24, true),
      localOffset: view.getUint32(cursor + 42, true),
    })
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/** 解出一个 ZIP 部件（store 或 deflate），带解压后大小上限。 */
export function extractEntry(bytes: Uint8Array, view: DataView, entry: ZipEntryRef): Uint8Array {
  if (entry.uncompressedSize > XLSX_LIMITS.maxPartBytes) {
    throw new Error(`工作簿部件 ${entry.name} 解压后过大（上限 ${Math.floor(XLSX_LIMITS.maxPartBytes / 1024 / 1024)} MB）`)
  }
  const local = entry.localOffset
  if (local + 30 > bytes.length) throw new Error(`不是有效的 XLSX：${entry.name} 头部越界`)
  const nameLength = view.getUint16(local + 26, true)
  const extraLength = view.getUint16(local + 28, true)
  const start = local + 30 + nameLength + extraLength
  const raw = bytes.subarray(start, start + entry.compressedSize)
  if (entry.method === 0) return raw
  if (entry.method === 8) {
    const inflated = new Uint8Array(inflateRawSync(raw))
    if (inflated.length > XLSX_LIMITS.maxPartBytes) throw new Error(`工作簿部件 ${entry.name} 解压后过大`)
    return inflated
  }
  throw new Error(`不支持的 ZIP 压缩方式 ${entry.method}（${entry.name}）`)
}

function openZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts = new Map<string, Uint8Array>()
  for (const entry of readCentralDirectory(bytes)) parts.set(entry.name, extractEntry(bytes, view, entry))
  return parts
}

function readText(parts: Map<string, Uint8Array>, name: string): string | null {
  const data = parts.get(name)
  return data ? decoder.decode(data) : null
}

function sharedStrings(xml: string | null): string[] {
  if (!xml) return []
  const out: string[] = []
  for (const item of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    out.push(richText(item[1] ?? ''))
  }
  return out
}

/** 拼接 `<si>` / `<is>` 里所有 `<t>`，富文本按顺序连成纯文本。 */
function richText(xml: string): string {
  let text = ''
  for (const part of xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) text += decodeXml(part[1] ?? '')
  return text
}

function cellValue(type: string | null, body: string, table: string[]): CellPrimitive {
  if (type === 'inlineStr') {
    const inline = body.match(/<is>([\s\S]*?)<\/is>/)
    return inline?.[1] ? richText(inline[1]) : null
  }
  const raw = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1]
  if (raw === undefined) return null
  const text = decodeXml(raw)
  if (type === 's') {
    const index = Number(text)
    return Number.isInteger(index) ? table[index] ?? null : null
  }
  if (type === 'str' || type === 'e' || type === 'd') return text
  if (type === 'b') return text === '1' || text.toLowerCase() === 'true'
  if (!text) return null
  const numeric = Number(text)
  return Number.isFinite(numeric) ? numeric : text
}

/* ------------------------------ 样式：读 ------------------------------ */

/** ARGB / RGB 颜色转为 `#RRGGBB`；无法识别时返回 undefined。 */
export function normalizeColor(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const hex = raw.trim().replace(/^#/, '').toUpperCase()
  if (/^[0-9A-F]{8}$/.test(hex)) return `#${hex.slice(2)}`
  if (/^[0-9A-F]{6}$/.test(hex)) return `#${hex}`
  if (/^[0-9A-F]{3}$/.test(hex)) return `#${hex.split('').map(char => char + char).join('')}`
  return undefined
}

interface RawStyles {
  fonts: Array<{ bold?: boolean; italic?: boolean; underline?: boolean; color?: string }>
  fills: Array<string | undefined>
  numFmts: Map<number, string>
  xfs: Array<{ fontId: number; fillId: number; numFmtId: number; align?: CellAlign }>
}

const BUILTIN_FORMATS: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%',
  11: '0.00E+00', 14: 'yyyy-mm-dd', 20: 'hh:mm', 21: 'hh:mm:ss', 22: 'yyyy-mm-dd hh:mm',
}

function readStyles(xml: string | null): RawStyles {
  const empty: RawStyles = { fonts: [], fills: [], numFmts: new Map(), xfs: [] }
  if (!xml) return empty
  const numFmts = new Map<number, string>()
  for (const match of xml.matchAll(/<numFmt\b([^>]*?)\/?>/g)) {
    const attrs = match[1] ?? ''
    const id = Number(attribute(attrs, 'numFmtId'))
    const code = attribute(attrs, 'formatCode')
    if (Number.isInteger(id) && code) numFmts.set(id, code)
  }
  const fonts: RawStyles['fonts'] = []
  const fontBlock = xml.match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/)?.[1] ?? ''
  for (const match of fontBlock.matchAll(/<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g)) {
    const body = match[1] ?? ''
    const color = normalizeColor(attribute(body.match(/<color\b([^>]*?)\/?>/)?.[1] ?? '', 'rgb'))
    fonts.push({
      ...(/<b\b(?![^>]*val="(?:0|false)")/.test(body) ? { bold: true } : {}),
      ...(/<i\b(?![^>]*val="(?:0|false)")/.test(body) ? { italic: true } : {}),
      ...(/<u\b(?![^>]*val="none")/.test(body) ? { underline: true } : {}),
      ...(color ? { color } : {}),
    })
  }
  const fills: Array<string | undefined> = []
  const fillBlock = xml.match(/<fills\b[^>]*>([\s\S]*?)<\/fills>/)?.[1] ?? ''
  for (const match of fillBlock.matchAll(/<fill\b[^>]*?(?:\/>|>([\s\S]*?)<\/fill>)/g)) {
    const body = match[1] ?? ''
    const pattern = body.match(/<patternFill\b([^>]*?)(?:\/>|>([\s\S]*?)<\/patternFill>)/)
    const patternAttrs = pattern?.[1] ?? ''
    const inner = pattern?.[2] ?? ''
    const fg = inner.match(/<fgColor\b([^>]*?)\/?>/)?.[1] ?? ''
    const solid = attribute(patternAttrs, 'patternType') === 'solid'
    fills.push(solid ? normalizeColor(attribute(fg, 'rgb')) : undefined)
  }
  const xfs: RawStyles['xfs'] = []
  const xfBlock = xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? ''
  for (const match of xfBlock.matchAll(/<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g)) {
    const attrs = match[1] ?? ''
    const body = match[2] ?? ''
    const horizontal = attribute(body.match(/<alignment\b([^>]*?)\/?>/)?.[1] ?? '', 'horizontal')
    const align: CellAlign | undefined = horizontal === 'center' || horizontal === 'right' || horizontal === 'left' ? horizontal : undefined
    xfs.push({
      fontId: Number(attribute(attrs, 'fontId') ?? '0') || 0,
      fillId: Number(attribute(attrs, 'fillId') ?? '0') || 0,
      numFmtId: Number(attribute(attrs, 'numFmtId') ?? '0') || 0,
      ...(align ? { align } : {}),
    })
  }
  return { fonts, fills, numFmts, xfs }
}

function styleAt(styles: RawStyles, index: number): CellStyle | undefined {
  const xf = styles.xfs[index]
  if (!xf) return undefined
  const font = styles.fonts[xf.fontId] ?? {}
  const fill = styles.fills[xf.fillId]
  const numberFormat = xf.numFmtId ? styles.numFmts.get(xf.numFmtId) ?? BUILTIN_FORMATS[xf.numFmtId] : undefined
  const style: CellStyle = {
    ...(font.bold ? { bold: true } : {}),
    ...(font.italic ? { italic: true } : {}),
    ...(font.underline ? { underline: true } : {}),
    ...(font.color ? { color: font.color } : {}),
    ...(fill ? { fill } : {}),
    ...(xf.align ? { align: xf.align } : {}),
    ...(numberFormat ? { numberFormat } : {}),
  }
  return Object.keys(style).length ? style : undefined
}

/* ------------------------------ 工作表：读 ------------------------------ */

function readColumnWidths(xml: string): number[] | undefined {
  const widths: Array<number | undefined> = []
  for (const match of xml.matchAll(/<col\b([^>]*?)\/?>/g)) {
    const attrs = match[1] ?? ''
    const width = Number(attribute(attrs, 'width') ?? '')
    if (!Number.isFinite(width) || width <= 0) continue
    const min = Math.max(1, Number(attribute(attrs, 'min') ?? '1') || 1)
    const max = Math.max(min, Number(attribute(attrs, 'max') ?? String(min)) || min)
    if (max - min > XLSX_LIMITS.maxColumns) continue
    for (let column = min; column <= max; column += 1) widths[column - 1] = Math.round(width * 100) / 100
  }
  return widths.length ? Array.from(widths, value => value ?? 8.43) : undefined
}

function readFrozen(xml: string): FrozenPane | undefined {
  const pane = xml.match(/<pane\b([^>]*?)\/>/)?.[1] ?? ''
  if (!pane || attribute(pane, 'state') !== 'frozen') return undefined
  const rows = Math.max(0, Math.floor(Number(attribute(pane, 'ySplit') ?? '0') || 0))
  const columns = Math.max(0, Math.floor(Number(attribute(pane, 'xSplit') ?? '0') || 0))
  return rows || columns ? { rows, columns } : undefined
}

function parseSheetXml(name: string, xml: string, table: string[], styles: RawStyles): ExcelSheet {
  const merges: string[] = []
  const mergeBlock = xml.match(/<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/)?.[1] ?? ''
  for (const merge of mergeBlock.matchAll(/<mergeCell\b[^>]*\sref="([^"]+)"/g)) {
    if (merge[1]) merges.push(merge[1].trim().toUpperCase())
  }

  const rows: ExcelCell[][] = []
  const rowHeights: Array<number | undefined> = []
  let cells = 0
  let lastCol = 0
  for (const rowMatch of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const attrs = rowMatch[1] ?? ''
    const rowNumber = Number(attribute(attrs, 'r') ?? '') || rows.length + 1
    if (rowNumber > XLSX_LIMITS.maxRows) throw new Error(`工作表「${name}」超过行数上限 ${XLSX_LIMITS.maxRows}`)
    const height = Number(attribute(attrs, 'ht') ?? '')
    if (Number.isFinite(height) && height > 0) rowHeights[rowNumber - 1] = height
    const body = rowMatch[2] ?? ''
    const row: ExcelCell[] = []
    let column = 0
    for (const cellMatch of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const cellAttrs = cellMatch[1] ?? ''
      const ref = attribute(cellAttrs, 'r')
      const parsed = ref ? parseA1(ref) : null
      column = parsed ? parsed.column : column + 1
      if (column > XLSX_LIMITS.maxColumns) throw new Error(`工作表「${name}」超过列数上限 ${XLSX_LIMITS.maxColumns}`)
      lastCol = Math.max(lastCol, column)
      cells += 1
      if (cells > XLSX_LIMITS.maxCells) throw new Error(`工作表「${name}」单元格超过上限 ${XLSX_LIMITS.maxCells}`)
      const bodyXml = cellMatch[2] ?? ''
      const value = cellValue(attribute(cellAttrs, 't'), bodyXml, table)
      const formula = bodyXml.match(/<f\b[^>]*>([\s\S]*?)<\/f>/)?.[1]
      const text = formula === undefined ? '' : decodeXml(formula)
      const style = styleAt(styles, Number(attribute(cellAttrs, 's') ?? '0') || 0)
      row[column - 1] = {
        value,
        ...(text ? { formula: text } : {}),
        ...(style ? { style } : {}),
      }
    }
    while (row.length < lastCol) row.push({ value: null })
    rows[rowNumber - 1] = row
  }
  for (let index = 0; index < rows.length; index += 1) {
    if (!rows[index]) rows[index] = []
  }
  for (const row of rows) while (row.length < lastCol) row.push({ value: null })
  const columnWidths = readColumnWidths(xml)
  const heights = rowHeights.length ? Array.from(rowHeights, value => value ?? 15) : undefined
  const frozen = readFrozen(xml)
  return {
    id: randomUUID(),
    name,
    rows,
    merges,
    ...(columnWidths ? { columnWidths } : {}),
    ...(heights ? { rowHeights: heights } : {}),
    ...(frozen ? { frozen } : {}),
  }
}

function resolveTarget(target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  return `xl/${target.replace(/^\.\//, '')}`
}

/**
 * 读取 .xlsx 字节。
 * @param bytes 完整文件字节。
 * @returns 按 workbook.xml 顺序排列的工作表与元信息；宏只做标记，不执行。
 */
export function readXlsx(bytes: Uint8Array): XlsxReadResult {
  const parts = openZip(bytes)
  const workbook = readText(parts, 'xl/workbook.xml')
  if (!workbook) throw new Error('不是有效的 XLSX：缺少 xl/workbook.xml')
  const contentTypes = readText(parts, '[Content_Types].xml') ?? ''
  const hasMacros = parts.has('xl/vbaProject.bin') || /macroEnabled/i.test(contentTypes)
  const table = sharedStrings(readText(parts, 'xl/sharedStrings.xml'))
  const styles = readStyles(readText(parts, 'xl/styles.xml'))

  const rels = new Map<string, string>()
  const relsXml = readText(parts, 'xl/_rels/workbook.xml.rels') ?? ''
  for (const rel of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const attrs = rel[1] ?? ''
    const id = attribute(attrs, 'Id')
    const target = attribute(attrs, 'Target')
    if (id && target) rels.set(id, target)
  }

  const sheetTags: Array<{ name: string; target: string | null }> = []
  for (const sheet of workbook.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const attrs = sheet[1] ?? ''
    const name = attribute(attrs, 'name')
    if (!name) continue
    const relId = attribute(attrs, 'r:id')
    sheetTags.push({ name, target: relId ? rels.get(relId) ?? null : null })
  }

  const sheets: ExcelSheet[] = []
  for (const [index, tag] of sheetTags.entries()) {
    const candidates = [
      tag.target ? resolveTarget(tag.target) : null,
      `xl/worksheets/sheet${index + 1}.xml`,
    ].filter((item): item is string => Boolean(item))
    const xml = candidates.map(candidate => readText(parts, candidate)).find((item): item is string => Boolean(item))
    sheets.push(xml ? parseSheetXml(tag.name, xml, table, styles) : { id: randomUUID(), name: tag.name, rows: [], merges: [] })
  }
  if (!sheets.length) throw new Error('工作簿里没有可读的工作表')

  const meta: XlsxMeta = { sheetCount: sheets.length, sharedStringCount: table.length, hasMacros }
  return { sheets, meta }
}

/* ------------------------------ 样式：写 ------------------------------ */

type CellLike = ExcelCell

function styleOf(cell: CellLike | undefined): CellStyle | undefined {
  return cell?.style
}

function argb(color: string | undefined): string | null {
  const normalized = normalizeColor(color)
  return normalized ? `FF${normalized.slice(1)}` : null
}

function styleKey(style: CellStyle): string {
  return JSON.stringify({
    bold: style.bold === true,
    italic: style.italic === true,
    underline: style.underline === true,
    color: normalizeColor(style.color) ?? '',
    fill: normalizeColor(style.fill) ?? '',
    align: style.align ?? '',
    numberFormat: style.numberFormat ?? '',
  })
}

/** 写出时按需累积的样式表：相同样式共用一个 xf 索引。 */
export interface StyleTable {
  indexOf(style: CellStyle | undefined): number
  toXml(): string
}

/**
 * 创建样式表：先由单元格索引登记，再由 {@link StyleTable.toXml} 生成 styles.xml。
 * @returns 可索引、可序列化的样式表。
 */
export function createStyleTable(): StyleTable {
  const fonts: string[] = ['<font><sz val="11"/><name val="Calibri"/></font>']
  const fills: string[] = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>']
  const numFmts: Array<{ id: number; code: string }> = []
  const xfs: Array<{ fontId: number; fillId: number; numFmtId: number; align?: CellAlign }> = [
    { fontId: 0, fillId: 0, numFmtId: 0 },
  ]
  const index = new Map<string, number>([['default', 0]])

  const fontOf = (style: CellStyle): number => {
    const color = argb(style.color)
    const xml = `<font>${style.bold ? '<b/>' : ''}${style.italic ? '<i/>' : ''}${style.underline ? '<u/>' : ''}${color ? `<color rgb="${color}"/>` : ''}<sz val="11"/><name val="Calibri"/></font>`
    const existing = fonts.indexOf(xml)
    if (existing >= 0) return existing
    fonts.push(xml)
    return fonts.length - 1
  }
  const fillOf = (style: CellStyle): number => {
    const color = argb(style.fill)
    if (!color) return 0
    const xml = `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`
    const existing = fills.indexOf(xml)
    if (existing >= 0) return existing
    fills.push(xml)
    return fills.length - 1
  }
  const numFmtOf = (style: CellStyle): number => {
    if (!style.numberFormat) return 0
    const existing = numFmts.find(item => item.code === style.numberFormat)
    if (existing) return existing.id
    const id = 164 + numFmts.length
    numFmts.push({ id, code: style.numberFormat })
    return id
  }

  return {
    indexOf(style) {
      if (!style || !Object.keys(style).length) return 0
      const key = styleKey(style)
      const cached = index.get(key)
      if (cached !== undefined) return cached
      const xf = {
        fontId: fontOf(style),
        fillId: fillOf(style),
        numFmtId: numFmtOf(style),
        ...(style.align ? { align: style.align } : {}),
      }
      xfs.push(xf)
      const created = xfs.length - 1
      index.set(key, created)
      return created
    },
    toXml() {
      const numFmtXml = numFmts.length
        ? `<numFmts count="${numFmts.length}">${numFmts.map(item => `<numFmt numFmtId="${item.id}" formatCode="${escapeXml(item.code)}"/>`).join('')}</numFmts>`
        : ''
      const xfXml = xfs.map((xf) => {
        const attrs = `numFmtId="${xf.numFmtId}" fontId="${xf.fontId}" fillId="${xf.fillId}" borderId="0" xfId="0"${xf.numFmtId ? ' applyNumberFormat="1"' : ''}${xf.fontId ? ' applyFont="1"' : ''}${xf.fillId >= 2 ? ' applyFill="1"' : ''}`
        return xf.align
          ? `<xf ${attrs} applyAlignment="1"><alignment horizontal="${xf.align}"/></xf>`
          : `<xf ${attrs}/>`
      }).join('')
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${numFmtXml}<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfXml}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
    },
  }
}

/* ------------------------------ 工作表：写 ------------------------------ */

function numberText(value: number): string {
  if (!Number.isFinite(value)) throw new Error('单元格数值必须是有限数字')
  return String(value)
}

function cellXml(ref: string, cell: CellLike, styles: StyleTable): string {
  const value = cell.value
  const formula = cell.formula?.replace(/^\s*=/, '').trim()
  const styleIndex = styles.indexOf(styleOf(cell))
  const styleAttr = styleIndex ? ` s="${styleIndex}"` : ''
  if (formula) {
    const inner = `<f>${escapeXml(formula)}</f>`
    if (typeof value === 'number') return `<c r="${ref}"${styleAttr}>${inner}<v>${numberText(value)}</v></c>`
    if (typeof value === 'boolean') return `<c r="${ref}"${styleAttr} t="b">${inner}<v>${value ? 1 : 0}</v></c>`
    if (typeof value === 'string' && value) return `<c r="${ref}"${styleAttr} t="str">${inner}<v>${escapeXml(value)}</v></c>`
    return `<c r="${ref}"${styleAttr}>${inner}</c>`
  }
  if (value === null) return styleAttr ? `<c r="${ref}"${styleAttr}/>` : ''
  if (typeof value === 'number') return `<c r="${ref}"${styleAttr}><v>${numberText(value)}</v></c>`
  if (typeof value === 'boolean') return `<c r="${ref}"${styleAttr} t="b"><v>${value ? 1 : 0}</v></c>`
  if (!value) return styleAttr ? `<c r="${ref}"${styleAttr}/>` : ''
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
}

/** 列宽按连续等宽段分组合并，避免 256 个 `<col>`。 */
function columnsXml(widths: number[]): string {
  const runs: string[] = []
  let start = 0
  while (start < widths.length) {
    const width = widths[start] ?? 8.43
    let end = start
    while (end + 1 < widths.length && widths[end + 1] === width) end += 1
    runs.push(`<col min="${start + 1}" max="${end + 1}" width="${width}" customWidth="1"/>`)
    start = end + 1
  }
  return runs.length ? `<cols>${runs.join('')}</cols>` : ''
}

function sheetXml(sheet: ExcelSheet, styles: StyleTable): string {
  const rows: string[] = []
  for (const [rowIndex, row] of sheet.rows.entries()) {
    const cells = row.map((cell, column) => cellXml(formatA1(rowIndex + 1, column + 1), cell, styles)).filter(Boolean)
    const height = sheet.rowHeights?.[rowIndex]
    if (!cells.length && !height) continue
    const heightAttr = height && height > 0 ? ` ht="${height}" customHeight="1"` : ''
    rows.push(`<row r="${rowIndex + 1}"${heightAttr}>${cells.join('')}</row>`)
  }
  const lastRow = sheet.rows.length
  const lastColumn = sheet.rows.reduce((max, row) => Math.max(max, row.length), 0)
  const dimension = lastRow && lastColumn ? `A1:${formatA1(lastRow, lastColumn)}` : 'A1'
  const frozen = sheet.frozen && (sheet.frozen.rows > 0 || sheet.frozen.columns > 0)
    ? `<sheetViews><sheetView workbookViewId="0"><pane${sheet.frozen.columns ? ` xSplit="${sheet.frozen.columns}"` : ''}${sheet.frozen.rows ? ` ySplit="${sheet.frozen.rows}"` : ''} topLeftCell="${formatA1(sheet.frozen.rows + 1, sheet.frozen.columns + 1)}" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>`
    : ''
  const merges = sheet.merges.length
    ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map(ref => `<mergeCell ref="${escapeXml(ref)}"/>`).join('')}</mergeCells>`
    : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="${dimension}"/>${frozen}${columnsXml(sheet.columnWidths ?? [])}<sheetData>${rows.join('')}</sheetData>${merges}</worksheet>`
}

/**
 * 写出最小可打开的 XLSX：内联字符串、数字、布尔、带缓存值的公式、合并单元格、
 * 列宽、行高、冻结窗格与基础样式。
 * @param sheets 工作表模型；名称必须唯一且非空。
 * @returns 完整 .xlsx 文件字节。
 */
export function buildXlsx(sheets: ExcelSheet[]): Uint8Array {
  if (!sheets.length) throw new Error('至少需要一张工作表才能导出')
  const names = new Set<string>()
  for (const sheet of sheets) {
    if (!sheet.name.trim()) throw new Error('工作表名不能为空')
    if (names.has(sheet.name)) throw new Error(`工作表名重复：${sheet.name}`)
    names.add(sheet.name)
  }
  const styles = createStyleTable()
  const sheetEntries = sheets.map((sheet, index) => ({
    name: `xl/worksheets/sheet${index + 1}.xml`,
    data: encoder.encode(sheetXml(sheet, styles)),
  }))
  const sheetTags = sheets
    .map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join('')
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetTags}</sheets></workbook>`
  const styleRelId = `rId${sheets.length + 1}`
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
  .map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`)
  .join('')}<Relationship Id="${styleRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
  .map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
  .join('')}</Types>`
  return zipStore([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rootRels) },
    { name: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRels) },
    { name: 'xl/styles.xml', data: encoder.encode(styles.toXml()) },
    ...sheetEntries,
  ])
}
