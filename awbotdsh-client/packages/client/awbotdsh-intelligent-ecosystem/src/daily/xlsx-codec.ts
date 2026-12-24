/**
 * 零依赖 XLSX 读写：ZIP 中央目录 + inflateRaw 读，zipStore 写。
 * 覆盖数据面与常用版式：值、公式（含缓存值）、内联/共享字符串、布尔、合并单元格、
 * 列宽 / 行高、冻结窗格与基础单元格样式（粗体、斜体、下划线、颜色、填充、对齐、数字格式）；
 * 图表、数据透视、宏一律不解析、不执行。
 */
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { escapeXml } from '../shared/xml.ts'
import { inflateRawSync } from 'node:zlib'
import type {
  CellAlign,
  CellPrimitive,
  CellStyle,
  ConditionalFormatStyle,
  DataValidationOperator,
  DataValidationType,
  ExcelCell,
  ExcelCellComment,
  ExcelChart,
  ExcelChartSeries,
  ExcelChartType,
  ExcelConditionalFormat,
  ExcelDataValidation,
  ExcelFilterRule,
  ExcelFilterState,
  ExcelSheet,
  FilterOperator,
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
  dxfs: ConditionalFormatStyle[]
}

const BUILTIN_FORMATS: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%',
  11: '0.00E+00', 14: 'yyyy-mm-dd', 20: 'hh:mm', 21: 'hh:mm:ss', 22: 'yyyy-mm-dd hh:mm',
}

function readStyles(xml: string | null): RawStyles {
  const empty: RawStyles = { fonts: [], fills: [], numFmts: new Map(), xfs: [], dxfs: [] }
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
  const dxfs: ConditionalFormatStyle[] = []
  const dxfBlock = xml.match(/<dxfs\b[^>]*>([\s\S]*?)<\/dxfs>/)?.[1] ?? ''
  for (const match of dxfBlock.matchAll(/<dxf\b[^>]*>([\s\S]*?)<\/dxf>/g)) {
    const body = match[1] ?? ''
    const fontBody = body.match(/<font\b[^>]*>([\s\S]*?)<\/font>/)?.[1] ?? ''
    const fontColor = normalizeColor(attribute(fontBody.match(/<color\b([^>]*?)\/?>/)?.[1] ?? '', 'rgb'))
    const bold = /<b\b(?![^>]*val="(?:0|false)")/.test(fontBody)
    const fillBody = body.match(/<fill\b[^>]*>([\s\S]*?)<\/fill>/)?.[1] ?? ''
    const fg = fillBody.match(/<fgColor\b([^>]*?)\/?>/)?.[1] ?? ''
    const bg = fillBody.match(/<bgColor\b([^>]*?)\/?>/)?.[1] ?? ''
    const fill = normalizeColor(attribute(fg, 'rgb')) ?? normalizeColor(attribute(bg, 'rgb'))
    dxfs.push({
      ...(fill ? { fill } : {}),
      ...(fontColor ? { color: fontColor } : {}),
      ...(bold ? { bold: true } : {}),
    })
  }
  return { fonts, fills, numFmts, xfs, dxfs }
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

function resolvePart(basePart: string, target: string): string {
  if (target.startsWith('/')) return target.replace(/^\/+/, '')
  return posix.normalize(posix.join(posix.dirname(basePart), target))
}

function relsOf(parts: Map<string, Uint8Array>, part: string): Map<string, { target: string; type: string }> {
  const out = new Map<string, { target: string; type: string }>()
  const xml = readText(parts, posix.join(posix.dirname(part), '_rels', `${posix.basename(part)}.rels`))
  if (!xml) return out
  for (const match of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = match[0]
    const id = attribute(tag, 'Id')
    const target = attribute(tag, 'Target')
    if (id && target) out.set(id, { target, type: attribute(tag, 'Type') ?? '' })
  }
  return out
}

function parseComments(parts: Map<string, Uint8Array>, sheetPart: string): Map<string, ExcelCellComment> {
  const out = new Map<string, ExcelCellComment>()
  const rel = [...relsOf(parts, sheetPart).values()].find(item => item.type.endsWith('/comments'))
  if (!rel) return out
  const xml = readText(parts, resolvePart(sheetPart, rel.target))
  if (!xml) return out
  const authors = [...xml.matchAll(/<author\b[^>]*>([\s\S]*?)<\/author>/g)].map(match => decodeXml(match[1] ?? ''))
  for (const match of xml.matchAll(/<comment\b([^>]*)>([\s\S]*?)<\/comment>/g)) {
    const ref = attribute(match[1] ?? '', 'ref')?.toUpperCase()
    if (!ref) continue
    const authorId = Number(attribute(match[1] ?? '', 'authorId') ?? '')
    const text = [...(match[2] ?? '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(item => decodeXml(item[1] ?? '')).join('').trim()
    if (!text) continue
    const author = Number.isInteger(authorId) ? authors[authorId] : undefined
    out.set(ref, { text: text.slice(0, 2000), ...(author ? { author } : {}) })
  }
  return out
}

function parseCharts(parts: Map<string, Uint8Array>, sheetPart: string): ExcelChart[] {
  const out: ExcelChart[] = []
  const drawingRel = [...relsOf(parts, sheetPart).values()].find(item => item.type.endsWith('/drawing'))
  if (!drawingRel) return out
  const drawingPath = resolvePart(sheetPart, drawingRel.target)
  const drawingXml = readText(parts, drawingPath)
  if (!drawingXml) return out
  const documentRels = relsOf(parts, drawingPath)
  const anchorPattern = new RegExp(
    '<xdr:twoCellAnchor\\b[\\s\\S]*?</xdr:twoCellAnchor>|<xdr:oneCellAnchor\\b[\\s\\S]*?</xdr:oneCellAnchor>', 'g')
  for (const anchor of drawingXml.matchAll(anchorPattern)) {
    const chartRelId = anchor[0].match(/<c:chart\b[^>]*r:id="([^"]+)"/)?.[1]
    if (!chartRelId) continue
    const rel = documentRels.get(chartRelId)
    if (!rel) continue
    const chartPath = resolvePart(drawingPath, rel.target)
    const chartXml = readText(parts, chartPath)
    if (!chartXml) continue
    const kindMatch = chartXml.match(/<c:(barChart|lineChart|pieChart|areaChart|scatterChart)\b[^>]*>/)
    if (!kindMatch) continue
    const barDir = chartXml.match(/<c:barDir\b[^>]*val="([^"]+)"/)?.[1]
    const type: ExcelChartType = kindMatch[1] === 'barChart'
      ? (barDir === 'bar' ? 'bar' : 'column')
      : kindMatch[1] === 'lineChart' ? 'line'
        : kindMatch[1] === 'pieChart' ? 'pie'
          : kindMatch[1] === 'areaChart' ? 'area' : 'scatter'
    const title = [...chartXml.matchAll(/<c:title\b[\s\S]*?<\/c:title>/g)]
      .flatMap(match => [...match[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(item => decodeXml(item[1] ?? '')))
      .join('').trim()
    const series: ExcelChartSeries[] = []
    let categoryRange = ''
    for (const ser of chartXml.matchAll(/<c:ser\b[\s\S]*?<\/c:ser>/g)) {
      const serXml = ser[0]
      const name = serXml.match(/<c:tx>[\s\S]*?<c:f>([\s\S]*?)<\/c:f>/)?.[1] ?? ''
      const cat = serXml.match(/<c:cat>[\s\S]*?<c:f>([\s\S]*?)<\/c:f>/)?.[1]
        ?? serXml.match(/<c:xVal>[\s\S]*?<c:f>([\s\S]*?)<\/c:f>/)?.[1]
      const val = serXml.match(/<c:val>[\s\S]*?<c:f>([\s\S]*?)<\/c:f>/)?.[1]
        ?? serXml.match(/<c:yVal>[\s\S]*?<c:f>([\s\S]*?)<\/c:f>/)?.[1]
      if (cat && !categoryRange) categoryRange = cleanChartRef(decodeXml(cat))
      if (!val) continue
      series.push({ ...(name ? { name: decodeXml(name) } : {}), range: cleanChartRef(decodeXml(val)) })
    }
    if (!series.length) continue
    const off = anchor[0].match(/<xdr:off\b[^>]*>/)?.[0] ?? ''
    const ext = anchor[0].match(/<xdr:ext\b[^>]*>/)?.[0] ?? ''
    const px = (tag: string, name: string, fallback: number): number => {
      const raw = Number(attribute(tag, name) ?? '')
      return Number.isFinite(raw) ? Math.round(raw / 9525) : fallback
    }
    out.push({
      id: randomUUID(), type, title: title || '图表', categoryRange: categoryRange || 'A2:A10', series,
      x: px(off, 'x', 0), y: px(off, 'y', 0), w: Math.max(60, px(ext, 'cx', 480)), h: Math.max(40, px(ext, 'cy', 300)),
    })
  }
  return out
}

function cleanChartRef(raw: string): string {
  const trimmed = raw.trim().replace(/^'/, '').replace(/^.*!/, '')
  const parts = trimmed.split(':').map(part => part.replace(/\$/g, '').toUpperCase())
  return parts.join(':')
}

function parseDataValidations(xml: string): ExcelDataValidation[] {
  const out: ExcelDataValidation[] = []
  for (const match of xml.matchAll(/<dataValidation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/dataValidation>)/g)) {
    const attrs = match[1] ?? ''
    const typeRaw = attribute(attrs, 'type') ?? ''
    const type: DataValidationType = typeRaw === 'list' || typeRaw === 'whole' || typeRaw === 'decimal' || typeRaw === 'textLength' || typeRaw === 'custom'
      ? typeRaw : 'custom'
    const body = match[2] ?? ''
    const formulas = [...body.matchAll(/<formula\d?\b[^>]*>([\s\S]*?)<\/formula\d?>/g)].map(item => decodeXml(item[1] ?? ''))
    const sqref = (attribute(attrs, 'sqref') ?? '').trim().split(/\s+/).filter(Boolean)
    const operator = attribute(attrs, 'operator')
    const values = type === 'list' && formulas[0]
      ? formulas[0].replace(/^"|"$/g, '').split(',').map(item => item.trim()).filter(Boolean)
      : undefined
    const errorText = attribute(attrs, 'error')
    const promptText = attribute(attrs, 'prompt')
    for (const range of sqref) {
      const rule: ExcelDataValidation = {
        range: range.toUpperCase(), type,
        ...(operator ? { operator: operator as DataValidationOperator } : {}),
        ...(formulas[0] && type !== 'list' ? { formula1: formulas[0] } : {}),
        ...(formulas[1] ? { formula2: formulas[1] } : {}),
        ...(values?.length ? { values } : {}),
        ...(attribute(attrs, 'allowBlank') === '1' ? { allowBlank: true } : {}),
        ...(errorText ? { error: errorText } : {}),
        ...(promptText ? { prompt: promptText } : {}),
      }
      out.push(rule)
    }
  }
  return out
}

function parseFilter(xml: string): ExcelFilterState | undefined {
  const tag = xml.match(/<autoFilter\b([^>]*?)(?:\/>|>([\s\S]*?)<\/autoFilter>)/)
  if (!tag) return undefined
  const range = (attribute(tag[1] ?? '', 'ref') ?? '').toUpperCase()
  if (!range) return undefined
  const rules: ExcelFilterRule[] = []
  for (const col of (tag[2] ?? '').matchAll(/<filterColumn\b([^>]*?)(?:\/>|>([\s\S]*?)<\/filterColumn>)/g)) {
    const colId = Number(attribute(col[1] ?? '', 'colId') ?? '')
    if (!Number.isInteger(colId) || colId < 0) continue
    const column = columnName(colId + 1)
    for (const filter of (col[2] ?? '').matchAll(/<filter\b[^>]*val="([^"]*)"[^>]*\/>/g)) {
      const value = decodeXml(filter[1] ?? '')
      rules.push({ column, operator: 'equals', value })
    }
    const custom = (col[2] ?? '').match(/<customFilter\b([^>]*?)(?:\/>|>([\s\S]*?)<\/customFilter>)/)
    if (custom) {
      const op = attribute(custom[1] ?? '', 'operator') ?? 'equal'
      const val = decodeXml(custom[1]?.match(/\bval="([^"]*)"/)?.[1] ?? '')
      const operator: FilterOperator = op === 'notEqual' ? 'notEquals' : op === 'greaterThan' ? 'greaterThan' : op === 'lessThan' ? 'lessThan' : 'equals'
      if (val) rules.push({ column, operator, value: /^-?\d+(?:\.\d+)?$/.test(val) ? Number(val) : val })
    }
  }
  return { range, rules, hasHeader: true }
}

function parseSheetXml(
  name: string,
  xml: string,
  table: string[],
  styles: RawStyles,
  extras?: { comments?: Map<string, ExcelCellComment>; charts?: ExcelChart[] },
): ExcelSheet {
  const merges: string[] = []
  const mergeBlock = xml.match(/<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/)?.[1] ?? ''
  for (const merge of mergeBlock.matchAll(/<mergeCell\b[^>]*\sref="([^"]+)"/g)) {
    if (merge[1]) merges.push(merge[1].trim().toUpperCase())
  }

  const rows: ExcelCell[][] = []
  const rowHeights: Array<number | undefined> = []
  const hiddenRows: number[] = []
  let cells = 0
  let lastCol = 0
  for (const rowMatch of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const attrs = rowMatch[1] ?? ''
    const rowNumber = Number(attribute(attrs, 'r') ?? '') || rows.length + 1
    if (rowNumber > XLSX_LIMITS.maxRows) throw new Error(`工作表「${name}」超过行数上限 ${XLSX_LIMITS.maxRows}`)
    if (attribute(attrs, 'hidden') === '1' || attribute(attrs, 'hidden') === 'true') hiddenRows.push(rowNumber)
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
  if (extras?.comments?.size) {
    for (const [ref, comment] of extras.comments) {
      const parsed = parseA1(ref)
      if (!parsed) continue
      const cell = rows[parsed.row - 1]?.[parsed.column - 1] ?? { value: null }
      cell.comment = comment
      const targetRow = rows[parsed.row - 1] ?? []
      while (targetRow.length < parsed.column) targetRow.push({ value: null })
      targetRow[parsed.column - 1] = cell
      rows[parsed.row - 1] = targetRow
      lastCol = Math.max(lastCol, parsed.column)
    }
  }
  const validations = parseDataValidations(xml)
  const filter = parseFilter(xml)
  const conditionalFormats: ExcelConditionalFormat[] = []
  for (const block of xml.matchAll(/<conditionalFormatting\b([^>]*)>([\s\S]*?)<\/conditionalFormatting>/g)) {
    const sqref = attribute(block[1] ?? '', 'sqref') ?? ''
    const ranges = sqref.trim().split(/\s+/).filter(Boolean).slice(0, 20)
    if (!ranges.length) continue
    for (const ruleMatch of (block[2] ?? '').matchAll(/<cfRule\b([^>]*?)(?:\/>|>([\s\S]*?)<\/cfRule>)/g)) {
      const attrs = ruleMatch[1] ?? ''
      const dxfId = Number(attribute(attrs, 'dxfId') ?? '')
      const style = Number.isInteger(dxfId) ? styles.dxfs[dxfId] : undefined
      if (!style || !Object.keys(style).length) continue
      const type = attribute(attrs, 'type') ?? ''
      const operator = attribute(attrs, 'operator') ?? ''
      const body = ruleMatch[2] ?? ''
      const formulas = [...body.matchAll(/<formula\b[^>]*>([\s\S]*?)<\/formula>/g)].map(match => decodeXml(match[1] ?? '').trim())
      let base: Omit<ExcelConditionalFormat, 'range'> | null = null
      if ((type === 'containsText' && operator === 'containsText') || operator === 'containsText') {
        const text = attribute(attrs, 'text') ?? ''
        if (text) base = { condition: 'textContains', text, style }
      } else if (type === 'cellIs') {
        const value = Number(formulas[0])
        if (operator === 'greaterThan' && Number.isFinite(value)) base = { condition: 'cellGreater', value, style }
        else if (operator === 'lessThan' && Number.isFinite(value)) base = { condition: 'cellLess', value, style }
        else if (operator === 'equal' && Number.isFinite(value)) base = { condition: 'cellEqual', value, style }
        else if (operator === 'between' && Number.isFinite(value) && Number.isFinite(Number(formulas[1]))) {
          base = { condition: 'between', min: Math.min(value, Number(formulas[1])), max: Math.max(value, Number(formulas[1])), style }
        }
      } else if (type === 'duplicateValues') {
        base = { condition: 'duplicate', style }
      }
      if (!base) continue
      for (const range of ranges) conditionalFormats.push({ range: range.toUpperCase(), ...base })
    }
  }
  return {
    id: randomUUID(),
    name,
    rows,
    merges,
    ...(columnWidths ? { columnWidths } : {}),
    ...(heights ? { rowHeights: heights } : {}),
    ...(frozen ? { frozen } : {}),
    ...(conditionalFormats.length ? { conditionalFormats } : {}),
    ...(validations.length ? { validations } : {}),
    ...(filter ? { filter } : {}),
    ...(hiddenRows.length ? { hiddenRows } : {}),
    ...(extras?.charts?.length ? { charts: extras.charts } : {}),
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
    const candidatePath = candidates.find(candidate => parts.has(candidate))
    const xml = candidatePath ? readText(parts, candidatePath) : null
    if (!xml || !candidatePath) {
      sheets.push({ id: randomUUID(), name: tag.name, rows: [], merges: [] })
      continue
    }
    const comments = parseComments(parts, candidatePath)
    const charts = parseCharts(parts, candidatePath)
    sheets.push(parseSheetXml(tag.name, xml, table, styles, {
      ...(comments.size ? { comments } : {}),
      ...(charts.length ? { charts } : {}),
    }))
  }
  if (!sheets.length) throw new Error('工作簿里没有可读的工作表')

  const meta: XlsxMeta = { sheetCount: sheets.length, sharedStringCount: table.length, hasMacros }
  const definedNames: Record<string, string> = {}
  for (const item of workbook.matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g)) {
    const name = attribute(item[1] ?? '', 'name')
    const ref = (item[2] ?? '').trim()
    if (name && ref && !attribute(item[1] ?? '', 'localSheetId')) definedNames[name] = ref
  }
  return { sheets, meta, ...(Object.keys(definedNames).length ? { definedNames } : {}) }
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
  dxfIndexOf(style: ConditionalFormatStyle): number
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
  const dxfs: string[] = []
  const dxfIndexes = new Map<string, number>()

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
    dxfIndexOf(style) {
      const key = JSON.stringify({ fill: normalizeColor(style.fill) ?? '', color: normalizeColor(style.color) ?? '', bold: style.bold === true })
      const cached = dxfIndexes.get(key)
      if (cached !== undefined) return cached
      const color = argb(style.color)
      const fill = argb(style.fill)
      const font = color || style.bold
        ? `<font>${style.bold ? '<b/>' : ''}${color ? `<color rgb="${color}"/>` : ''}</font>`
        : ''
      const fillXml = fill
        ? `<fill><patternFill patternType="solid"><fgColor rgb="${fill}"/><bgColor indexed="64"/></patternFill></fill>`
        : ''
      dxfs.push(`<dxf>${font}${fillXml}</dxf>`)
      const created = dxfs.length - 1
      dxfIndexes.set(key, created)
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
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${numFmtXml}<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfXml}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>${dxfs.length ? `<dxfs count="${dxfs.length}">${dxfs.join('')}</dxfs>` : ''}</styleSheet>`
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

function conditionalFormatsXml(rules: ExcelConditionalFormat[] | undefined, styles: StyleTable): string {
  if (!rules?.length) return ''
  const grouped = new Map<string, string[]>()
  let priority = 1
  for (const rule of rules) {
    const dxfId = styles.dxfIndexOf(rule.style)
    let xml = ''
    if (rule.condition === 'textContains' && rule.text) {
      const firstCell = (rule.range.split(':')[0] ?? 'A1').replace(/\$/g, '')
      const escapedText = rule.text.replace(/"/g, '""')
      xml = `<cfRule type="containsText" dxfId="${dxfId}" priority="${priority}" operator="containsText" text="${escapeXml(rule.text)}">`
        + `<formula>NOT(ISERROR(SEARCH("${escapeXml(escapedText)}",${firstCell})))</formula></cfRule>`
    } else if ((rule.condition === 'cellGreater' || rule.condition === 'cellLess' || rule.condition === 'cellEqual') && rule.value !== undefined) {
      const operator = rule.condition === 'cellGreater' ? 'greaterThan' : rule.condition === 'cellLess' ? 'lessThan' : 'equal'
      xml = `<cfRule type="cellIs" dxfId="${dxfId}" priority="${priority}" operator="${operator}"><formula>${rule.value}</formula></cfRule>`
    } else if (rule.condition === 'between' && rule.min !== undefined && rule.max !== undefined) {
      xml = `<cfRule type="cellIs" dxfId="${dxfId}" priority="${priority}" operator="between"><formula>${rule.min}</formula><formula>${rule.max}</formula></cfRule>`
    } else if (rule.condition === 'duplicate') {
      xml = `<cfRule type="duplicateValues" dxfId="${dxfId}" priority="${priority}"/>`
    }
    priority += 1
    if (!xml) continue
    const list = grouped.get(rule.range) ?? []
    list.push(xml)
    grouped.set(rule.range, list)
  }
  return [...grouped.entries()].map(([range, list]) =>
    `<conditionalFormatting sqref="${escapeXml(range)}">${list.join('')}</conditionalFormatting>`).join('')
}

function dataValidationsXml(validations: ExcelDataValidation[] | undefined): string {
  if (!validations?.length) return ''
  const items = validations.map((rule) => {
    const attrs = [
      `type="${rule.type === 'custom' ? 'custom' : rule.type}"`,
      rule.operator ? `operator="${rule.operator}"` : '',
      rule.allowBlank ? 'allowBlank="1"' : '',
      'showErrorMessage="1"',
      rule.error ? `error="${escapeXml(rule.error)}"` : 'error="输入不符合数据验证规则"',
      rule.prompt ? `prompt="${escapeXml(rule.prompt)}"` : '',
      `sqref="${escapeXml(rule.range)}"`,
    ].filter(Boolean).join(' ')
    let body = ''
    if (rule.type === 'list') {
      const list = rule.values?.length ? rule.values : (rule.formula1 ? [rule.formula1] : [])
      if (list.length) body = `<formula1>"${escapeXml(list.join(','))}"</formula1>`
    } else {
      if (rule.formula1) body += `<formula1>${escapeXml(rule.formula1)}</formula1>`
      if (rule.formula2) body += `<formula2>${escapeXml(rule.formula2)}</formula2>`
    }
    return `<dataValidation ${attrs}>${body}</dataValidation>`
  }).join('')
  return `<dataValidations count="${validations.length}">${items}</dataValidations>`
}

function autoFilterXml(filter: ExcelFilterState | undefined): string {
  if (!filter?.range) return ''
  const byColumn = new Map<number, ExcelFilterRule[]>()
  for (const rule of filter.rules) {
    const column = columnIndex(rule.column)
    if (!column) continue
    const list = byColumn.get(column - 1) ?? []
    list.push(rule)
    byColumn.set(column - 1, list)
  }
  if (!byColumn.size) return `<autoFilter ref="${escapeXml(filter.range)}"/>`
  const columns = [...byColumn.entries()].map(([colId, rules]) => {
    const equals = rules.filter(rule => rule.operator === 'equals').map(rule => String(rule.value ?? ''))
    const others = rules.filter(rule => rule.operator !== 'equals')
    let body = ''
    if (equals.length) {
      body += `<filters>${equals.map(value => `<filter val="${escapeXml(value)}"/>`).join('')}</filters>`
    }
    if (others.length) {
      const operatorMap: Record<string, string> = {
        notEquals: 'notEqual', greaterThan: 'greaterThan', lessThan: 'lessThan', notEmpty: 'notEqual', empty: 'equal',
      }
      body += `<customFilters>${others.map((rule) => {
        const operator = operatorMap[rule.operator] ?? 'equal'
        const value = rule.operator === 'notEmpty' ? '' : String(rule.value ?? '')
        return `<customFilter operator="${operator}" val="${escapeXml(value)}"/>`
      }).join('')}</customFilters>`
    }
    return `<filterColumn colId="${colId}">${body}</filterColumn>`
  }).join('')
  return `<autoFilter ref="${escapeXml(filter.range)}">${columns}</autoFilter>`
}

function sheetXml(sheet: ExcelSheet, styles: StyleTable): string {
  const rows: string[] = []
  const hidden = new Set(sheet.hiddenRows ?? [])
  for (const [rowIndex, row] of sheet.rows.entries()) {
    const cells = row.map((cell, column) => cellXml(formatA1(rowIndex + 1, column + 1), cell, styles)).filter(Boolean)
    const height = sheet.rowHeights?.[rowIndex]
    const isHidden = hidden.has(rowIndex + 1)
    if (!cells.length && !height && !isHidden) continue
    const heightAttr = height && height > 0 ? ` ht="${height}" customHeight="1"` : ''
    const hiddenAttr = isHidden ? ' hidden="1"' : ''
    rows.push(`<row r="${rowIndex + 1}"${heightAttr}${hiddenAttr}>${cells.join('')}</row>`)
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
  const conditionalFormats = conditionalFormatsXml(sheet.conditionalFormats, styles)
  const validations = dataValidationsXml(sheet.validations)
  const autoFilter = autoFilterXml(sheet.filter)
  const hasComments = sheet.rows.some(row => row.some(cell => Boolean(cell.comment?.text.trim())))
  const hasCharts = Boolean(sheet.charts?.length)
  const drawing = hasCharts ? '<drawing r:id="rId3"/>' : ''
  const legacy = hasComments ? '<legacyDrawing r:id="rId2"/>' : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="${dimension}"/>${frozen}${columnsXml(sheet.columnWidths ?? [])}<sheetData>${rows.join('')}</sheetData>${autoFilter}${merges}${conditionalFormats}${validations}${drawing}${legacy}</worksheet>`
}

/**
 * 写出最小可打开的 XLSX：内联字符串、数字、布尔、带缓存值的公式、合并单元格、
 * 列宽、行高、冻结窗格与基础样式。
 * @param sheets 工作表模型；名称必须唯一且非空。
 * @returns 完整 .xlsx 文件字节。
 */
function quoteSheetRef(sheetName: string, range: string): string {
  let clean = range
  if (clean.includes('!')) clean = clean.slice(clean.lastIndexOf('!') + 1)
  const parts = clean.split(':').map(part => part.replace(/\$/g, ''))
  const absolute = parts.map((part) => {
    const matched = part.match(/^([A-Za-z]+)(\d+)$/)
    return matched?.[1] && matched[2] ? `$${matched[1].toUpperCase()}$${matched[2]}` : part.toUpperCase()
  })
  return `'${sheetName.replace(/'/g, "''")}'!${absolute.join(':')}`
}

function chartXml(chart: ExcelChart, sheetName: string): string {
  const catFormula = quoteSheetRef(sheetName, chart.categoryRange)
  const barDir = chart.type === 'bar' ? 'bar' : 'col'
  const kindMap: Record<ExcelChartType, string> = {
    column: 'barChart', bar: 'barChart', line: 'lineChart', pie: 'pieChart', area: 'areaChart', scatter: 'scatterChart',
  }
  const tag = kindMap[chart.type]
  const series = chart.series.map((ser, serIndex) => {
    const valFormula = quoteSheetRef(sheetName, ser.range)
    const tx = ser.name ? `<c:tx><c:strRef><c:f>${escapeXml(ser.name.includes('!') ? ser.name : quoteSheetRef(sheetName, ser.name))}</c:f></c:strRef></c:tx>` : ''
    if (chart.type === 'scatter') {
      return `<c:ser><c:idx val="${serIndex}"/><c:order val="${serIndex}"/>${tx}`
        + `<c:xVal><c:numRef><c:f>${escapeXml(catFormula)}</c:f></c:numRef></c:xVal>`
        + `<c:yVal><c:numRef><c:f>${escapeXml(valFormula)}</c:f></c:numRef></c:yVal>`
        + `<c:spPr><a:ln w="28575"><a:solidFill><a:srgbClr val="${['4472C4', 'ED7D31', '70AD47', '7030A0', 'FFC000'][serIndex % 5]}"/></a:solidFill></a:ln></c:spPr>`
        + '<c:smooth val="0"/></c:ser>'
    }
    return `<c:ser><c:idx val="${serIndex}"/><c:order val="${serIndex}"/>${tx}`
      + `<c:spPr><a:solidFill><a:srgbClr val="${['4472C4', 'ED7D31', '70AD47', '7030A0', 'FFC000'][serIndex % 5]}"/></a:solidFill></c:spPr>`
      + (chart.type === 'line' ? '<c:marker><c:symbol val="none"/></c:marker>' : '')
      + `<c:cat><c:strRef><c:f>${escapeXml(catFormula)}</c:f></c:strRef></c:cat>`
      + `<c:val><c:numRef><c:f>${escapeXml(valFormula)}</c:f></c:numRef></c:val></c:ser>`
  }).join('')
  const axes = chart.type === 'pie'
    ? ''
    : '<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>'
      + '<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:crossAx val="1"/></c:valAx>'
  const barDirXml = tag === 'barChart' ? `<c:barDir val="${barDir}"/><c:grouping val="clustered"/>` : tag === 'lineChart' || tag === 'areaChart' ? '<c:grouping val="standard"/>' : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>${escapeXml(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
    + `<c:plotArea><c:layout/><c:${tag}>${barDirXml}${series}${axes ? '<c:axId val="1"/><c:axId val="2"/>' : ''}</c:${tag}>${axes}</c:plotArea><c:legend><c:legendPos val="b"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>`
}

function drawingXml(charts: Array<{ relId: string; chart: ExcelChart }>): string {
  const anchors = charts.map(({ relId, chart }) => {
    const x = Math.max(0, Math.round(chart.x)) * 9525
    const y = Math.max(0, Math.round(chart.y)) * 9525
    const cx = Math.max(100, Math.round(chart.w)) * 9525
    const cy = Math.max(80, Math.round(chart.h)) * 9525
    return '<xdr:twoCellAnchor>'
      + `<xdr:from><xdr:col>0</xdr:col><xdr:colOff>${x}</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>${y}</xdr:rowOff></xdr:from>`
      + '<xdr:to><xdr:col>10</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>20</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>'
      + '<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>'
      + `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></xdr:xfrm>`
      + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${relId}"/></a:graphicData></a:graphic>`
      + '</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>'
  }).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${anchors}</xdr:wsDr>`
}

function commentsXml(sheet: ExcelSheet): string {
  const authors: string[] = []
  const items: string[] = []
  sheet.rows.forEach((row, rowIndex) => {
    row.forEach((cell, columnIndex) => {
      const comment = cell.comment
      if (!comment?.text.trim()) return
      const author = comment.author?.trim() || '用户'
      let authorId = authors.indexOf(author)
      if (authorId < 0) {
        authorId = authors.length
        authors.push(author)
      }
      const lines = comment.text.replace(/\r\n/g, '\n').split('\n').map(line => `<r><t xml:space="preserve">${escapeXml(line)}</t></r>`).join('')
      items.push(`<comment ref="${formatA1(rowIndex + 1, columnIndex + 1)}" authorId="${authorId}"><text>${lines}</text></comment>`)
    })
  })
  if (!items.length) return ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors>${authors.map(author => `<author>${escapeXml(author)}</author>`).join('')}</authors><commentList>${items.join('')}</commentList></comments>`
}

function vmlDrawingXml(sheet: ExcelSheet): string {
  const shapes: string[] = []
  sheet.rows.forEach((row, rowIndex) => {
    row.forEach((cell, columnIndex) => {
      if (!cell.comment?.text.trim()) return
      const anchorText = `<x:Anchor>${columnIndex + 1}, 15, ${rowIndex}, 2, ${columnIndex + 3}, 31, ${rowIndex + 4}, 1</x:Anchor>`
      shapes.push('<v:shape type="#_x0000_t202" style="position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:108pt;height:59.25pt;z-index:1;visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto">'
        + `<x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/>${anchorText}<x:AutoFill>False</x:AutoFill><x:Row>${rowIndex}</x:Row><x:Column>${columnIndex}</x:Column></x:ClientData></v:shape>`)
    })
  })
  if (!shapes.length) return ''
  return `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="1"/></o:shapelayout><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>${shapes.join('')}</xml>`
}

export function buildXlsx(sheets: ExcelSheet[], definedNames?: Record<string, string>): Uint8Array {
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
  const extraParts: Array<{ name: string; data: Uint8Array }> = []
  const contentTypeExtras: string[] = []
  let drawingIndex = 0
  let chartIndex = 0
  sheets.forEach((sheet, index) => {
    const rels: string[] = []
    if (sheet.rows.some(row => row.some(cell => Boolean(cell.comment?.text.trim())))) {
      const commentXml = commentsXml(sheet)
      extraParts.push({ name: `xl/comments${index + 1}.xml`, data: encoder.encode(commentXml) })
      extraParts.push({ name: `xl/drawings/vmlDrawing${index + 1}.vml`, data: encoder.encode(vmlDrawingXml(sheet)) })
      rels.push(`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments${index + 1}.xml"/>`)
      rels.push(`<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing${index + 1}.vml"/>`)
      contentTypeExtras.push(`<Override PartName="/xl/comments${index + 1}.xml" `
        + 'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/>')
      contentTypeExtras.push('<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>')
    }
    if (sheet.charts?.length) {
      drawingIndex += 1
      const drawingPath = `xl/drawings/drawing${drawingIndex}.xml`
      const chartEntries = sheet.charts.map((chart) => {
        chartIndex += 1
        const chartPath = `xl/charts/chart${chartIndex}.xml`
        extraParts.push({ name: chartPath, data: encoder.encode(chartXml(chart, sheet.name)) })
        contentTypeExtras.push(`<Override PartName="/${chartPath}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`)
        return { chartPath, chart }
      })
      const drawingRels = chartEntries.map((_entry, itemIndex) => `<Relationship Id="rId${itemIndex + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${chartIndex - chartEntries.length + itemIndex + 1}.xml"/>`).join('')
      extraParts.push({ name: drawingPath, data: encoder.encode(drawingXml(chartEntries.map((entry, itemIndex) => ({ relId: `rId${itemIndex + 1}`, chart: entry.chart })))) })
      extraParts.push({ name: `xl/drawings/_rels/drawing${drawingIndex}.xml.rels`, data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${drawingRels}</Relationships>`) })
      rels.push(`<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${drawingIndex}.xml"/>`)
      contentTypeExtras.push(`<Override PartName="/${drawingPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`)
    }
    if (rels.length) {
      extraParts.push({
        name: `xl/worksheets/_rels/sheet${index + 1}.xml.rels`,
        data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`),
      })
    }
  })
  const sheetTags = sheets
    .map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join('')
  const definedNameTags = Object.entries(definedNames ?? {})
    .map(([name, ref]) => `<definedName name="${escapeXml(name)}">${escapeXml(ref)}</definedName>`)
    .join('')
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetTags}</sheets>${definedNameTags ? `<definedNames>${definedNameTags}</definedNames>` : ''}</workbook>`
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
  .join('')}${contentTypeExtras.join('')}</Types>`
  return zipStore([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rootRels) },
    { name: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRels) },
    { name: 'xl/styles.xml', data: encoder.encode(styles.toXml()) },
    ...sheetEntries,
    ...extraParts,
  ])
}
