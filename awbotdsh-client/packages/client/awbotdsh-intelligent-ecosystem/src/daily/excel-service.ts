/**
 * AI Excel 工作簿服务（v2）：导入 .xlsx 成项目、自然语言转单元格操作、导出 xlsx / CSV、
 * 撤销重做，以及样式 / 合并 / 行列编辑。
 *
 * 项目记录存 <pluginRoot>/excel-projects.json：每个工作簿带自己的撤销 / 重做快照；
 * 旧版（v1）库文件不迁移，读取时整体按空库重建。
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { LlmRunner } from '../llm.ts'
import { parseJsonReply } from '../llm.ts'
import { pluginRoot } from '../settings.ts'
import { JsonDatabase } from '../shared/json-database.ts'
import type {
  CellAlign,
  CellChange,
  CellPrimitive,
  CellRange,
  CellStyle,
  ConditionalFormatCondition,
  ConditionalFormatStyle,
  DataValidationOperator,
  DataValidationType,
  ExcelCell,
  ExcelCellComment,
  ExcelChart,
  ExcelChartSeries,
  ExcelChartType,
  ExcelCheckResult,
  ExcelConditionalFormat,
  ExcelDataValidation,
  ExcelFilterRule,
  ExcelFilterState,
  ExcelOperation,
  ExcelPivotTable,
  ExcelPivotValue,
  ExcelSheet,
  ExcelWorkbook,
  FilterOperator,
  PivotAggregate,
} from './excel-types.ts'
import { buildXlsx, columnIndex, columnName, extractEntry, formatA1, parseA1, readCentralDirectory, readXlsx } from './xlsx-codec.ts'
import { patchZip } from './office/zip-patch.ts'
import { dirname } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import type { OfficeDocumentAdapter } from './office-adapter.ts'
import { buildCheckResult, isPlaceholder, stripXmlInvalid, type IssueDraft } from './office/checks.ts'
import { OFFICE_EDIT_RULES, SHEET_ANALYSIS_GUIDE } from './office/prompts.ts'

/** 库格式版本：与 v2 工作簿模型对应；版本不符时整体按空库重来。 */
const DB_VERSION = 2

/** 一个可撤销的快照：工作表模型 + 当时的活动表。 */
interface ExcelSnapshot {
  sheets: ExcelSheet[]
  activeSheet: string
  /** 产生该快照的操作说明，用于前端展示。 */
  label: string
  /** AI 修改时的用户指令（手工操作为空），供 AI 修订历史展示。 */
  instruction?: string
  /** 快照产生时间。 */
  at?: string
}

/** 库内记录：工作簿 + 有界的撤销 / 重做栈。 */
interface ExcelRecord extends ExcelWorkbook {
  history: ExcelSnapshot[]
  future: ExcelSnapshot[]
}

interface ExcelDb {
  version: number
  nextId: number
  projects: ExcelRecord[]
}

const MAX_PROJECTS = 200
/** 每个工作簿保留的撤销步数。 */
const MAX_HISTORY = 20
/** 单个源文件字节上限。 */
const MAX_SOURCE_BYTES = 16 * 1024 * 1024
const MAX_SHEETS = 20
const MAX_ROWS = 5000
const MAX_COLUMNS = 128
const MAX_CELLS = 50_000
/** 单次 fillRange 覆盖的单元格数：模板公式逐格平移，需有界。 */
const MAX_FILL_CELLS = 2000
const MAX_FORMULA_CHARS = 2000
const MAX_INSTRUCTION_CHARS = 4000
const MAX_OPERATIONS = 200
const MAX_SHEET_NAME_CHARS = 31
/** 空白工作簿的初始网格。 */
const BLANK_ROWS = 30
const BLANK_COLUMNS = 10

/** 单元格操作的系统提示词：只输出 JSON，闭集见 {@link ExcelOperation}。 */
export const EXCEL_OPS_PROMPT = [
  '你是电子表格操作助手。把用户的中文指令翻译成对当前工作簿的单元格操作清单。',
  '只输出一个 JSON 对象，不要解释、不要 Markdown 代码块以外的文字：',
  '{"summary":"一句话说明这次改了什么","operations":[...]}',
  '',
  '可用操作（闭集，op 必须是其中之一）：',
  '- {"op":"setCell","sheet":"表名","cell":"B2","value":"文本或数字或布尔或 null","expectedValue"?: "校验原值一致后才写入"}',
  '- {"op":"setFormula","sheet":"表名","cell":"D2","formula":"=C2*B2","expectedFormula"?: "校验原公式一致后才写入"}',
  '- {"op":"fillRange","sheet":"表名","range":"D2:D10","formula":"=C2*B2"} 或 {"op":"fillRange","range":"A1:A3","value":"待定"}',
  '- {"op":"clearRange","sheet":"表名","range":"A2:D5"}（清空值、公式与样式）',
  '- {"op":"copyRange","sheet":"表名","source":"D2","target":"D2:D10"}（目标包含源时平铺填充；否则复制到等大区域）',
  '- {"op":"findReplace","sheet":"表名（可省略表示全部表）","find":"旧文本","replace":"新文本"}',
  '- {"op":"sortRange","sheet":"表名","range":"A1:D10","byColumn":"C","direction":"asc|desc","hasHeader":true}',
  '- {"op":"setFreeze","sheet":"表名","rows":1,"columns":0}（冻结前几行 / 前几列）',
  '- {"op":"insertRow","sheet":"表名","at":3,"count":1}（在第 3 行前插入，1-based）',
  '- {"op":"deleteRow","sheet":"表名","at":3,"count":1}（删除第 3 行起，1-based）',
  '- {"op":"insertColumn","sheet":"表名","at":"C","count":1}（在 C 列前插入）',
  '- {"op":"deleteColumn","sheet":"表名","at":"C","count":1}（删除 C 列起）',
  '- {"op":"renameSheet","sheet":"旧名","name":"新名"}',
  '- {"op":"addSheet","name":"新表名"}',
  '- {"op":"mergeRange","sheet":"表名","range":"A1:D1"}',
  '- {"op":"setStyle","sheet":"表名","range":"A1:D1","style":{"bold":true,"fill":"#FFF2CC","align":"center","numberFormat":"0.00"}}',
  '- {"op":"addConditionalFormat","sheet":"表名","range":"F2:F100","condition":"textContains|cellGreater|cellLess|cellEqual|between|duplicate","text"?:"异常","value"?:0,"min"?:0,"max"?:100,"fill":"#FFC7CE","color":"#9C0006","bold"?:true}',
  '- {"op":"clearConditionalFormats","sheet":"表名","range"?:"F2:F100"}（省略 range 清空整表条件格式）',
  '',
  '规则：',
  '1. sheet 必须是工作簿清单里已有的表名（addSheet 除外，且新表名不能重复）；',
  '2. cell / range 用 A1 记法，列不超过 128 列、行不超过 5000 行；',
  '3. 公式以 = 开头，引用同一工作簿其它表写 Sheet1!A1；',
  '4. 禁止外部工作簿引用（方括号）、宏、WEBSERVICE 等外部取数函数；',
  '5. fillRange 的公式模板按相对引用逐格平移（$ 锁定不位移），写 D2:D10 时模板用首行 D2 的写法；',
  '6. 用户只给了目标而没给数据时，用 setCell 写入「待补充」等占位文本，不要编造具体数字；',
  '7. 一次最多 200 条操作，按执行顺序排列。',
  SHEET_ANALYSIS_GUIDE,
  ...OFFICE_EDIT_RULES,
  '',
  '公式示例（按场景选用）：',
  '- 精确查找：=VLOOKUP(A2,价格表!$A$2:$B$100,2,FALSE)',
  '- 容错查找：=XLOOKUP(A2,价格表!$A:$A,价格表!$B:$B,"未找到")',
  '- 条件求和：=SUMIF(明细!$B$2:$B$999,A2,明细!$C$2:$C$999)',
  '- 条件判断：=IF(C2>=1000,"达标","未达标")',
  '- 多条件求和：=SUMIFS(明细!$D$2:$D$999,明细!$B$2:$B$999,A2,明细!$C$2:$C$999,"已付")',
].join('\n')

/** CSV 文本解析：处理引号、转义引号与字段内换行；空行忽略。 */
function parseCsvGrid(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? ''
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { field += '"'; index += 1 }
        else quoted = false
      } else field += char
      continue
    }
    if (char === '"') { quoted = true; continue }
    if (char === ',') { row.push(field); field = ''; continue }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(field); field = ''
      if (row.some(cell => cell.trim() !== '')) rows.push(row)
      row = []
      continue
    }
    field += char
  }
  if (field !== '' || row.length) {
    row.push(field)
    if (row.some(cell => cell.trim() !== '')) rows.push(row)
  }
  return rows
}

function csvImportedCell(raw: string): ExcelCell {
  const text = raw.trim()
  if (!text) return emptyCell()
  if (/^(?:true|false)$/i.test(text)) return { value: text.toLowerCase() === 'true' }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text))) return { value: Number(text) }
  return { value: stripXmlInvalid(raw).slice(0, 32_000) }
}

function excelFile(): string {
  return join(pluginRoot(), 'excel-projects.json')
}

function emptyDb(): ExcelDb {
  return { version: DB_VERSION, nextId: 1, projects: [] }
}

function emptyCell(): ExcelCell {
  return { value: null }
}

function isSheetNameValid(name: string): boolean {
  return name.length > 0 && name.length <= MAX_SHEET_NAME_CHARS && !/[[\]:*?/\\]/.test(name) && !name.startsWith("'") && !name.endsWith("'")
}

function finiteNumber(raw: unknown): number | undefined {
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : undefined
}

function normalizeColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const text = raw.trim().replace(/^#/, '').toUpperCase()
  if (/^[0-9A-F]{6}$/.test(text)) return `#${text}`
  if (/^[0-9A-F]{3}$/.test(text)) return `#${text.split('').map(char => char + char).join('')}`
  return undefined
}

/** 样式白名单：只保留渲染认识的字段，非法值整体丢弃。 */
function normalizeStyle(raw: unknown): CellStyle | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const input = raw as Record<string, unknown>
  const align: CellAlign | undefined = input.align === 'left' || input.align === 'center' || input.align === 'right' ? input.align : undefined
  const color = normalizeColor(input.color)
  const fill = normalizeColor(input.fill)
  const numberFormat = typeof input.numberFormat === 'string' && input.numberFormat.trim() ? input.numberFormat.trim().slice(0, 100) : undefined
  const style: CellStyle = {
    ...(input.bold === true ? { bold: true } : {}),
    ...(input.italic === true ? { italic: true } : {}),
    ...(input.underline === true ? { underline: true } : {}),
    ...(color ? { color } : {}),
    ...(fill ? { fill } : {}),
    ...(align ? { align } : {}),
    ...(numberFormat ? { numberFormat } : {}),
  }
  return Object.keys(style).length ? style : undefined
}

const CONDITIONAL_FORMATS: readonly ConditionalFormatCondition[] = ['textContains', 'cellGreater', 'cellLess', 'cellEqual', 'between', 'duplicate']
const MAX_CONDITIONAL_FORMATS = 50
const DATA_VALIDATION_TYPES: readonly DataValidationType[] = ['list', 'whole', 'decimal', 'textLength', 'custom']
const DATA_VALIDATION_OPERATORS: readonly DataValidationOperator[] = ['between', 'notBetween', 'greaterThan', 'lessThan', 'greaterThanOrEqual', 'lessThanOrEqual', 'equal', 'notEqual']
const FILTER_OPERATORS: readonly FilterOperator[] = ['equals', 'notEquals', 'contains', 'greaterThan', 'lessThan', 'between', 'notEmpty', 'empty']
const MAX_VALIDATIONS = 100
const MAX_CHARTS = 20
const MAX_PIVOTS = 20
const MAX_COMMENT_CHARS = 2000
const CHART_TYPES: readonly ExcelChartType[] = ['column', 'bar', 'line', 'pie', 'area', 'scatter']
const PIVOT_AGGREGATES: readonly PivotAggregate[] = ['sum', 'count', 'avg', 'max', 'min']

function normalizeComment(raw: unknown): ExcelCellComment | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const input = raw as Record<string, unknown>
  const text = stripXmlInvalid(typeof input.text === 'string' ? input.text : '').trim().slice(0, MAX_COMMENT_CHARS)
  if (!text) return undefined
  const author = typeof input.author === 'string' ? stripXmlInvalid(input.author).trim().slice(0, 80) : ''
  const updatedAt = typeof input.updatedAt === 'string' ? input.updatedAt.slice(0, 40) : ''
  return { text, ...(author ? { author } : {}), ...(updatedAt ? { updatedAt } : {}) }
}

function normalizeDataValidation(raw: unknown): ExcelDataValidation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const range = typeof input.range === 'string' ? input.range.trim().toUpperCase() : ''
  if (!range) return null
  try { parseRange(range) } catch { return null }
  const type = typeof input.type === 'string' && (DATA_VALIDATION_TYPES as readonly string[]).includes(input.type)
    ? input.type as DataValidationType : null
  if (!type) return null
  const operator = typeof input.operator === 'string' && (DATA_VALIDATION_OPERATORS as readonly string[]).includes(input.operator)
    ? input.operator as DataValidationOperator : undefined
  const values = type === 'list' && Array.isArray(input.values)
    ? input.values.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim().slice(0, 200)] : []).slice(0, 200)
    : undefined
  const formula1 = typeof input.formula1 === 'string' ? stripXmlInvalid(input.formula1).trim().slice(0, 500) : ''
  const formula2 = typeof input.formula2 === 'string' ? stripXmlInvalid(input.formula2).trim().slice(0, 500) : ''
  const error = typeof input.error === 'string' ? stripXmlInvalid(input.error).trim().slice(0, 300) : ''
  const prompt = typeof input.prompt === 'string' ? stripXmlInvalid(input.prompt).trim().slice(0, 300) : ''
  if (type === 'list' && !values?.length && !formula1) return null
  if (type !== 'list' && type !== 'custom' && !formula1) return null
  if (type === 'custom' && !formula1) return null
  return {
    range, type,
    ...(operator ? { operator } : {}),
    ...(formula1 ? { formula1 } : {}),
    ...(formula2 ? { formula2 } : {}),
    ...(values?.length ? { values } : {}),
    ...(input.allowBlank === true ? { allowBlank: true } : {}),
    ...(error ? { error } : {}),
    ...(prompt ? { prompt } : {}),
  }
}

function normalizeDataValidations(raw: unknown): ExcelDataValidation[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, MAX_VALIDATIONS)
    .map(normalizeDataValidation)
    .filter((item): item is ExcelDataValidation => Boolean(item))
}

function normalizeFilterRule(raw: unknown): ExcelFilterRule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const column = typeof input.column === 'string' ? input.column.trim().toUpperCase() : ''
  if (!columnIndex(column)) return null
  const operator = typeof input.operator === 'string' && (FILTER_OPERATORS as readonly string[]).includes(input.operator)
    ? input.operator as FilterOperator : null
  if (!operator) return null
  const value = typeof input.value === 'number' ? input.value : typeof input.value === 'string' ? stripXmlInvalid(input.value).slice(0, 200) : undefined
  const value2 = typeof input.value2 === 'number' ? input.value2 : typeof input.value2 === 'string' ? stripXmlInvalid(input.value2).slice(0, 200) : undefined
  if (!['notEmpty', 'empty'].includes(operator) && value === undefined) return null
  return {
    column, operator,
    ...(value !== undefined ? { value } : {}),
    ...(value2 !== undefined ? { value2 } : {}),
  }
}

function normalizeFilter(raw: unknown): ExcelFilterState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const input = raw as Record<string, unknown>
  const range = typeof input.range === 'string' ? input.range.trim().toUpperCase() : ''
  if (!range) return undefined
  try { parseRange(range) } catch { return undefined }
  const rules = Array.isArray(input.rules)
    ? input.rules.map(normalizeFilterRule).filter((item): item is ExcelFilterRule => Boolean(item))
    : []
  return { range, rules, ...(input.hasHeader === false ? { hasHeader: false } : { hasHeader: true }) }
}

function normalizeChartSeries(raw: unknown): ExcelChartSeries | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const range = typeof input.range === 'string' ? input.range.trim().toUpperCase() : ''
  if (!range) return null
  try { parseRange(range) } catch { return null }
  const name = typeof input.name === 'string' ? stripXmlInvalid(input.name).trim().slice(0, 200) : ''
  return { ...(name ? { name } : {}), range }
}

function normalizeChart(raw: unknown): ExcelChart | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const type = typeof input.type === 'string' && (CHART_TYPES as readonly string[]).includes(input.type)
    ? input.type as ExcelChartType : null
  if (!type) return null
  const categoryRange = typeof input.categoryRange === 'string' ? input.categoryRange.trim().toUpperCase() : ''
  if (!categoryRange) return null
  try { parseRange(categoryRange) } catch { return null }
  const series = Array.isArray(input.series)
    ? input.series.map(normalizeChartSeries).filter((item): item is ExcelChartSeries => Boolean(item)).slice(0, 10)
    : []
  if (!series.length) return null
  const title = typeof input.title === 'string' ? stripXmlInvalid(input.title).trim().slice(0, 200) : ''
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim().slice(0, 80) : randomUUID(),
    type, title: title || '图表', categoryRange, series,
    x: Math.max(0, finiteNumber(input.x) ?? 40), y: Math.max(0, finiteNumber(input.y) ?? 40),
    w: Math.max(120, finiteNumber(input.w) ?? 480), h: Math.max(80, finiteNumber(input.h) ?? 300),
  }
}

function normalizePivot(raw: unknown): ExcelPivotTable | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const sourceSheet = typeof input.sourceSheet === 'string' ? input.sourceSheet.trim().slice(0, 31) : ''
  const sourceRange = typeof input.sourceRange === 'string' ? input.sourceRange.trim().toUpperCase() : ''
  if (!sourceSheet || !sourceRange) return null
  try { parseRange(sourceRange) } catch { return null }
  const values: ExcelPivotValue[] = Array.isArray(input.values)
    ? input.values.flatMap((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const row = item as Record<string, unknown>
      const column = typeof row.column === 'string' ? row.column.trim().toUpperCase() : ''
      const aggregate = typeof row.aggregate === 'string' && (PIVOT_AGGREGATES as readonly string[]).includes(row.aggregate)
        ? row.aggregate as PivotAggregate : 'sum'
      return column ? [{ column, aggregate }] : []
    }).slice(0, 10)
    : []
  if (!values.length) return null
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim().slice(0, 80) : randomUUID(),
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 100) : '数据透视表',
    sourceSheet, sourceRange,
    rows: Array.isArray(input.rows) ? input.rows.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim().toUpperCase()] : []).slice(0, 5) : [],
    columns: Array.isArray(input.columns) ? input.columns.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim().toUpperCase()] : []).slice(0, 5) : [],
    values,
    targetSheet: typeof input.targetSheet === 'string' && input.targetSheet.trim() ? input.targetSheet.trim().slice(0, 31) : '',
    targetCell: typeof input.targetCell === 'string' && parseA1(input.targetCell.trim().toUpperCase()) ? input.targetCell.trim().toUpperCase() : 'A1',
  }
}

function normalizeConditionalStyle(raw: unknown): ConditionalFormatStyle | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const input = raw as Record<string, unknown>
  const fill = normalizeColor(input.fill)
  const color = normalizeColor(input.color)
  const style: ConditionalFormatStyle = {
    ...(fill ? { fill } : {}),
    ...(color ? { color } : {}),
    ...(input.bold === true ? { bold: true } : {}),
  }
  return Object.keys(style).length ? style : undefined
}

function normalizeConditionalFormat(raw: unknown, requireRange = true): ExcelConditionalFormat | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const condition = typeof input.condition === 'string' ? input.condition as ConditionalFormatCondition : null
  if (!condition || !CONDITIONAL_FORMATS.includes(condition)) return null
  const range = typeof input.range === 'string' ? input.range.trim().toUpperCase() : ''
  if (requireRange) {
    if (!range) return null
    try { parseRange(range) } catch { return null }
  }
  const style = normalizeConditionalStyle(input.style ?? input)
  if (!style) return null
  const rule: ExcelConditionalFormat = { range, condition, style }
  if (condition === 'textContains') {
    const text = stripXmlInvalid(typeof input.text === 'string' ? input.text : '').slice(0, 500)
    if (!text) return null
    rule.text = text
  } else if (condition === 'cellGreater' || condition === 'cellLess' || condition === 'cellEqual') {
    const value = Number(input.value)
    if (!Number.isFinite(value)) return null
    rule.value = value
  } else if (condition === 'between') {
    const min = Number(input.min)
    const max = Number(input.max)
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return null
    rule.min = min
    rule.max = max
  }
  return rule
}

function normalizeConditionalFormats(raw: unknown): ExcelConditionalFormat[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, MAX_CONDITIONAL_FORMATS)
    .map(item => normalizeConditionalFormat(item, false))
    .filter((item): item is ExcelConditionalFormat => Boolean(item))
}

/** 单元格值：只接受文本、有限数字、布尔或空。 */
function cellValueOf(raw: unknown): CellPrimitive {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new Error('单元格数值必须是有限数字')
    return raw
  }
  if (typeof raw === 'string') {
    const text = raw.slice(0, 32_000)
    return text === '' ? null : text
  }
  throw new Error('单元格值只能是文本、数字、布尔或 null')
}

/** 公式边界：去前导 =、限长，禁止外部工作簿引用与外部取数函数。 */
function normalizeFormula(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('公式必须是字符串')
  const text = raw.trim().replace(/^=/, '').trim()
  if (!text) throw new Error('公式不能为空')
  if (text.length > MAX_FORMULA_CHARS) throw new Error(`公式超过 ${MAX_FORMULA_CHARS} 字符上限`)
  if (/[[\]]/.test(text)) throw new Error('公式不能引用外部工作簿（不支持 [] 引用）')
  if (/\b(?:WEBSERVICE|FILTERXML|DDE|EXEC|CALL|RUN|REGISTER\.ID)\s*\(/i.test(text)) throw new Error('公式不能调用外部取数或宏函数')
  return text
}

function normalizeCell(raw: unknown): ExcelCell {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyCell()
  const input = raw as Record<string, unknown>
  let value: CellPrimitive = null
  try {
    value = cellValueOf(input.value)
  } catch {
    value = null
  }
  const formula = typeof input.formula === 'string' && input.formula.trim() ? input.formula.trim().replace(/^=/, '').slice(0, MAX_FORMULA_CHARS) : undefined
  const style = normalizeStyle(input.style)
  const comment = normalizeComment(input.comment)
  return {
    value,
    ...(formula ? { formula } : {}),
    ...(style ? { style } : {}),
    ...(comment ? { comment } : {}),
  }
}

function normalizeSheet(raw: unknown): ExcelSheet | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Record<string, unknown>
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, MAX_SHEET_NAME_CHARS) : ''
  if (!name) return null
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim().slice(0, 100) : randomUUID()
  const rows: ExcelCell[][] = Array.isArray(input.rows)
    ? input.rows.slice(0, MAX_ROWS).map((line) => {
      if (!Array.isArray(line)) return []
      return line.slice(0, MAX_COLUMNS).map(normalizeCell)
    })
    : []
  const merges = Array.isArray(input.merges)
    ? input.merges.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).slice(0, 500).map(item => item.trim().toUpperCase())
    : []
  const columnWidths = Array.isArray(input.columnWidths)
    ? input.columnWidths.slice(0, MAX_COLUMNS).map(finiteNumber)
    : []
  const rowHeights = Array.isArray(input.rowHeights)
    ? input.rowHeights.slice(0, MAX_ROWS).map(finiteNumber)
    : []
  const frozen = input.frozen && typeof input.frozen === 'object' ? input.frozen as Record<string, unknown> : null
  const frozenRows = frozen ? Math.max(0, Math.floor(Number(frozen.rows) || 0)) : 0
  const frozenColumns = frozen ? Math.max(0, Math.floor(Number(frozen.columns) || 0)) : 0
  const conditionalFormats = normalizeConditionalFormats(input.conditionalFormats)
  const validations = normalizeDataValidations(input.validations)
  const filter = normalizeFilter(input.filter)
  const hiddenRows = Array.isArray(input.hiddenRows)
    ? [...new Set(input.hiddenRows
      .map(item => Math.floor(Number(item) || 0))
      .filter(row => row >= 1 && row <= MAX_ROWS))].slice(0, MAX_ROWS)
    : []
  const charts = Array.isArray(input.charts)
    ? input.charts.map(normalizeChart).filter((item): item is ExcelChart => Boolean(item)).slice(0, MAX_CHARTS)
    : []
  const pivotTables = Array.isArray(input.pivotTables)
    ? input.pivotTables.map(normalizePivot).filter((item): item is ExcelPivotTable => Boolean(item)).slice(0, MAX_PIVOTS)
    : []
  return {
    id,
    name,
    rows,
    merges,
    ...(columnWidths.some(Boolean) ? { columnWidths: Array.from(columnWidths, value => value ?? 8.43) } : {}),
    ...(rowHeights.some(Boolean) ? { rowHeights: Array.from(rowHeights, value => value ?? 15) } : {}),
    ...(frozenRows || frozenColumns ? { frozen: { rows: frozenRows, columns: frozenColumns } } : {}),
    ...(conditionalFormats.length ? { conditionalFormats } : {}),
    ...(validations.length ? { validations } : {}),
    ...(filter ? { filter } : {}),
    ...(hiddenRows.length ? { hiddenRows } : {}),
    ...(charts.length ? { charts } : {}),
    ...(pivotTables.length ? { pivotTables } : {}),
  }
}

function normalizeSnapshot(raw: unknown): ExcelSnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Record<string, unknown>
  const sheets = Array.isArray(input.sheets)
    ? input.sheets.map(normalizeSheet).filter((item): item is ExcelSheet => Boolean(item))
    : []
  if (!sheets.length) return null
  const activeSheet = typeof input.activeSheet === 'string' && sheets.some(sheet => sheet.id === input.activeSheet) ? input.activeSheet : sheets[0]?.id ?? ''
  return {
    sheets,
    activeSheet,
    label: typeof input.label === 'string' ? input.label.slice(0, 200) : '',
  }
}

function normalizeRecord(raw: unknown): ExcelRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Record<string, unknown>
  const id = Math.floor(Number(input.id) || 0)
  if (id <= 0) return null
  const sheets = Array.isArray(input.sheets)
    ? input.sheets.map(normalizeSheet).filter((item): item is ExcelSheet => Boolean(item))
    : []
  if (!sheets.length) sheets.push(blankSheet('Sheet1'))
  const activeSheet = typeof input.activeSheet === 'string' && sheets.some(sheet => sheet.id === input.activeSheet) ? input.activeSheet : sheets[0]?.id ?? ''
  const history = Array.isArray(input.history)
    ? input.history.map(normalizeSnapshot).filter((item): item is ExcelSnapshot => Boolean(item)).slice(-MAX_HISTORY)
    : []
  const future = Array.isArray(input.future)
    ? input.future.map(normalizeSnapshot).filter((item): item is ExcelSnapshot => Boolean(item)).slice(-MAX_HISTORY)
    : []
  const definedNames = definedNamesOf(input.definedNames)
  return {
    id,
    title: typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : `工作簿 ${id}`,
    sheets,
    activeSheet,
    ...(definedNames ? { definedNames } : {}),
    revision: Math.max(0, Math.floor(Number(input.revision) || 0)),
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : '',
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : '',
    history,
    future,
  }
}

/** 定义名称：合法的 A1/区域引用或常量公式，名称以字母/下划线/中文开头。 */
export function definedNamesOf(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    const name = key.trim().slice(0, 100)
    const ref = typeof value === 'string' ? value.trim().slice(0, 500) : ''
    if (!/^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*$/.test(name) || !ref) continue
    if (/^(?:[A-Z]{1,3}\d+)$/i.test(name)) continue
    out[name] = ref
  }
  return Object.keys(out).length ? out : undefined
}

function normalizeDb(raw: unknown): ExcelDb {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null
  if (!input || Math.floor(Number(input.version) || 0) !== DB_VERSION) return emptyDb()
  const projects = Array.isArray(input.projects)
    ? input.projects.map(normalizeRecord).filter((item): item is ExcelRecord => Boolean(item))
    : []
  const nextId = Math.max(Math.floor(Number(input.nextId) || 1), projects.reduce((max, item) => Math.max(max, item.id), 0) + 1)
  return { version: DB_VERSION, nextId, projects }
}

/** 空白工作表：固定初始网格，id 随机。 */
function blankSheet(name: string): ExcelSheet {
  const rows: ExcelCell[][] = Array.from({ length: BLANK_ROWS }, () =>
    Array.from({ length: BLANK_COLUMNS }, () => emptyCell()))
  return { id: randomUUID(), name, rows, merges: [] }
}

/** 按 id 或表名解析工作表；名称优先匹配，保持既有路由契约。 */
function findSheet(sheets: ExcelSheet[], ref: string): ExcelSheet {
  const key = ref.trim()
  const found = sheets.find(sheet => sheet.name === key) ?? sheets.find(sheet => sheet.id === key)
  if (!found) throw new Error(`工作表「${key}」不存在`)
  return found
}

/** 唯一的表名：重名时追加序号。 */
function uniqueSheetName(sheets: ExcelSheet[], wanted: string): string {
  const base = wanted.trim().slice(0, MAX_SHEET_NAME_CHARS) || 'Sheet'
  if (!sheets.some(sheet => sheet.name === base)) return base
  for (let index = 2; index < 1000; index += 1) {
    const suffix = ` (${index})`
    const candidate = `${base.slice(0, MAX_SHEET_NAME_CHARS - suffix.length)}${suffix}`
    if (!sheets.some(sheet => sheet.name === candidate)) return candidate
  }
  throw new Error('无法生成不重复的工作表名')
}
function requireText(row: Record<string, unknown>, key: string): string {
  const value = row[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`操作缺少 ${key} 字段`)
  return value.trim()
}

function requireCellRef(row: Record<string, unknown>, key: string): string {
  const text = requireText(row, key).toUpperCase()
  const parsed = parseA1(text)
  if (!parsed) throw new Error(`${key} 不是有效的 A1 单元格（${text}）`)
  return text
}

function parseRange(text: string): CellRange {
  const [startText, endText, extra] = text.toUpperCase().split(':')
  const start = startText ? parseA1(startText) : null
  const end = endText ? parseA1(endText) : start
  if (!start || !end || extra !== undefined) throw new Error(`range 不是有效的 A1 区域（${text}）`)
  const range: CellRange = {
    startRow: Math.min(start.row, end.row),
    startColumn: Math.min(start.column, end.column),
    endRow: Math.max(start.row, end.row),
    endColumn: Math.max(start.column, end.column),
  }
  const area = (range.endRow - range.startRow + 1) * (range.endColumn - range.startColumn + 1)
  if (area > MAX_FILL_CELLS) throw new Error(`range 覆盖 ${area} 个单元格，超过单次 ${MAX_FILL_CELLS} 个的上限`)
  return range
}

function positiveCount(raw: unknown, fallback: number, limit: number): number {
  if (raw === undefined || raw === null) return fallback
  const value = Math.floor(Number(raw))
  if (!Number.isInteger(value) || value < 1) throw new Error('count 必须是正整数')
  if (value > limit) throw new Error(`count 不能超过 ${limit}`)
  return value
}

function requireRowIndex(raw: unknown): number {
  const at = typeof raw === 'number' ? Math.floor(raw) : Math.floor(Number(raw))
  if (!Number.isInteger(at) || at < 1 || at > MAX_ROWS) throw new Error('at 必须是 1 到行数上限之间的整数')
  return at
}

function requireColumnLetter(raw: unknown): string {
  const letters = typeof raw === 'number' ? columnName(raw) : typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  const column = columnIndex(letters)
  if (!column || column > MAX_COLUMNS) throw new Error(`at 不是有效的列（${letters || String(raw)}）`)
  return letters
}

/**
 * 把模型回复的结构化 JSON 归一成操作清单（不检查表是否存在）。
 * @param reply 已解析的 JSON 值，接受 `{ operations: [...] }` 或操作数组本身。
 * @returns 校验过字段格式的操作数组。
 */
export function parseExcelOperations(reply: unknown): ExcelOperation[] {
  const container = reply && typeof reply === 'object' && !Array.isArray(reply) ? reply as Record<string, unknown> : { operations: reply }
  const list = Array.isArray(container.operations) ? container.operations : []
  if (!list.length) throw new Error('模型没有给出可执行的操作')
  if (list.length > MAX_OPERATIONS) throw new Error(`操作条数 ${list.length} 超过 ${MAX_OPERATIONS} 上限`)
  const operations: ExcelOperation[] = []
  for (const [index, item] of list.entries()) {
    const label = `第 ${index + 1} 条操作`
    try {
      operations.push(normalizeOperation(item))
    } catch (error) {
      throw new Error(`${label}：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return operations
}

const OPERATION_NAMES = 'setCell/setFormula/fillRange/clearRange/copyRange/findReplace/sortRange/setFreeze/addConditionalFormat/clearConditionalFormats/setDataValidation/clearDataValidations/setFilter/clearFilter/addChart/removeChart/addPivotTable/removePivotTable/setComment/removeComment/insertRow/deleteRow/insertColumn/deleteColumn/renameSheet/addSheet/mergeRange/setStyle'

function optionalNonNegativeInt(raw: unknown, key: string, limit: number): number {
  const value = Math.floor(Number(raw ?? 0))
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value) || value > limit) {
    throw new Error(`${key} 必须是 0 到 ${limit} 之间的整数`)
  }
  return value
}

function normalizeOperation(raw: unknown): ExcelOperation {
  if (!raw || typeof raw !== 'object') throw new Error('操作必须是对象')
  const row = raw as Record<string, unknown>
  const op = typeof row.op === 'string' ? row.op.trim() : ''
  switch (op) {
    case 'setCell': {
      const sheet = requireText(row, 'sheet')
      const cell = requireCellRef(row, 'cell')
      const value = cellValueOf(row.value)
      const expectedValue = row.expectedValue !== undefined ? cellValueOf(row.expectedValue) : undefined
      if (typeof value === 'string' && value.trim().startsWith('=')) {
        const expectedFormula = typeof row.expectedFormula === 'string'
          ? normalizeFormula(row.expectedFormula)
          : typeof row.expectedValue === 'string' && row.expectedValue.trim().startsWith('=')
            ? normalizeFormula(row.expectedValue)
            : undefined
        return { op: 'setFormula', sheet, cell, formula: normalizeFormula(value), ...(expectedFormula ? { expectedFormula } : {}) }
      }
      return { op: 'setCell', sheet, cell, value, ...(expectedValue !== undefined ? { expectedValue } : {}) }
    }
    case 'setFormula': {
      const expectedFormula = row.expectedFormula !== undefined && row.expectedFormula !== null && row.expectedFormula !== ''
        ? normalizeFormula(row.expectedFormula)
        : undefined
      return {
        op: 'setFormula', sheet: requireText(row, 'sheet'), cell: requireCellRef(row, 'cell'),
        formula: normalizeFormula(row.formula), ...(expectedFormula ? { expectedFormula } : {}),
      }
    }
    case 'fillRange': {
      const sheet = requireText(row, 'sheet')
      const range = requireText(row, 'range').toUpperCase()
      parseRange(range)
      const hasFormula = typeof row.formula === 'string' && row.formula.trim() !== ''
      const hasValue = row.value !== undefined
      if (hasFormula === hasValue) throw new Error('fillRange 需要 formula 或 value 其中之一')
      return hasFormula
        ? { op: 'fillRange', sheet, range, formula: normalizeFormula(row.formula) }
        : { op: 'fillRange', sheet, range, value: cellValueOf(row.value) }
    }
    case 'clearRange': {
      const sheet = requireText(row, 'sheet')
      const range = requireText(row, 'range').toUpperCase()
      parseRange(range)
      return { op: 'clearRange', sheet, range }
    }
    case 'copyRange': {
      const sheet = requireText(row, 'sheet')
      const source = requireText(row, 'source').toUpperCase()
      const target = requireText(row, 'target').toUpperCase()
      parseRange(source)
      parseRange(target)
      return { op: 'copyRange', sheet, source, target }
    }
    case 'findReplace': {
      const find = stripXmlInvalid(typeof row.find === 'string' ? row.find : '')
      if (!find) throw new Error('findReplace 需要非空的 find')
      if (find.length > 2000) throw new Error('find 超过 2000 字符上限')
      const replace = stripXmlInvalid(typeof row.replace === 'string' ? row.replace.slice(0, 2000) : '')
      const sheet = typeof row.sheet === 'string' && row.sheet.trim() ? row.sheet.trim() : undefined
      return {
        op: 'findReplace', find, replace,
        ...(sheet ? { sheet } : {}),
        ...(row.matchCase === true ? { matchCase: true } : {}),
        ...(row.all === false ? { all: false } : {}),
      }
    }
    case 'sortRange': {
      const sheet = requireText(row, 'sheet')
      const range = requireText(row, 'range').toUpperCase()
      parseRange(range)
      const byColumn = requireText(row, 'byColumn').toUpperCase()
      if (!columnIndex(byColumn)) throw new Error(`byColumn 不是有效的列：${byColumn}`)
      const direction = row.direction === 'desc' ? 'desc' : 'asc'
      if (row.direction !== undefined && row.direction !== 'asc' && row.direction !== 'desc') throw new Error('direction 只能是 asc 或 desc')
      return { op: 'sortRange', sheet, range, byColumn, direction, ...(row.hasHeader === false ? { hasHeader: false } : { hasHeader: true }) }
    }
    case 'setFreeze': {
      const sheet = requireText(row, 'sheet')
      const rows = optionalNonNegativeInt(row.rows, 'rows', MAX_ROWS)
      const columns = optionalNonNegativeInt(row.columns, 'columns', MAX_COLUMNS)
      return { op: 'setFreeze', sheet, rows, columns }
    }
    case 'addConditionalFormat': {
      const sheet = requireText(row, 'sheet')
      const range = requireText(row, 'range').toUpperCase()
      parseRange(range)
      const condition = requireText(row, 'condition') as ConditionalFormatCondition
      if (!CONDITIONAL_FORMATS.includes(condition)) {
        throw new Error(`addConditionalFormat 的 condition 只能是 ${CONDITIONAL_FORMATS.join('/')}`)
      }
      const style = normalizeConditionalStyle(row.style ?? row)
      if (!style) throw new Error('addConditionalFormat 需要 fill / color / bold 至少一项样式')
      const rule = normalizeConditionalFormat({ ...row, sheet, range, condition, style }, true)
      if (!rule) {
        if (condition === 'textContains') throw new Error('textContains 需要非空 text')
        if (condition === 'between') throw new Error('between 需要 min / max 且 min 不能大于 max')
        throw new Error(`${condition} 需要有限的 value`)
      }
      return { op: 'addConditionalFormat', sheet, range, condition, style, ...(rule.text !== undefined ? { text: rule.text } : {}), ...(rule.value !== undefined ? { value: rule.value } : {}), ...(rule.min !== undefined ? { min: rule.min } : {}), ...(rule.max !== undefined ? { max: rule.max } : {}) }
    }
    case 'clearConditionalFormats': {
      const sheet = requireText(row, 'sheet')
      if (row.range === undefined || row.range === null || row.range === '') return { op: 'clearConditionalFormats', sheet }
      const range = requireText(row, 'range').toUpperCase()
      parseRange(range)
      return { op: 'clearConditionalFormats', sheet, range }
    }
    case 'setDataValidation': {
      const sheet = requireText(row, 'sheet')
      const range = requireText(row, 'range').toUpperCase()
      parseRange(range)
      const validationType = requireText(row, 'validationType') as DataValidationType
      if (!DATA_VALIDATION_TYPES.includes(validationType)) {
        throw new Error(`setDataValidation 的 validationType 只能是 ${DATA_VALIDATION_TYPES.join('/')}`)
      }
      const operator = typeof row.operator === 'string' ? row.operator as DataValidationOperator : undefined
      if (operator && !DATA_VALIDATION_OPERATORS.includes(operator)) throw new Error('数据验证 operator 无效')
      const normal = normalizeDataValidation({ ...row, range, type: validationType, operator })
      if (!normal) {
        if (validationType === 'list') throw new Error('列表验证需要 values 或 formula1')
        throw new Error(`${validationType} 验证需要 formula1`)
      }
      return {
        op: 'setDataValidation', sheet, range, validationType: normal.type,
        ...(normal.operator ? { operator: normal.operator } : {}),
        ...(normal.formula1 ? { formula1: normal.formula1 } : {}),
        ...(normal.formula2 ? { formula2: normal.formula2 } : {}),
        ...(normal.values?.length ? { values: normal.values } : {}),
        ...(normal.allowBlank ? { allowBlank: true } : {}),
        ...(normal.error ? { error: normal.error } : {}),
        ...(normal.prompt ? { prompt: normal.prompt } : {}),
      }
    }
    case 'clearDataValidations': {
      const sheet = requireText(row, 'sheet')
      if (row.range === undefined || row.range === null || row.range === '') return { op: 'clearDataValidations', sheet }
      const range = requireText(row, 'range').toUpperCase()
      parseRange(range)
      return { op: 'clearDataValidations', sheet, range }
    }
    case 'setFilter': {
      const sheet = requireText(row, 'sheet')
      const range = requireText(row, 'range').toUpperCase()
      parseRange(range)
      const rules = Array.isArray(row.rules)
        ? row.rules.map(normalizeFilterRule).filter((item): item is ExcelFilterRule => Boolean(item))
        : []
      return { op: 'setFilter', sheet, range, rules, ...(row.hasHeader === false ? { hasHeader: false } : { hasHeader: true }) }
    }
    case 'clearFilter':
      return { op: 'clearFilter', sheet: requireText(row, 'sheet') }
    case 'addChart': {
      const sheet = requireText(row, 'sheet')
      const categoryRange = requireText(row, 'categoryRange').toUpperCase()
      parseRange(categoryRange)
      const series = Array.isArray(row.series)
        ? row.series.map(normalizeChartSeries).filter((item): item is ExcelChartSeries => Boolean(item))
        : []
      if (!series.length) throw new Error('addChart 需要至少一个 series（range 为数值区域）')
      const chartType = requireText(row, 'chartType') as ExcelChartType
      if (!CHART_TYPES.includes(chartType)) throw new Error(`addChart 的 chartType 只能是 ${CHART_TYPES.join('/')}`)
      const title = typeof row.title === 'string' ? stripXmlInvalid(row.title).trim().slice(0, 200) : ''
      const int = (value: unknown, fallback: number): number => {
        const parsed = Number(value)
        return Number.isFinite(parsed) ? Math.min(2000, Math.max(0, Math.round(parsed))) : fallback
      }
      return {
        op: 'addChart', sheet, chartType, title: title || '图表', categoryRange, series,
        x: int(row.x, 40), y: int(row.y, 40), w: Math.max(120, int(row.w, 480)), h: Math.max(80, int(row.h, 300)),
      }
    }
    case 'removeChart': {
      return { op: 'removeChart', sheet: requireText(row, 'sheet'), chartId: requireText(row, 'chartId') }
    }
    case 'addPivotTable': {
      const sheet = requireText(row, 'sheet')
      const sourceRange = requireText(row, 'sourceRange').toUpperCase()
      parseRange(sourceRange)
      const values: ExcelPivotValue[] = Array.isArray(row.values)
        ? row.values.flatMap((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return []
          const entry = item as Record<string, unknown>
          const column = typeof entry.column === 'string' ? entry.column.trim().toUpperCase() : ''
          const aggregate = typeof entry.aggregate === 'string' && (PIVOT_AGGREGATES as readonly string[]).includes(entry.aggregate)
            ? entry.aggregate as PivotAggregate : 'sum'
          return column ? [{ column, aggregate }] : []
        })
        : []
      if (!values.length) throw new Error('addPivotTable 需要至少一个 values（column + aggregate）')
      const name = typeof row.name === 'string' && row.name.trim() ? stripXmlInvalid(row.name).trim().slice(0, 100) : '数据透视表'
      return {
        op: 'addPivotTable', sheet, name, sourceRange, values,
        rows: Array.isArray(row.rows) ? row.rows.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim().toUpperCase()] : []) : [],
        columns: Array.isArray(row.columns) ? row.columns.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim().toUpperCase()] : []) : [],
        ...(typeof row.targetSheet === 'string' && row.targetSheet.trim() ? { targetSheet: row.targetSheet.trim() } : {}),
        ...(typeof row.targetCell === 'string' && row.targetCell.trim() ? { targetCell: row.targetCell.trim().toUpperCase() } : {}),
      }
    }
    case 'removePivotTable':
      return { op: 'removePivotTable', sheet: requireText(row, 'sheet'), pivotId: requireText(row, 'pivotId') }
    case 'setComment': {
      const sheet = requireText(row, 'sheet')
      const cell = requireCellRef(row, 'cell')
      const text = stripXmlInvalid(typeof row.text === 'string' ? row.text : '').trim().slice(0, MAX_COMMENT_CHARS)
      if (!text) throw new Error('setComment 需要非空的 text')
      const author = typeof row.author === 'string' ? stripXmlInvalid(row.author).trim().slice(0, 80) : ''
      return { op: 'setComment', sheet, cell, text, ...(author ? { author } : {}) }
    }
    case 'removeComment':
      return { op: 'removeComment', sheet: requireText(row, 'sheet'), cell: requireCellRef(row, 'cell') }
    case 'insertRow':
    case 'deleteRow':
      return { op, sheet: requireText(row, 'sheet'), at: requireRowIndex(row.at), count: positiveCount(row.count, 1, MAX_ROWS) }
    case 'insertColumn':
    case 'deleteColumn':
      return { op, sheet: requireText(row, 'sheet'), at: requireColumnLetter(row.at), count: positiveCount(row.count, 1, MAX_COLUMNS) }
    case 'renameSheet': {
      const name = requireText(row, 'name')
      if (!isSheetNameValid(name)) throw new Error(`工作表名不合规（1-${MAX_SHEET_NAME_CHARS} 个字符，不能含 []:*?/\\）`)
      return { op: 'renameSheet', sheet: requireText(row, 'sheet'), name }
    }
    case 'addSheet': {
      const name = requireText(row, 'name')
      if (!isSheetNameValid(name)) throw new Error(`工作表名不合规（1-${MAX_SHEET_NAME_CHARS} 个字符，不能含 []:*?/\\）`)
      return { op: 'addSheet', name }
    }
    case 'mergeRange':
      return { op: 'mergeRange', sheet: requireText(row, 'sheet'), range: requireText(row, 'range').toUpperCase() }
    case 'setStyle': {
      const style = normalizeStyle(row.style)
      if (!style) throw new Error('setStyle 需要非空的 style 对象（bold/italic/underline/color/fill/align/numberFormat）')
      return { op: 'setStyle', sheet: requireText(row, 'sheet'), range: requireText(row, 'range').toUpperCase(), style }
    }
    default:
      throw new Error(`不支持的操作类型「${op || '空'}」（可用 ${OPERATION_NAMES}）`)
  }
}

/** 列上最宽的行宽。 */
function widthOf(sheet: ExcelSheet): number {
  return sheet.rows.reduce((max, row) => Math.max(max, row.length), 0)
}

/** 语义校验：表名、A1 边界、目标表重名，全部在改动前拒绝。 */
function validateOperation(operation: ExcelOperation, sheets: ExcelSheet[]): void {
  if (operation.op === 'addSheet') {
    if (sheets.some(sheet => sheet.name === operation.name)) throw new Error(`工作表「${operation.name}」已存在`)
    if (sheets.length >= MAX_SHEETS) throw new Error(`工作表数量已达 ${MAX_SHEETS} 张上限`)
    return
  }
  if (operation.op === 'findReplace') {
    if (operation.sheet) findSheet(sheets, operation.sheet)
    return
  }
  const sheet = findSheet(sheets, operation.sheet)
  if (operation.op === 'renameSheet') {
    if (operation.name === sheet.name) throw new Error('新表名与原表名相同')
    if (sheets.some(item => item.name === operation.name)) throw new Error(`工作表「${operation.name}」已存在`)
    return
  }
  if (operation.op === 'insertRow') {
    if (sheet.rows.length + (operation.count ?? 1) > MAX_ROWS) throw new Error(`插行后超过 ${MAX_ROWS} 行上限`)
    return
  }
  if (operation.op === 'insertColumn') {
    if (widthOf(sheet) + (operation.count ?? 1) > MAX_COLUMNS) throw new Error(`插列后超过 ${MAX_COLUMNS} 列上限`)
    return
  }
  if (operation.op === 'deleteRow') {
    if (operation.at > Math.max(1, sheet.rows.length)) throw new Error(`第 ${operation.at} 行不存在`)
    return
  }
  if (operation.op === 'deleteColumn') {
    const column = columnIndex(operation.at)
    if (column > Math.max(1, widthOf(sheet))) throw new Error(`${operation.at} 列不存在`)
    return
  }
  if (operation.op === 'setFreeze') return
  if (operation.op === 'clearFilter') return
  if (operation.op === 'removeChart') {
    if (!(sheet.charts ?? []).some(chart => chart.id === operation.chartId)) throw new Error(`图表 ${operation.chartId} 不存在`)
    return
  }
  if (operation.op === 'removePivotTable') {
    if (!(sheet.pivotTables ?? []).some(pivot => pivot.id === operation.pivotId)) throw new Error(`透视表 ${operation.pivotId} 不存在`)
    return
  }
  if (operation.op === 'setComment' || operation.op === 'removeComment') {
    const ref = parseA1(operation.cell)
    if (!ref) throw new Error(`单元格引用无效：${operation.cell}`)
    return
  }
  if (operation.op === 'clearDataValidations') {
    if (operation.range) {
      const range = parseRange(operation.range)
      if (range.endRow > MAX_ROWS || range.endColumn > MAX_COLUMNS) throw new Error(`区域超出 ${MAX_ROWS} 行 × ${MAX_COLUMNS} 列上限`)
    }
    return
  }
  if (operation.op === 'setDataValidation') {
    const range = parseRange(operation.range)
    if (range.endRow > MAX_ROWS || range.endColumn > MAX_COLUMNS) throw new Error(`区域超出 ${MAX_ROWS} 行 × ${MAX_COLUMNS} 列上限`)
    if ((sheet.validations?.length ?? 0) >= MAX_VALIDATIONS) throw new Error(`数据验证最多 ${MAX_VALIDATIONS} 条`)
    return
  }
  if (operation.op === 'setFilter') {
    const range = parseRange(operation.range)
    if (range.endRow > MAX_ROWS || range.endColumn > MAX_COLUMNS) throw new Error(`区域超出 ${MAX_ROWS} 行 × ${MAX_COLUMNS} 列上限`)
    for (const rule of operation.rules) {
      const column = columnIndex(rule.column)
      if (!column || column < range.startColumn || column > range.endColumn) {
        throw new Error(`筛选列 ${rule.column} 必须在筛选区域 ${operation.range} 内`)
      }
    }
    return
  }
  if (operation.op === 'addChart') {
    const category = parseRange(operation.categoryRange)
    if (category.endRow > MAX_ROWS || category.endColumn > MAX_COLUMNS) throw new Error('图表分类区域超出范围')
    for (const series of operation.series) {
      const range = parseRange(series.range)
      if (range.endRow > MAX_ROWS || range.endColumn > MAX_COLUMNS) throw new Error('图表数值区域超出范围')
    }
    if ((sheet.charts?.length ?? 0) >= MAX_CHARTS) throw new Error(`图表最多 ${MAX_CHARTS} 个`)
    return
  }
  if (operation.op === 'addPivotTable') {
    const source = parseRange(operation.sourceRange)
    if (source.endRow > MAX_ROWS || source.endColumn > MAX_COLUMNS) throw new Error('透视表源区域超出范围')
    if ((sheet.pivotTables?.length ?? 0) >= MAX_PIVOTS) throw new Error(`透视表最多 ${MAX_PIVOTS} 个`)
    const targetName = operation.targetSheet ?? sheet.name
    const targetSheet = sheets.find(item => item.name === targetName || item.id === targetName)
    if (!targetSheet) throw new Error(`透视表目标表「${targetName}」不存在`)
    return
  }
  if (operation.op === 'clearConditionalFormats') {
    if (operation.range) {
      const range = parseRange(operation.range)
      if (range.endRow > MAX_ROWS || range.endColumn > MAX_COLUMNS) throw new Error(`区域超出 ${MAX_ROWS} 行 × ${MAX_COLUMNS} 列上限`)
    }
    return
  }
  if (operation.op === 'setCell' || operation.op === 'setFormula') {
    const ref = parseA1(operation.cell)
    if (!ref) throw new Error(`单元格引用无效：${operation.cell}`)
    if (ref.row > MAX_ROWS || ref.column > MAX_COLUMNS) throw new Error(`单元格超出 ${MAX_ROWS} 行 × ${MAX_COLUMNS} 列上限`)
    const current = sheet.rows[ref.row - 1]?.[ref.column - 1]
    if (operation.op === 'setCell' && operation.expectedValue !== undefined) {
      const actual = current?.formula ? undefined : (current?.value ?? null)
      if (actual === undefined || JSON.stringify(actual) !== JSON.stringify(operation.expectedValue)) {
        const actualText = actual === undefined ? `公式 =${current?.formula ?? ''}` : JSON.stringify(actual)
        throw new Error(`预期原值不一致：预期 ${JSON.stringify(operation.expectedValue)}，当前 ${actualText}；请刷新后重试`)
      }
    }
    if (operation.op === 'setFormula' && operation.expectedFormula !== undefined) {
      const actual = current?.formula ?? ''
      if (actual !== operation.expectedFormula) {
        throw new Error(`预期原公式不一致：预期 =${operation.expectedFormula}，当前 ${actual ? `=${actual}` : '空'}；请刷新后重试`)
      }
    }
    return
  }
  if (operation.op === 'copyRange') {
    const source = parseRange(operation.source)
    const target = parseRange(operation.target)
    for (const range of [source, target]) {
      if (range.endRow > MAX_ROWS || range.endColumn > MAX_COLUMNS) throw new Error(`区域超出 ${MAX_ROWS} 行 × ${MAX_COLUMNS} 列上限`)
    }
    const targetContains = target.startRow <= source.startRow && target.endRow >= source.endRow
      && target.startColumn <= source.startColumn && target.endColumn >= source.endColumn
    const sameSize = (target.endRow - target.startRow) === (source.endRow - source.startRow)
      && (target.endColumn - target.startColumn) === (source.endColumn - source.startColumn)
    if (!targetContains && !sameSize) {
      throw new Error('copyRange 的目标区域必须包含源区域（平铺填充），或与源区域等大（整块复制）')
    }
    return
  }
  const range = parseRange(operation.range)
  if (range.endRow > MAX_ROWS || range.endColumn > MAX_COLUMNS) throw new Error(`区域超出 ${MAX_ROWS} 行 × ${MAX_COLUMNS} 列上限`)
  if (operation.op === 'mergeRange') {
    if (range.startRow === range.endRow && range.startColumn === range.endColumn) throw new Error('合并区域至少需要两个单元格')
    const text = `${formatA1(range.startRow, range.startColumn)}:${formatA1(range.endRow, range.endColumn)}`
    if (sheet.merges.includes(text)) throw new Error(`合并区域 ${text} 已存在`)
    for (const merge of sheet.merges) {
      const parsed = mergeRangeOf(merge)
      if (!parsed) continue
      const overlap = parsed.startRow <= range.endRow && parsed.endRow >= range.startRow
        && parsed.startColumn <= range.endColumn && parsed.endColumn >= range.startColumn
      if (overlap) throw new Error(`合并区域与已有合并 ${merge} 重叠`)
    }
  }
  if (operation.op === 'setStyle') {
    if (!Object.keys(operation.style).length) throw new Error('setStyle 需要非空的样式对象')
  }
  if (operation.op === 'addConditionalFormat') {
    if (!Object.keys(operation.style).length) throw new Error('addConditionalFormat 需要非空的样式对象')
  }
  if (operation.op === 'sortRange') {
    const column = columnIndex(operation.byColumn)
    if (!column || column < range.startColumn || column > range.endColumn) {
      throw new Error(`byColumn ${operation.byColumn} 必须在排序区域 ${operation.range} 内`)
    }
    const hasHeader = operation.hasHeader !== false
    const firstDataRow = hasHeader ? range.startRow + 1 : range.startRow
    if (range.endRow < firstDataRow) throw new Error('排序区域没有数据行')
    for (const merge of sheet.merges) {
      const parsed = mergeRangeOf(merge)
      if (!parsed) continue
      const overlap = parsed.startRow <= range.endRow && parsed.endRow >= range.startRow
        && parsed.startColumn <= range.endColumn && parsed.endColumn >= range.startColumn
      if (overlap) throw new Error(`排序区域与合并区域 ${merge} 重叠，请先取消合并`)
    }
    for (let row = firstDataRow; row <= range.endRow; row += 1) {
      for (let col = range.startColumn; col <= range.endColumn; col += 1) {
        if (sheet.rows[row - 1]?.[col - 1]?.formula) throw new Error(`排序区域包含公式单元格 ${formatA1(row, col)}，请先转为值`)
      }
    }
  }
}

/** 合并记法 → 1-based 矩形；非法返回 null。 */
function mergeRangeOf(text: string): CellRange | null {
  const [startText, endText] = text.toUpperCase().split(':')
  const start = startText ? parseA1(startText) : null
  const end = endText ? parseA1(endText) : start
  if (!start || !end) return null
  return {
    startRow: Math.min(start.row, end.row),
    startColumn: Math.min(start.column, end.column),
    endRow: Math.max(start.row, end.row),
    endColumn: Math.max(start.column, end.column),
  }
}

/** 取（必要时创建）某行的单元格数组。 */
function padRow(sheet: ExcelSheet, row: number): ExcelCell[] {
  while (sheet.rows.length < row) sheet.rows.push([])
  const index = row - 1
  const existing = sheet.rows[index]
  if (existing) return existing
  const created: ExcelCell[] = []
  sheet.rows[index] = created
  return created
}

function writeCell(sheet: ExcelSheet, row: number, column: number, cell: ExcelCell): void {
  const target = padRow(sheet, row)
  while (target.length < column) target.push(emptyCell())
  target[column - 1] = cell
}
/** 把合并区域按行列插入点平移；跨越插入点的区域扩张。 */
function shiftMerges(merges: string[], axis: 'row' | 'column', at: number, count: number): string[] {
  const out: string[] = []
  for (const merge of merges) {
    const range = mergeRangeOf(merge)
    if (!range) continue
    if (axis === 'row') {
      if (range.startRow >= at) {
        range.startRow += count
        range.endRow += count
      } else if (range.endRow >= at) range.endRow += count
    } else if (range.startColumn >= at) {
      range.startColumn += count
      range.endColumn += count
    } else if (range.endColumn >= at) range.endColumn += count
    out.push(`${formatA1(range.startRow, range.startColumn)}:${formatA1(range.endRow, range.endColumn)}`)
  }
  return out
}

/** 删除行列后收缩合并区域：完全落在删除区里的合并丢弃，其余截断到剩余范围。 */
function shrinkMerges(merges: string[], axis: 'row' | 'column', at: number, count: number): string[] {
  const last = at + count - 1
  const out: string[] = []
  for (const merge of merges) {
    const range = mergeRangeOf(merge)
    if (!range) continue
    const shift = (value: number): number => (value > last ? value - count : value >= at ? at : value)
    if (axis === 'row') {
      const startRow = shift(range.startRow)
      const endRow = shift(range.endRow)
      if (startRow > endRow) continue
      out.push(`${formatA1(startRow, range.startColumn)}:${formatA1(endRow, range.endColumn)}`)
    } else {
      const startColumn = shift(range.startColumn)
      const endColumn = shift(range.endColumn)
      if (startColumn > endColumn) continue
      out.push(`${formatA1(range.startRow, startColumn)}:${formatA1(range.endRow, endColumn)}`)
    }
  }
  return out
}

/**
 * 公式模板按相对引用平移：`$` 锁定的行列不位移，字符串字面量与表名前缀不动。
 * @param template 不含前导 `=` 的公式。
 * @param rowDelta 行位移。
 * @param columnDelta 列位移。
 * @returns 平移后的公式。
 */
export function translateFormula(template: string, rowDelta: number, columnDelta: number): string {
  let out = ''
  let inString = false
  let index = 0
  while (index < template.length) {
    const char = template[index] ?? ''
    if (char === '"') {
      inString = !inString
      out += char
      index += 1
      continue
    }
    if (inString) {
      out += char
      index += 1
      continue
    }
    const rest = template.slice(index)
    const matched = rest.match(/^(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})(?![A-Za-z0-9_!(])/)
    const previous = index > 0 ? template[index - 1] ?? '' : ''
    if (matched && !/[A-Za-z0-9_.]/.test(previous)) {
      const column = columnIndex(matched[2] ?? '')
      const row = Number(matched[4] ?? '0')
      const nextColumn = matched[1] ? column : column + columnDelta
      const nextRow = matched[3] ? row : row + rowDelta
      out += nextColumn >= 1 && nextRow >= 1 && nextColumn <= MAX_COLUMNS && nextRow <= MAX_ROWS
        ? `${matched[1] ? '$' : ''}${columnName(nextColumn)}${matched[3] ? '$' : ''}${nextRow}`
        : matched[0]
      index += matched[0].length
      continue
    }
    out += char
    index += 1
  }
  return out
}

function inParsedRange(range: CellRange, row: number, column: number): boolean {
  return row >= range.startRow && row <= range.endRow && column >= range.startColumn && column <= range.endColumn
}

function numberFromCell(cell: ExcelCell | undefined): number | null {
  if (!cell) return null
  if (typeof cell.value === 'number') return Number.isFinite(cell.value) ? cell.value : null
  if (typeof cell.value === 'string' && cell.value.trim() && Number.isFinite(Number(cell.value))) return Number(cell.value)
  if (typeof cell.value === 'boolean') return cell.value ? 1 : 0
  return null
}

function validationFails(rule: ExcelDataValidation, cell: ExcelCell | undefined): boolean {
  const value = cell?.value ?? null
  if (rule.allowBlank && (value === null || value === '')) return false
  if (rule.type === 'list') {
    const values = rule.values ?? (rule.formula1 ? rule.formula1.replace(/^"|"$/g, '').split(',').map(item => item.trim()) : [])
    if (value === null) return false
    return !values.includes(String(value))
  }
  if (rule.type === 'custom') return false
  if (rule.type === 'textLength') {
    if (value === null) return false
    const length = String(value).length
    const target = Number(rule.formula1)
    if (!Number.isFinite(target)) return false
    switch (rule.operator ?? 'between') {
      case 'between': return length < Math.min(target, Number(rule.formula2)) || length > Math.max(target, Number(rule.formula2))
      case 'notBetween': return length >= Math.min(target, Number(rule.formula2)) && length <= Math.max(target, Number(rule.formula2))
      case 'greaterThan': return length <= target
      case 'lessThan': return length >= target
      case 'greaterThanOrEqual': return length < target
      case 'lessThanOrEqual': return length > target
      case 'equal': return length !== target
      case 'notEqual': return length === target
    }
  }
  const number = numberFromCell(cell)
  if (number === null) return value !== null && value !== ''
  const first = Number(rule.formula1)
  const second = Number(rule.formula2)
  if (!Number.isFinite(first)) return false
  switch (rule.operator ?? 'between') {
    case 'between': return !Number.isFinite(second) || number < Math.min(first, second) || number > Math.max(first, second)
    case 'notBetween': return Number.isFinite(second) && number >= Math.min(first, second) && number <= Math.max(first, second)
    case 'greaterThan': return number <= first
    case 'lessThan': return number >= first
    case 'greaterThanOrEqual': return number < first
    case 'lessThanOrEqual': return number > first
    case 'equal': return number !== first
    case 'notEqual': return number === first
  }
  return false
}

function assertDataValidation(sheet: ExcelSheet, row: number, column: number, cell: ExcelCell): void {
  if (!sheet.validations?.length) return
  for (const rule of sheet.validations) {
    let parsed: CellRange
    try { parsed = parseRange(rule.range) } catch { continue }
    if (!inParsedRange(parsed, row, column)) continue
    if (validationFails(rule, cell)) {
      const label = formatA1(row, column)
      throw new Error(`单元格 ${label} 不符合数据验证：${rule.error || `需要 ${rule.type} 校验 ${rule.formula1 ?? (rule.values?.join(' / ') ?? '')}`}`)
    }
  }
}

function filterRuleMatches(rule: ExcelFilterRule, cell: ExcelCell | undefined): boolean {
  const raw = cell?.value ?? null
  const text = raw === null ? '' : String(raw)
  const number = numberFromCell(cell)
  const wanted = rule.value
  switch (rule.operator) {
    case 'empty': return raw === null || text === ''
    case 'notEmpty': return raw !== null && text !== ''
    case 'equals': return text === String(wanted ?? '')
    case 'notEquals': return text !== String(wanted ?? '')
    case 'contains': return text.toLowerCase().includes(String(wanted ?? '').toLowerCase())
    case 'greaterThan': return number !== null && typeof wanted === 'number' ? number > wanted : text.localeCompare(String(wanted ?? '')) > 0
    case 'lessThan': return number !== null && typeof wanted === 'number' ? number < wanted : text.localeCompare(String(wanted ?? '')) < 0
    case 'between': {
      const second = rule.value2
      if (number !== null && typeof wanted === 'number' && typeof second === 'number') {
        return number >= Math.min(wanted, second) && number <= Math.max(wanted, second)
      }
      return text.localeCompare(String(wanted ?? '')) >= 0 && text.localeCompare(String(second ?? '')) <= 0
    }
  }
}

function applyFilterHiddenRows(sheet: ExcelSheet): void {
  if (!sheet.filter?.range) return
  const range = parseRange(sheet.filter.range)
  const rules = sheet.filter.rules
  if (!rules.length) {
    delete sheet.hiddenRows
    return
  }
  const columns = new Map<number, ExcelFilterRule[]>()
  for (const rule of rules) {
    const column = columnIndex(rule.column)
    if (!column) continue
    const list = columns.get(column) ?? []
    list.push(rule)
    columns.set(column, list)
  }
  if (!columns.size) {
    delete sheet.hiddenRows
    return
  }
  const hidden = new Set<number>()
  const firstRow = sheet.filter.hasHeader === false ? range.startRow : range.startRow + 1
  for (let row = firstRow; row <= range.endRow; row += 1) {
    const line = sheet.rows[row - 1] ?? []
    let matched = true
    for (const [column, list] of columns) {
      const cell = line[column - 1]
      if (!list.every(rule => filterRuleMatches(rule, cell))) {
        matched = false
        break
      }
    }
    if (!matched) hidden.add(row)
  }
  if (hidden.size) sheet.hiddenRows = [...hidden].sort((a, b) => a - b)
  else delete sheet.hiddenRows
}

function computePivot(sheets: ExcelSheet[], pivot: ExcelPivotTable, targetSheet: ExcelSheet): void {
  const source = sheets.find(sheet => sheet.name === pivot.sourceSheet || sheet.id === pivot.sourceSheet)
  if (!source) throw new Error(`透视表源工作表「${pivot.sourceSheet}」不存在`)
  const range = parseRange(pivot.sourceRange)
  const headerRow = source.rows[range.startRow - 1] ?? []
  const columnIndexByHeader = (name: string): number => {
    const wanted = name.toUpperCase()
    for (let column = range.startColumn; column <= range.endColumn; column += 1) {
      const header = headerRow[column - 1]?.value
      if (header === null || header === undefined) continue
      if (String(header).trim().toUpperCase() === wanted || columnName(column) === wanted) return column
    }
    throw new Error(`透视表引用的列「${name}」不在源区域表头中`)
  }
  const rowColumns = pivot.rows.map(columnIndexByHeader)
  const colColumns = pivot.columns.map(columnIndexByHeader)
  const valueColumns = pivot.values.map(value => ({ columnIndex: columnIndexByHeader(value.column), aggregate: value.aggregate, label: `${value.column}(${value.aggregate})` }))
  type Bucket = { rowKey: string[]; colKey: string[]; numbers: number[][]; values: Array<number | null> }
  const buckets = new Map<string, Bucket>()
  const rowKeys = new Map<string, string[]>()
  const colKeys = new Map<string, string[]>()
  for (let row = range.startRow + 1; row <= range.endRow; row += 1) {
    const line = (source.rows[row - 1] ?? []) as Array<ExcelCell | undefined>
    if (line.every(cell => !cell || cell.value === null || cell.value === '')) continue
    const rowKey = rowColumns.map(column => String(line[column - 1]?.value ?? ''))
    const colKey = colColumns.map(column => String(line[column - 1]?.value ?? ''))
    const rk = rowKey.join('\u0001')
    const ck = colKey.join('\u0001')
    if (!rowKeys.has(rk)) rowKeys.set(rk, rowKey)
    if (!colKeys.has(ck)) colKeys.set(ck, colKey)
    const bucketKey = `${rk}\u0002${ck}`
    let bucket = buckets.get(bucketKey)
    if (!bucket) {
      bucket = { rowKey, colKey, numbers: valueColumns.map(() => []), values: [] }
      buckets.set(bucketKey, bucket)
    }
    valueColumns.forEach((value, index) => {
      const number = numberFromCell(line[value.columnIndex - 1])
      if (number !== null) {
        const list = bucket.numbers[index]
        if (list) list.push(number)
        else bucket.numbers[index] = [number]
      }
    })
  }
  const aggregate = (list: number[], mode: PivotAggregate): number | string => {
    if (mode === 'count') return list.length
    if (!list.length) return 0
    if (mode === 'sum') return Math.round(list.reduce((sum, item) => sum + item, 0) * 1e6) / 1e6
    if (mode === 'avg') return Math.round((list.reduce((sum, item) => sum + item, 0) / list.length) * 1e6) / 1e6
    if (mode === 'max') return Math.max(...list)
    return Math.min(...list)
  }
  const rowList = [...rowKeys.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))
  const colList = [...colKeys.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'))
  const start = parseA1(pivot.targetCell) ?? { row: 1, column: 1 }
  const rowsOut: Array<Array<string | number | null>> = []
  const header: Array<string | number | null> = [...pivot.rows, ...(colColumns.length ? ['列'] : []), ...valueColumns.map(item => item.label)]
  rowsOut.push(header)
  if (!colColumns.length) {
    for (const [rk, rowKey] of rowList) {
      const line: Array<string | number | null> = [...rowKey]
      valueColumns.forEach((value, index) => {
        const bucket = buckets.get(`${rk}\u0002`)
        const list: number[] = []
        // 同一行键可能跨多个列键（无列维度时只有一个），汇总所有桶
        for (const item of buckets.values()) {
          if (item.rowKey.join('\u0001') === rk) list.push(...(item.numbers[index] ?? []))
        }
        line.push(aggregate(list.length ? list : bucket?.numbers[index] ?? [], value.aggregate))
      })
      rowsOut.push(line)
    }
  } else {
    for (const [rk, rowKey] of rowList) {
      for (const [ck, colKey] of colList) {
        const bucket = buckets.get(`${rk}\u0002${ck}`)
        const line: Array<string | number | null> = [...rowKey, colKey.join(' / ')]
        valueColumns.forEach((value, index) => line.push(aggregate(bucket?.numbers[index] ?? [], value.aggregate)))
        rowsOut.push(line)
      }
    }
  }
  // 清空目标区域原有输出，再写入新结果
  const neededRows = rowsOut.length
  const neededColumns = Math.max(1, ...rowsOut.map(line => line.length))
  for (let row = start.row; row < start.row + Math.max(neededRows + 5, sheetRowCount(targetSheet, start.row) + 1); row += 1) {
    for (let column = start.column; column < start.column + Math.max(neededColumns + 3, 8); column += 1) {
      if (targetSheet.rows[row - 1]?.[column - 1]) writeCell(targetSheet, row, column, emptyCell())
    }
  }
  rowsOut.forEach((line, rowOffset) => {
    line.forEach((value, columnOffset) => {
      const cell: ExcelCell = { value }
      if (rowOffset === 0) cell.style = { bold: true, fill: '#EEF2F6' }
      writeCell(targetSheet, start.row + rowOffset, start.column + columnOffset, cell)
    })
  })
}

function sheetRowCount(sheet: ExcelSheet, fromRow: number): number {
  return Math.max(0, sheet.rows.length - fromRow + 1)
}

/**
 * 把操作清单落到工作表的副本上（内部使用，不对外导出）。
 * @param sheets 当前工作表模型（不会被修改）。
 * @param operations 已通过结构校验的操作。
 * @returns 新的工作表模型与变更列表。
 */
function applyExcelOperations(sheets: ExcelSheet[], operations: ExcelOperation[]): { sheets: ExcelSheet[]; changes: CellChange[] } {
  const draft = structuredClone(sheets)
  for (const [index, operation] of operations.entries()) {
    try {
      validateOperation(operation, draft)
    } catch (error) {
      throw new Error(`第 ${index + 1} 条操作：${error instanceof Error ? error.message : String(error)}`)
    }
    switch (operation.op) {
      case 'setCell': {
        const sheet = findSheet(draft, operation.sheet)
        const ref = parseA1(operation.cell)
        if (!ref) throw new Error(`单元格引用无效：${operation.cell}`)
        const existing = sheet.rows[ref.row - 1]?.[ref.column - 1]
        const nextCell: ExcelCell = {
          ...(existing?.style ? { style: structuredClone(existing.style) } : {}),
          ...(existing?.comment ? { comment: structuredClone(existing.comment) } : {}),
          value: operation.value,
        }
        assertDataValidation(sheet, ref.row, ref.column, nextCell)
        writeCell(sheet, ref.row, ref.column, nextCell)
        break
      }
      case 'setFormula': {
        const sheet = findSheet(draft, operation.sheet)
        const ref = parseA1(operation.cell)
        if (!ref) throw new Error(`单元格引用无效：${operation.cell}`)
        const existing = sheet.rows[ref.row - 1]?.[ref.column - 1]
        writeCell(sheet, ref.row, ref.column, {
          ...(existing?.style ? { style: structuredClone(existing.style) } : {}),
          ...(existing?.comment ? { comment: structuredClone(existing.comment) } : {}),
          value: null,
          formula: operation.formula,
        })
        break
      }
      case 'fillRange': {
        const sheet = findSheet(draft, operation.sheet)
        const range = parseRange(operation.range)
        for (let row = range.startRow; row <= range.endRow; row += 1) {
          for (let column = range.startColumn; column <= range.endColumn; column += 1) {
            const existing = sheet.rows[row - 1]?.[column - 1]
            const style = existing?.style ? { style: structuredClone(existing.style) } : {}
            const comment = existing?.comment ? { comment: structuredClone(existing.comment) } : {}
            if (operation.formula !== undefined) {
              const formula = translateFormula(operation.formula, row - range.startRow, column - range.startColumn)
              writeCell(sheet, row, column, { ...style, ...comment, value: null, formula })
            } else {
              const valueCell: ExcelCell = { ...style, ...comment, value: operation.value ?? null }
              assertDataValidation(sheet, row, column, valueCell)
              writeCell(sheet, row, column, valueCell)
            }
          }
        }
        break
      }
      case 'clearRange': {
        const sheet = findSheet(draft, operation.sheet)
        const range = parseRange(operation.range)
        for (let row = range.startRow; row <= range.endRow; row += 1) {
          for (let column = range.startColumn; column <= range.endColumn; column += 1) {
            writeCell(sheet, row, column, emptyCell())
          }
        }
        break
      }
      case 'copyRange': {
        const sheet = findSheet(draft, operation.sheet)
        const source = parseRange(operation.source)
        const target = parseRange(operation.target)
        const sourceHeight = source.endRow - source.startRow + 1
        const sourceWidth = source.endColumn - source.startColumn + 1
        const snapshot: ExcelCell[][] = []
        for (let row = source.startRow; row <= source.endRow; row += 1) {
          const line: ExcelCell[] = []
          for (let column = source.startColumn; column <= source.endColumn; column += 1) {
            const cell = sheet.rows[row - 1]?.[column - 1]
            line.push(cell ? structuredClone(cell) : emptyCell())
          }
          snapshot.push(line)
        }
        const tiled = target.startRow <= source.startRow && target.endRow >= source.endRow
          && target.startColumn <= source.startColumn && target.endColumn >= source.endColumn
        for (let row = target.startRow; row <= target.endRow; row += 1) {
          for (let column = target.startColumn; column <= target.endColumn; column += 1) {
            if (tiled && row >= source.startRow && row <= source.endRow
              && column >= source.startColumn && column <= source.endColumn) continue
            const sourceRow = source.startRow + ((row - target.startRow) % sourceHeight)
            const sourceColumn = source.startColumn + ((column - target.startColumn) % sourceWidth)
            const template = snapshot[sourceRow - source.startRow]?.[sourceColumn - source.startColumn] ?? emptyCell()
            const copied: ExcelCell = { value: template.value }
            if (template.formula !== undefined) {
              copied.formula = translateFormula(template.formula, row - sourceRow, column - sourceColumn)
              copied.value = null
            }
            if (template.style !== undefined) copied.style = structuredClone(template.style)
            writeCell(sheet, row, column, copied)
          }
        }
        break
      }
      case 'findReplace': {
        const matchCase = operation.matchCase === true
        const needle = matchCase ? operation.find : operation.find.toLowerCase()
        let remaining = operation.all === false ? 1 : Number.POSITIVE_INFINITY
        const replaceAll = (input: string): string => {
          if (remaining <= 0 || !input) return input
          let out = ''
          let rest = input
          while (rest) {
            const haystack = matchCase ? rest : rest.toLowerCase()
            const at = haystack.indexOf(needle)
            if (at < 0) { out += rest; break }
            out += rest.slice(0, at) + operation.replace
            rest = rest.slice(at + operation.find.length)
            remaining -= 1
            if (remaining <= 0) { out += rest; break }
          }
          return out
        }
        const targets = operation.sheet ? [findSheet(draft, operation.sheet)] : draft
        for (const sheet of targets) {
          for (const row of sheet.rows) {
            for (let index = 0; index < row.length; index += 1) {
              const cell = row[index]
              if (!cell) continue
              if (cell.formula !== undefined) cell.formula = replaceAll(cell.formula)
              if (typeof cell.value === 'string') {
                const next = replaceAll(cell.value)
                cell.value = next === '' ? null : next
              }
            }
          }
        }
        break
      }
      case 'sortRange': {
        const sheet = findSheet(draft, operation.sheet)
        const range = parseRange(operation.range)
        const column = columnIndex(operation.byColumn)
        if (!column) throw new Error(`byColumn 引用无效：${operation.byColumn}`)
        const hasHeader = operation.hasHeader !== false
        const firstDataRow = hasHeader ? range.startRow + 1 : range.startRow
        const width = range.endColumn - range.startColumn + 1
        const segmentOf = (row: number): ExcelCell[] => Array.from({ length: width }, (_, offset) => {
          const cell = sheet.rows[row - 1]?.[range.startColumn - 1 + offset]
          return cell ? structuredClone(cell) : emptyCell()
        })
        const rows: Array<{ original: number; cells: ExcelCell[] }> = []
        for (let row = firstDataRow; row <= range.endRow; row += 1) rows.push({ original: row, cells: segmentOf(row) })
        const compareCell = (left: ExcelCell | undefined, right: ExcelCell | undefined): number => {
          const a = left?.value ?? null
          const b = right?.value ?? null
          const emptyA = a === null || a === ''
          const emptyB = b === null || b === ''
          if (emptyA !== emptyB) return emptyA ? 1 : -1
          if (emptyA && emptyB) return 0
          if (typeof a === 'number' && typeof b === 'number') return a - b
          return String(a).localeCompare(String(b), 'zh-CN', { numeric: true })
        }
        const direction = operation.direction === 'desc' ? -1 : 1
        rows.sort((left, right) => {
          const diff = compareCell(left.cells[column - range.startColumn], right.cells[column - range.startColumn])
          return diff !== 0 ? diff * direction : left.original - right.original
        })
        rows.forEach((entry, index) => {
          const targetRow = firstDataRow + index
          entry.cells.forEach((cell, offset) => {
            writeCell(sheet, targetRow, range.startColumn + offset, cell)
          })
        })
        break
      }
      case 'setFreeze': {
        const sheet = findSheet(draft, operation.sheet)
        if (operation.rows === 0 && operation.columns === 0) delete sheet.frozen
        else sheet.frozen = { rows: operation.rows, columns: operation.columns }
        break
      }
      case 'addConditionalFormat': {
        const sheet = findSheet(draft, operation.sheet)
        const list = sheet.conditionalFormats ?? []
        if (list.length >= MAX_CONDITIONAL_FORMATS) throw new Error(`条件格式最多 ${MAX_CONDITIONAL_FORMATS} 条`)
        const rule: ExcelConditionalFormat = {
          range: operation.range, condition: operation.condition, style: operation.style,
          ...(operation.text !== undefined ? { text: operation.text } : {}),
          ...(operation.value !== undefined ? { value: operation.value } : {}),
          ...(operation.min !== undefined ? { min: operation.min } : {}),
          ...(operation.max !== undefined ? { max: operation.max } : {}),
        }
        sheet.conditionalFormats = [...list, rule]
        break
      }
      case 'clearConditionalFormats': {
        const sheet = findSheet(draft, operation.sheet)
        if (!operation.range) {
          delete sheet.conditionalFormats
          break
        }
        const range = parseRange(operation.range)
        const keep = (sheet.conditionalFormats ?? []).filter((rule) => {
          const parsed = mergeRangeOf(rule.range)
          if (!parsed) return false
          const overlap = parsed.startRow <= range.endRow && parsed.endRow >= range.startRow
            && parsed.startColumn <= range.endColumn && parsed.endColumn >= range.startColumn
          return !overlap
        })
        if (keep.length) sheet.conditionalFormats = keep
        else delete sheet.conditionalFormats
        break
      }
      case 'setDataValidation': {
        const sheet = findSheet(draft, operation.sheet)
        const nextRule: ExcelDataValidation = {
          range: operation.range, type: operation.validationType,
          ...(operation.operator ? { operator: operation.operator } : {}),
          ...(operation.formula1 ? { formula1: operation.formula1 } : {}),
          ...(operation.formula2 ? { formula2: operation.formula2 } : {}),
          ...(operation.values?.length ? { values: operation.values } : {}),
          ...(operation.allowBlank ? { allowBlank: true } : {}),
          ...(operation.error ? { error: operation.error } : {}),
          ...(operation.prompt ? { prompt: operation.prompt } : {}),
        }
        const targetRange = parseRange(operation.range)
        const kept = (sheet.validations ?? []).filter((rule) => {
          const existing = mergeRangeOf(rule.range)
          if (!existing) return false
          return !(existing.startRow <= targetRange.endRow && existing.endRow >= targetRange.startRow
            && existing.startColumn <= targetRange.endColumn && existing.endColumn >= targetRange.startColumn)
        })
        sheet.validations = [...kept, nextRule]
        break
      }
      case 'clearDataValidations': {
        const sheet = findSheet(draft, operation.sheet)
        if (!operation.range) {
          delete sheet.validations
          break
        }
        const range = parseRange(operation.range)
        const kept = (sheet.validations ?? []).filter((rule) => {
          const existing = mergeRangeOf(rule.range)
          if (!existing) return false
          return !(existing.startRow <= range.endRow && existing.endRow >= range.startRow
            && existing.startColumn <= range.endColumn && existing.endColumn >= range.startColumn)
        })
        if (kept.length) sheet.validations = kept
        else delete sheet.validations
        break
      }
      case 'setFilter': {
        const sheet = findSheet(draft, operation.sheet)
        sheet.filter = {
          range: operation.range, rules: operation.rules,
          ...(operation.hasHeader === false ? { hasHeader: false } : { hasHeader: true }),
        }
        applyFilterHiddenRows(sheet)
        break
      }
      case 'clearFilter': {
        const sheet = findSheet(draft, operation.sheet)
        delete sheet.filter
        delete sheet.hiddenRows
        break
      }
      case 'addChart': {
        const sheet = findSheet(draft, operation.sheet)
        const chart: ExcelChart = {
          id: randomUUID(), type: operation.chartType, title: operation.title, categoryRange: operation.categoryRange,
          series: operation.series.map(series => ({ ...series })),
          x: operation.x ?? 40, y: operation.y ?? 40, w: operation.w ?? 480, h: operation.h ?? 300,
        }
        sheet.charts = [...(sheet.charts ?? []), chart]
        break
      }
      case 'removeChart': {
        const sheet = findSheet(draft, operation.sheet)
        const kept = (sheet.charts ?? []).filter(chart => chart.id !== operation.chartId)
        if (kept.length) sheet.charts = kept
        else delete sheet.charts
        break
      }
      case 'addPivotTable': {
        const sheet = findSheet(draft, operation.sheet)
        const targetName = operation.targetSheet ?? sheet.name
        const target = sheet.name === targetName ? sheet : findSheet(draft, targetName)
        const pivot: ExcelPivotTable = {
          id: randomUUID(), name: operation.name, sourceSheet: sheet.name, sourceRange: operation.sourceRange,
          rows: operation.rows ?? [], columns: operation.columns ?? [], values: operation.values,
          targetSheet: target.name, targetCell: operation.targetCell ?? 'A1',
        }
        computePivot(draft, pivot, target)
        sheet.pivotTables = [...(sheet.pivotTables ?? []), pivot]
        break
      }
      case 'removePivotTable': {
        const sheet = findSheet(draft, operation.sheet)
        const kept = (sheet.pivotTables ?? []).filter(pivot => pivot.id !== operation.pivotId)
        if (kept.length) sheet.pivotTables = kept
        else delete sheet.pivotTables
        break
      }
      case 'setComment': {
        const sheet = findSheet(draft, operation.sheet)
        const ref = parseA1(operation.cell)
        if (!ref) throw new Error(`单元格引用无效：${operation.cell}`)
        const existing = sheet.rows[ref.row - 1]?.[ref.column - 1] ?? emptyCell()
        const comment: ExcelCellComment = {
          text: operation.text, ...(operation.author ? { author: operation.author } : {}),
          updatedAt: new Date().toISOString(),
        }
        writeCell(sheet, ref.row, ref.column, { ...existing, comment })
        break
      }
      case 'removeComment': {
        const sheet = findSheet(draft, operation.sheet)
        const ref = parseA1(operation.cell)
        if (!ref) throw new Error(`单元格引用无效：${operation.cell}`)
        const existing = sheet.rows[ref.row - 1]?.[ref.column - 1]
        if (existing) {
          const { comment: _dropped, ...rest } = existing
          writeCell(sheet, ref.row, ref.column, rest)
        }
        break
      }
      case 'insertRow': {
        const sheet = findSheet(draft, operation.sheet)
        const count = operation.count ?? 1
        const blank = Array.from({ length: count }, () => [] as ExcelCell[])
        sheet.rows.splice(operation.at - 1, 0, ...blank)
        sheet.merges = shiftMerges(sheet.merges, 'row', operation.at, count)
        break
      }
      case 'deleteRow': {
        const sheet = findSheet(draft, operation.sheet)
        const count = operation.count ?? 1
        sheet.rows.splice(operation.at - 1, count)
        sheet.merges = shrinkMerges(sheet.merges, 'row', operation.at, count)
        break
      }
      case 'insertColumn': {
        const sheet = findSheet(draft, operation.sheet)
        const count = operation.count ?? 1
        const at = columnIndex(operation.at)
        if (!at) throw new Error(`列引用无效：${operation.at}`)
        for (const row of sheet.rows) row.splice(at - 1, 0, ...Array.from({ length: count }, () => emptyCell()))
        sheet.merges = shiftMerges(sheet.merges, 'column', at, count)
        break
      }
      case 'deleteColumn': {
        const sheet = findSheet(draft, operation.sheet)
        const count = operation.count ?? 1
        const at = columnIndex(operation.at)
        if (!at) throw new Error(`列引用无效：${operation.at}`)
        for (const row of sheet.rows) row.splice(at - 1, count)
        sheet.merges = shrinkMerges(sheet.merges, 'column', at, count)
        break
      }
      case 'renameSheet': {
        findSheet(draft, operation.sheet).name = operation.name
        break
      }
      case 'addSheet':
        draft.push(blankSheet(operation.name))
        break
      case 'mergeRange': {
        const sheet = findSheet(draft, operation.sheet)
        const range = parseRange(operation.range)
        sheet.merges.push(`${formatA1(range.startRow, range.startColumn)}:${formatA1(range.endRow, range.endColumn)}`)
        break
      }
      case 'setStyle': {
        const sheet = findSheet(draft, operation.sheet)
        const range = parseRange(operation.range)
        for (let row = range.startRow; row <= range.endRow; row += 1) {
          for (let column = range.startColumn; column <= range.endColumn; column += 1) {
            const target = padRow(sheet, row)
            while (target.length < column) target.push(emptyCell())
            const existing = target[column - 1] ?? emptyCell()
            target[column - 1] = { ...existing, style: { ...existing.style, ...operation.style } }
          }
        }
        break
      }
    }
  }
  return { sheets: draft, changes: diffSheets(sheets, draft) }
}

/** 对外可见的单元格：无值、无公式、无样式时视为空。 */
function visibleCell(cell: ExcelCell | undefined): ExcelCell | null {
  if (!cell) return null
  if (cell.value === null && !cell.formula && !cell.style && !cell.comment) return null
  return cell
}

function cellKey(cell: ExcelCell | undefined): string {
  const visible = visibleCell(cell)
  return visible ? JSON.stringify(visible) : 'null'
}

function diffSheets(before: ExcelSheet[], after: ExcelSheet[]): CellChange[] {
  const changes: CellChange[] = []
  for (const sheet of after) {
    const previous = before.find(item => item.id === sheet.id)
    const rows = Math.max(sheet.rows.length, previous?.rows.length ?? 0)
    for (let row = 0; row < rows; row += 1) {
      const nextRow = sheet.rows[row] ?? []
      const prevRow = previous?.rows[row] ?? []
      const columns = Math.max(nextRow.length, prevRow.length)
      for (let column = 0; column < columns; column += 1) {
        const next = nextRow[column]
        const prev = prevRow[column]
        if (cellKey(next) === cellKey(prev)) continue
        changes.push({
          sheet: sheet.name,
          cell: formatA1(row + 1, column + 1),
          before: visibleCell(prev),
          after: visibleCell(next),
        })
        if (changes.length >= 5000) return changes
      }
    }
  }
  return changes
}
function describeCell(cell: ExcelCell | null): string {
  if (!cell) return '空'
  if (cell.formula) return `=${cell.formula}`
  if (cell.value === null) return '空'
  if (typeof cell.value === 'string') return `「${cell.value.slice(0, 40)}」`
  return String(cell.value)
}

function summarize(changes: CellChange[]): string[] {
  if (!changes.length) return ['没有单元格发生变化']
  const perSheet = new Map<string, number>()
  for (const change of changes) perSheet.set(change.sheet, (perSheet.get(change.sheet) ?? 0) + 1)
  const lines = [...perSheet].map(([sheet, count]) => `${sheet}：${count} 个单元格变更`)
  for (const change of changes.slice(0, 8)) {
    lines.push(`${change.sheet}!${change.cell}：${describeCell(change.before)} → ${describeCell(change.after)}`)
  }
  if (changes.length > 8) lines.push(`…另有 ${changes.length - 8} 处变更`)
  return lines
}

function previewCell(cell: ExcelCell | undefined): string {
  if (!cell) return ''
  if (cell.formula) return `=${cell.formula}`.slice(0, 60)
  if (cell.value === null) return ''
  return String(cell.value).slice(0, 60)
}

function sheetOutline(sheet: ExcelSheet): string {
  const columns = widthOf(sheet)
  const header = (sheet.rows[0] ?? [])
    .map((cell, index) => `${columnName(index + 1)}=${previewCell(cell) || '(空)'}`)
    .join(' | ')
  const sample = sheet.rows
    .slice(1, 6)
    .map((row, index) => `第 ${index + 2} 行：${row.map(cell => previewCell(cell) || '(空)').join(' | ')}`)
    .join('\n')
  return [
    `### 工作表「${sheet.name}」（${sheet.rows.length} 行 × ${columns} 列${sheet.merges.length ? `，${sheet.merges.length} 个合并区域` : ''}）`,
    header ? `第 1 行表头：${header}` : '第 1 行：空',
    sample ? `样例数据（前 5 行，用于判断公式范围）：\n${sample.slice(0, 1200)}` : '',
  ].filter(Boolean).join('\n')
}

/**
 * 组装 AI 指令的提示词：系统提示词给操作闭集，用户消息给表结构与本次指令。
 * @param project 当前工作簿。
 * @param instruction 用户自然语言指令。
 * @param sheet 可选的目标工作表；给定时提示模型优先只改这张表。
 * @returns 可直接交给 LlmRunner.complete 的 system 与 user。
 */
export function buildInstructionPrompt(project: ExcelWorkbook, instruction: string, sheet?: string): { system: string; user: string } {
  return {
    system: EXCEL_OPS_PROMPT,
    user: [
      `工作簿：${project.title}`,
      `工作表清单：\n${project.sheets.map(sheetOutline).join('\n\n')}`,
      sheet ? `本次优先修改工作表「${sheet}」。` : '',
      `用户指令：${instruction}`,
      '请只输出 JSON。',
    ].filter(Boolean).join('\n\n'),
  }
}

function safeFilename(title: string): string {
  return title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'workbook'
}

function unpackZipParts(bytes: Uint8Array): Map<string, Uint8Array> {
  const parts = new Map<string, Uint8Array>()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const entry of readCentralDirectory(bytes)) {
    try {
      parts.set(entry.name, extractEntry(bytes, view, entry))
    } catch {
      // 忽略无法解压的未知部件，补丁时原样保留。
    }
  }
  return parts
}

function csvCell(cell: ExcelCell | undefined): string {
  if (!cell) return ''
  const raw = cell.formula && cell.value === null ? `=${cell.formula}` : cell.value
  if (raw === null) return ''
  const text = typeof raw === 'boolean' ? (raw ? 'TRUE' : 'FALSE') : String(raw)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** 手工输入转单元格值：空 → null，TRUE/FALSE → 布尔，数字 → 数值，其余保留文本。 */
function manualCellValue(raw: string): CellPrimitive {
  const text = raw.trim()
  if (!text) return null
  if (text.toLowerCase() === 'true') return true
  if (text.toLowerCase() === 'false') return false
  const number = Number(text)
  return Number.isFinite(number) ? number : raw
}

/** 项目列表里的一行摘要。 */
export interface ExcelSummary {
  id: number
  title: string
  sheetCount: number
  rowCount: number
  cellCount: number
  activeSheet: string
  revision: number
  updatedAt: string
}

/** 撤销 / 重做的结果：工作簿与本次恢复的快照说明。 */
export interface ExcelHistoryResult {
  workbook: ExcelWorkbook
  /** 可撤销步数与可重做步数。 */
  undoable: number
  redoable: number
}

/** `parseXlsxInput` 的解析结果：原始字节、工作表、定义名称与标题。 */
interface ParsedXlsxInput {
  bytes: Uint8Array
  sheets: ExcelSheet[]
  definedNames?: Record<string, string>
  title: string
}

export interface ExcelImportInput {
  bytes: Uint8Array
  title?: unknown
  filename?: unknown
}

export interface ExcelApplyInput {
  instruction: unknown
  sheet?: unknown
  range?: unknown
  dryRun?: unknown
  baseRevision?: unknown
  signal?: AbortSignal | undefined
}

export interface ExcelApplyResult {
  workbook: ExcelWorkbook
  operations: ExcelOperation[]
  summary: string[]
  changed: number
  changes: CellChange[]
  dryRun: boolean
}

/** 对外返回的文件载荷：xlsx 是字节，CSV 是文本。 */
export interface ExcelExport {
  filename: string
  type: string
  body: Uint8Array | string
}

const EXCEL_ERROR_PATTERN = /#(?:REF!|DIV\/0!|VALUE!|NAME\?|N\/A|NUM!|NULL!)/i
const EXCEL_UNSAFE_FORMULA = /\b(?:WEBSERVICE|FILTERXML|DDE|EXEC|CALL|RUN|REGISTER\.ID)\s*\(|\[[^\]]+\]/i

/**
 * 工作簿检查：错误值、非法/外部公式、占位文本、空表、合并区域冲突与冻结窗格越界。
 * 纯函数，供界面、Agent 工具与测试共用。
 */
export function checkExcelWorkbook(workbook: ExcelWorkbook): ExcelCheckResult {
  const drafts: IssueDraft[] = []
  for (const sheet of workbook.sheets) {
    const headerSeen = new Map<string, string>()
    const merges: CellRange[] = []
    for (const merge of sheet.merges) {
      const parsed = mergeRangeOf(merge)
      if (!parsed || parsed.endRow > MAX_ROWS || parsed.endColumn > MAX_COLUMNS) {
        drafts.push({
          level: 'error', code: 'EXCEL_BAD_MERGE', path: `工作表「${sheet.name}」`, sheet: sheet.name, range: merge,
          message: `合并区域 ${merge} 无效或超出范围。`,
        })
        continue
      }
      const overlap = merges.find(item => item.startRow <= parsed.endRow && item.endRow >= parsed.startRow
        && item.startColumn <= parsed.endColumn && item.endColumn >= parsed.startColumn)
      if (overlap) {
        drafts.push({
          level: 'warning', code: 'EXCEL_MERGE_OVERLAP', path: `工作表「${sheet.name}」`, sheet: sheet.name, range: merge,
          message: `合并区域 ${merge} 与 ${formatA1(overlap.startRow, overlap.startColumn)}:${formatA1(overlap.endRow, overlap.endColumn)} 重叠。`,
        })
      }
      merges.push(parsed)
    }
    if (sheet.frozen && (sheet.frozen.rows > MAX_ROWS || sheet.frozen.columns > MAX_COLUMNS)) {
      drafts.push({
        level: 'warning', code: 'EXCEL_FROZEN_OUT_OF_RANGE', path: `工作表「${sheet.name}」`, sheet: sheet.name,
        message: '冻结窗格超出工作表行列上限。',
        suggest: { op: 'setFreeze', sheet: sheet.name, rows: Math.min(sheet.frozen.rows, MAX_ROWS), columns: Math.min(sheet.frozen.columns, MAX_COLUMNS) },
      })
    }
    sheet.rows.forEach((row, rowIndex) => {
      row.forEach((cell, columnIndex) => {
        if (cell.value === null && cell.formula === undefined && !cell.style && !cell.comment) return
        const cellRef = formatA1(rowIndex + 1, columnIndex + 1)
        const path = `工作表「${sheet.name}」${cellRef}`
        if (cell.formula) {
          if (EXCEL_UNSAFE_FORMULA.test(cell.formula)) {
            drafts.push({
              level: 'error', code: 'EXCEL_UNSAFE_FORMULA', path, sheet: sheet.name, cell: cellRef,
              message: `公式 =${cell.formula.slice(0, 60)} 含外部引用或不安全的取数函数。`,
            })
          }
          if (EXCEL_ERROR_PATTERN.test(cell.value === null ? '' : String(cell.value))) {
            drafts.push({
              level: 'error', code: 'EXCEL_FORMULA_ERROR', path, sheet: sheet.name, cell: cellRef,
              message: `公式 =${cell.formula.slice(0, 60)} 返回错误值 ${String(cell.value)}。`,
            })
          }
        } else if (typeof cell.value === 'string') {
          if (EXCEL_ERROR_PATTERN.test(cell.value)) {
            drafts.push({
              level: 'warning', code: 'EXCEL_ERROR_TEXT', path, sheet: sheet.name, cell: cellRef,
              message: `单元格包含错误值文本 ${cell.value}。`,
            })
          }
          if (isPlaceholder(cell.value)) {
            drafts.push({
              level: 'warning', code: 'EXCEL_PLACEHOLDER', path, sheet: sheet.name, cell: cellRef,
              message: `单元格包含占位内容「${cell.value.slice(0, 30)}」。`,
            })
          }
        }
        if (rowIndex === 0 && typeof cell.value === 'string' && cell.value.trim()) {
          const key = cell.value.trim()
          const previous = headerSeen.get(key)
          if (previous) {
            drafts.push({
              level: 'warning', code: 'EXCEL_DUPLICATE_HEADER', path, sheet: sheet.name, cell: cellRef, range: `${previous}:${cellRef}`,
              message: `表头「${key}」重复出现。`,
            })
          } else {
            headerSeen.set(key, cellRef)
          }
        }
      })
    })
    for (const rule of sheet.validations ?? []) {
      let range: CellRange
      try { range = parseRange(rule.range) } catch { continue }
      for (let row = range.startRow; row <= Math.min(range.endRow, sheet.rows.length); row += 1) {
        for (let column = range.startColumn; column <= Math.min(range.endColumn, MAX_COLUMNS); column += 1) {
          const cell = sheet.rows[row - 1]?.[column - 1]
          if (!cell || cell.value === null || cell.formula) continue
          if (!validationFails(rule, cell)) continue
          const cellRef = formatA1(row, column)
          drafts.push({
            level: 'error', code: 'EXCEL_VALIDATION_FAILED', path: `工作表「${sheet.name}」${cellRef}`,
            sheet: sheet.name, cell: cellRef, range: rule.range,
            message: `单元格不符合数据验证：${rule.error || rule.type}`,
          })
        }
      }
    }
    const hasContent = sheet.rows.some(row => row.some(cell =>
      cell.value !== null || cell.formula !== undefined || Boolean(cell.style) || Boolean(cell.comment)))
    if (!hasContent && sheet.merges.length === 0) {
      drafts.push({
        level: 'info', code: 'EXCEL_EMPTY_SHEET', path: `工作表「${sheet.name}」`, sheet: sheet.name,
        message: '工作表为空，可以填写数据或删除该表。',
      })
    }
  }
  return buildCheckResult(drafts)
}

/**
 * 工作簿项目服务：一处管理导入的项目、AI 操作、行列 / 工作表 / 合并编辑与撤销重做，落盘为单个 JSON。
 */
export class ExcelService {
  private readonly db: JsonDatabase<ExcelDb>
  private readonly sourceDir: string

  constructor(private readonly deps: { llm: LlmRunner; office?: OfficeDocumentAdapter }, file: string = excelFile()) {
    this.sourceDir = join(dirname(file), 'excel-sources')
    this.db = new JsonDatabase<ExcelDb>({
      file,
      label: 'Excel 项目库',
      empty: emptyDb,
      normalize: normalizeDb,
      cap: (db) => {
        if (db.projects.length > MAX_PROJECTS) db.projects.splice(0, db.projects.length - MAX_PROJECTS)
        for (const project of db.projects) {
          if (project.history.length > MAX_HISTORY) project.history.splice(0, project.history.length - MAX_HISTORY)
          if (project.future.length > MAX_HISTORY) project.future.splice(0, project.future.length - MAX_HISTORY)
        }
      },
    })
  }

  /** 读取项目库；缺失、损坏或旧版格式时重建空库（v2 不迁移旧数据）。 */
  init(): Promise<void> {
    return this.db.init()
  }

  /** 项目列表摘要（不含单元格数据）。 */
  list(): ExcelSummary[] {
    return this.db.get().projects
      .map(record => ({
        id: record.id,
        title: record.title,
        sheetCount: record.sheets.length,
        rowCount: record.sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0),
        cellCount: record.sheets.reduce((sum, sheet) => sum + sheet.rows.reduce((rowSum, row) => rowSum + row.length, 0), 0),
        activeSheet: record.activeSheet,
        revision: record.revision,
        updatedAt: record.updatedAt,
      }))
      .sort((a, b) => b.id - a.id)
  }

  /** 取单个工作簿的完整模型（深拷贝）。 */
  get(id: number): ExcelWorkbook {
    return publicView(this.record(id))
  }

  /** 检查工作簿：错误值、非法公式、占位文本、空表与合并冲突。 */
  check(id: number): ExcelCheckResult {
    return checkExcelWorkbook(this.get(id))
  }

  /** 设置冻结窗格：rows / columns 为 0 时取消冻结。 */
  setFreeze(id: number, input: { sheet?: unknown; rows?: unknown; columns?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const rows = optionalNonNegativeInt(input.rows, 'rows', MAX_ROWS)
    const columns = optionalNonNegativeInt(input.columns, 'columns', MAX_COLUMNS)
    return this.commit(id, [{ op: 'setFreeze', sheet: sheet.name, rows, columns }], rows || columns ? '冻结窗格' : '取消冻结')
  }

  /**
   * 新建空白工作簿：一张初始表，活动表指向它。
   * @param input 标题；缺省为「未命名工作簿」。
   * @returns 新建工作簿的完整模型。
   */
  async create(input: { title?: unknown } = {}): Promise<ExcelWorkbook> {
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : '未命名工作簿'
    return this.db.mutate((db) => {
      const now = new Date().toISOString()
      const sheet = blankSheet('Sheet1')
      const record: ExcelRecord = {
        id: db.nextId++,
        title,
        sheets: [sheet],
        activeSheet: sheet.id,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        history: [],
        future: [],
      }
      db.projects.push(record)
      return structuredClone(publicView(record))
    })
  }

  /** 解析 .xlsx 字节：校验上限、宏与旧版格式，返回工作表、定义名称、标题与原始字节。 */
  private async parseXlsxInput(input: ExcelImportInput): Promise<ParsedXlsxInput> {
    const filename = typeof input.filename === 'string' ? input.filename.slice(0, 200) : ''
    let bytes = input.bytes
    if (bytes.length === 0) throw new Error('请选择要导入的 .xlsx 文件')
    if (bytes.length > MAX_SOURCE_BYTES) throw new Error(`文件超过 ${Math.floor(MAX_SOURCE_BYTES / 1024 / 1024)} MB 上限`)
    if (/\.xlsm$/i.test(filename)) throw new Error('不支持含宏的工作簿（.xlsm），请另存为 .xlsx 后重试')
    if (/\.xls$/i.test(filename)) {
      if (!this.deps.office) throw new Error('不支持旧版 .xls；请另存为 .xlsx 后重试，或启用桌面端 Office 引擎')
      bytes = await this.deps.office.convertToXlsx(bytes, filename)
    }
    const parsed = readXlsx(bytes)
    if (parsed.meta.hasMacros) throw new Error('工作簿包含 VBA 宏（vbaProject.bin），已拒绝导入；请另存为不含宏的 .xlsx')
    if (parsed.sheets.length > MAX_SHEETS) throw new Error(`工作表数量 ${parsed.sheets.length} 超过 ${MAX_SHEETS} 张上限`)
    for (const sheet of parsed.sheets) {
      if (sheet.rows.length > MAX_ROWS) throw new Error(`工作表「${sheet.name}」有 ${sheet.rows.length} 行，超过 ${MAX_ROWS} 行上限`)
      const columns = widthOf(sheet)
      if (columns > MAX_COLUMNS) throw new Error(`工作表「${sheet.name}」有 ${columns} 列，超过 ${MAX_COLUMNS} 列上限`)
      const cells = sheet.rows.reduce((sum, row) => sum + row.length, 0)
      if (cells > MAX_CELLS) throw new Error(`工作表「${sheet.name}」有 ${cells} 个单元格，超过 ${MAX_CELLS} 上限`)
    }
    const fallbackTitle = filename.replace(/\.[^.]+$/, '').slice(0, 200)
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : fallbackTitle || '未命名工作簿'
    return { bytes, sheets: parsed.sheets, ...(parsed.definedNames ? { definedNames: parsed.definedNames } : {}), title }
  }

  /**
   * 导入 .xlsx 字节创建项目：拒绝宏、旧版 .xls 与超限文件。
   * @param input 文件字节、可选标题与来源文件名。
   * @returns 新建工作簿的完整模型。
   */
  async importXlsx(input: ExcelImportInput): Promise<ExcelWorkbook> {
    const parsed = await this.parseXlsxInput(input)
    const workbook = await this.db.mutate((db) => {
      const now = new Date().toISOString()
      const record: ExcelRecord = {
        id: db.nextId++,
        title: parsed.title,
        sheets: parsed.sheets,
        activeSheet: parsed.sheets[0]?.id ?? '',
        ...(parsed.definedNames ? { definedNames: parsed.definedNames } : {}),
        revision: 0,
        createdAt: now,
        updatedAt: now,
        history: [],
        future: [],
      }
      db.projects.push(record)
      return structuredClone(publicView(record))
    })
    await this.saveSource(workbook.id, parsed.bytes)
    return workbook
  }

  /**
   * 用新的 .xlsx 字节覆盖已有工作簿的内容（保留 id，记一步撤销，递增 revision）。
   * 工作簿不存在时抛出可读错误。
   * @param id - 已有项目 id。
   * @param input - 文件字节、可选标题与来源文件名。
   * @returns 更新后的工作簿。
   */
  async replaceXlsx(id: number, input: ExcelImportInput): Promise<ExcelWorkbook> {
    const parsed = await this.parseXlsxInput(input)
    const workbook = await this.db.mutate((db) => {
      const project = findRecord(db, id)
      pushHistory(project, '重新导入文件')
      project.title = parsed.title
      project.sheets = parsed.sheets
      project.activeSheet = parsed.sheets[0]?.id ?? ''
      if (parsed.definedNames) project.definedNames = parsed.definedNames
      else delete project.definedNames
      project.future = []
      return this.finishEdit(project)
    })
    await this.saveSource(workbook.id, parsed.bytes)
    return workbook
  }

  private async saveSource(id: number, bytes: Uint8Array): Promise<void> {
    try {
      await mkdir(this.sourceDir, { recursive: true })
      await writeFile(join(this.sourceDir, `${id}.xlsx`), bytes)
    } catch {
      // 原包缓存失败不影响项目使用；补丁保存会回退为完整导出。
    }
  }

  /** 在原 XLSX 包上做字节级补丁保存：仅更新模型核心部件，保留原包里的图表、批注与未知扩展。 */
  async exportPatched(id: number): Promise<ExcelExport> {
    const record = this.record(id)
    const filename = `${safeFilename(record.title)}-patch.xlsx`
    let original: Uint8Array | null = null
    try {
      original = new Uint8Array(await readFile(join(this.sourceDir, `${id}.xlsx`)))
    } catch {
      original = null
    }
    const generated = buildXlsx(record.sheets, record.definedNames)
    if (!original) {
      return { filename, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: generated }
    }
    const generatedParts = unpackZipParts(generated)
    const originalParts = unpackZipParts(original)
    const updates: Record<string, Uint8Array> = {}
    const coreNames = new Set<string>([
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      ...record.sheets.map((_sheet, index) => `xl/worksheets/sheet${index + 1}.xml`),
    ])
    for (const name of coreNames) {
      if (!originalParts.has(name)) continue
      const data = generatedParts.get(name)
      if (data) updates[name] = data
    }
    const hasCustomParts = [...originalParts.keys()].some(name =>
      !name.startsWith('xl/worksheets/') && !name.startsWith('xl/theme/') && !name.startsWith('_rels/')
      && !name.startsWith('xl/_rels/') && !['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/sharedStrings.xml', 'docProps/core.xml', 'docProps/app.xml'].includes(name)
      && !name.startsWith('docProps/') && !name.startsWith('xl/calcChain'))
    if (!hasCustomParts) {
      for (const [name, data] of generatedParts) updates[name] = data
    }
    return {
      filename,
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: patchZip(original, { updates }),
    }
  }

  /** 从二维文本网格创建单表工作簿（供 PDF/文本转换等内部联动使用）。 */
  async importRows(input: { rows?: unknown; title?: unknown; sheetName?: unknown }): Promise<ExcelWorkbook> {
    const rawRows = Array.isArray(input.rows) ? input.rows : []
    const grid: ExcelCell[][] = []
    let cells = 0
    for (const raw of rawRows.slice(0, MAX_ROWS)) {
      if (!Array.isArray(raw)) continue
      const line: ExcelCell[] = []
      for (const item of (raw as unknown[]).slice(0, MAX_COLUMNS)) {
        if (typeof item === 'number' || typeof item === 'boolean' || item === null) line.push({ value: item })
        else line.push(csvImportedCell(typeof item === 'string' ? item : item === undefined ? '' : JSON.stringify(item)))
        cells += 1
        if (cells > MAX_CELLS) throw new Error(`导入内容超过 ${MAX_CELLS} 个单元格上限`)
      }
      grid.push(line)
    }
    if (!grid.length) throw new Error('没有可导入的表格内容')
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : '导入的表格'
    const wanted = typeof input.sheetName === 'string' && input.sheetName.trim() ? input.sheetName.trim() : 'Sheet1'
    const name = isSheetNameValid(wanted) ? wanted : 'Sheet1'
    const sheet: ExcelSheet = { id: randomUUID(), name, rows: grid, merges: [] }
    return this.db.mutate((db) => {
      const now = new Date().toISOString()
      const record: ExcelRecord = {
        id: db.nextId++, title, sheets: [sheet], activeSheet: sheet.id,
        revision: 0, createdAt: now, updatedAt: now, history: [], future: [],
      }
      db.projects.push(record)
      return structuredClone(publicView(record))
    })
  }

  /** 解析 CSV 字节：支持引号、转义引号与字段内换行，校验行列与单元格上限。 */
  private parseCsvInput(input: { bytes: Uint8Array; filename?: unknown; title?: unknown }): { sheet: ExcelSheet; title: string } {
    const filename = typeof input.filename === 'string' ? input.filename.slice(0, 200) : ''
    if (!input.bytes.length) throw new Error('请选择要导入的 .csv 文件')
    if (input.bytes.length > MAX_SOURCE_BYTES) throw new Error(`文件超过 ${Math.floor(MAX_SOURCE_BYTES / 1024 / 1024)} MB 上限`)
    const grid = parseCsvGrid(new TextDecoder('utf-8', { fatal: false }).decode(input.bytes))
    if (!grid.length) throw new Error('CSV 里没有可读取的数据行')
    if (grid.length > MAX_ROWS) throw new Error(`CSV 有 ${grid.length} 行，超过 ${MAX_ROWS} 行上限`)
    const columns = Math.max(...grid.map(row => row.length))
    if (columns > MAX_COLUMNS) throw new Error(`CSV 有 ${columns} 列，超过 ${MAX_COLUMNS} 列上限`)
    if (grid.reduce((sum, row) => sum + row.length, 0) > MAX_CELLS) throw new Error(`CSV 超过 ${MAX_CELLS} 个单元格上限`)
    const rows = grid.map(row => Array.from({ length: columns }, (_, index) => csvImportedCell(row[index] ?? '')))
    const fallbackTitle = filename.replace(/\.[^.]+$/, '').slice(0, 200)
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : fallbackTitle || '导入的表格'
    const rawName = (fallbackTitle || 'Sheet1').replace(/[[\]:*?/\\]/g, '_').slice(0, MAX_SHEET_NAME_CHARS) || 'Sheet1'
    const sheet: ExcelSheet = { id: randomUUID(), name: rawName, rows, merges: [] }
    return { sheet, title }
  }

  /**
   * 导入 CSV（UTF-8，可带 BOM）创建单表工作簿；支持引号、转义引号与字段内换行。
   * 数值 / 布尔自动识别，其余按文本保存；超出工作簿行列与单元格上限时拒绝。
   */
  async importCsv(input: { bytes: Uint8Array; filename?: unknown; title?: unknown }): Promise<ExcelWorkbook> {
    const parsed = this.parseCsvInput(input)
    return this.db.mutate((db) => {
      const now = new Date().toISOString()
      const record: ExcelRecord = {
        id: db.nextId++, title: parsed.title, sheets: [parsed.sheet], activeSheet: parsed.sheet.id,
        revision: 0, createdAt: now, updatedAt: now, history: [], future: [],
      }
      db.projects.push(record)
      return structuredClone(publicView(record))
    })
  }

  /**
   * 用新的 CSV 字节覆盖已有工作簿的内容（保留 id，记一步撤销，递增 revision）。
   * @param id - 已有项目 id。
   * @param input - 文件字节、可选标题与来源文件名。
   * @returns 更新后的工作簿。
   */
  async replaceCsv(id: number, input: { bytes: Uint8Array; filename?: unknown; title?: unknown }): Promise<ExcelWorkbook> {
    const parsed = this.parseCsvInput(input)
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      pushHistory(project, '重新导入文件')
      project.title = parsed.title
      project.sheets = [parsed.sheet]
      project.activeSheet = parsed.sheet.id
      delete project.definedNames
      project.future = []
      return this.finishEdit(project)
    })
  }

  /** 重命名项目标题。 */
  rename(id: number, title: unknown): Promise<ExcelWorkbook> {
    return this.db.mutate((db) => {
      const record = findRecord(db, id)
      if (typeof title !== 'string' || !title.trim()) throw new Error('标题不能为空')
      record.title = title.trim().slice(0, 200)
      record.updatedAt = new Date().toISOString()
      return structuredClone(publicView(record))
    })
  }

  /** 删除项目。 */
  remove(id: number): Promise<{ id: number; deleted: true }> {
    return this.db.mutate((db) => {
      const index = db.projects.findIndex(item => item.id === id)
      if (index < 0) throw new Error(`Excel 项目 #${id} 不存在`)
      db.projects.splice(index, 1)
      return { id, deleted: true as const }
    })
  }

  /**
   * 手工写入一个单元格：以 `=` 开头按公式，否则按值解析。与 AI 指令写回同一份模型。
   * @param id 项目 id。
   * @param input 工作表名或 id、A1 地址与用户输入。
   * @returns 更新后的工作簿。
   */
  setCell(id: number, input: { sheet?: unknown; cell?: unknown; value?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const cell = typeof input.cell === 'string' ? input.cell.trim().toUpperCase() : ''
    if (!parseA1(cell)) throw new Error('单元格地址无效')
    const raw = typeof input.value === 'string'
      ? input.value
      : typeof input.value === 'number' || typeof input.value === 'boolean' ? String(input.value) : ''
    const operation: ExcelOperation = raw.trim().startsWith('=')
      ? { op: 'setFormula', sheet: sheet.name, cell, formula: normalizeFormula(raw.trim()) }
      : { op: 'setCell', sheet: sheet.name, cell, value: manualCellValue(raw) }
    return this.commit(id, [operation], '手工写单元格')
  }

  /**
   * 给一个区域设置单元格样式（加粗、颜色、填充、对齐、数字格式）。
   * @param id 项目 id。
   * @param input 工作表名或 id、A1 区域与样式字段。
   * @returns 更新后的工作簿。
   */
  setStyle(id: number, input: { sheet?: unknown; range?: unknown; style?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const range = typeof input.range === 'string' ? input.range.trim().toUpperCase() : ''
    parseRange(range)
    const style = normalizeStyle(input.style)
    if (!style) throw new Error('请至少选择一个样式项')
    return this.commit(id, [{ op: 'setStyle', sheet: sheet.name, range, style }], '设置样式')
  }

  /**
   * 保存列宽（以 Excel 字符单位计）：按给定数组整体替换该表的列宽。
   * @param id 项目 id。
   * @param input 工作表名或 id，以及列宽数组（第 i 项对应第 i+1 列）。
   * @returns 更新后的工作簿。
   */
  setColumnWidths(id: number, input: { sheet?: unknown; widths?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const widths = Array.isArray(input.widths)
      ? input.widths.slice(0, MAX_COLUMNS).map(value => Math.max(4, Math.min(80, Math.round((Number(value) || 8.43) * 10) / 10)))
      : []
    if (!widths.length) throw new Error('列宽数组不能为空')
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      pushHistory(project, '调整列宽')
      const target = project.sheets.find(item => item.id === sheet.id)
      if (!target) throw new Error(`工作表「${sheet.name}」不存在`)
      target.columnWidths = widths
      project.future = []
      return this.finishEdit(project)
    })
  }

  /**
   * 填充一个区域：公式模板按相对引用逐格平移，值则整片写入。
   * @param id 项目 id。
   * @param input 工作表名或 id、A1 区域与值或公式。
   * @returns 更新后的工作簿。
   */
  setRange(id: number, input: { sheet?: unknown; range?: unknown; value?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const range = typeof input.range === 'string' ? input.range.trim().toUpperCase() : ''
    parseRange(range)
    const raw = typeof input.value === 'string' ? input.value : ''
    const operation: ExcelOperation = raw.trim().startsWith('=')
      ? { op: 'fillRange', sheet: sheet.name, range, formula: normalizeFormula(raw.trim()) }
      : { op: 'fillRange', sheet: sheet.name, range, value: cellValueOf(input.value) }
    return this.commit(id, [operation], '填充区域')
  }

  /**
   * 拖拽填充柄复制：把源区域的值 / 公式 / 样式按块平铺到目标区域（目标需包含源区域）。
   * 公式按相对引用平移；落在源区域内的单元格保持原样。
   */
  async copyRange(id: number, input: { sheet?: unknown; source?: unknown; target?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const sourceText = typeof input.source === 'string' ? input.source.trim().toUpperCase() : ''
    const targetText = typeof input.target === 'string' ? input.target.trim().toUpperCase() : ''
    if (!sourceText || !targetText) throw new Error('复制填充需要源区域和目标区域')
    const source = parseRange(sourceText)
    const target = parseRange(targetText)
    if (target.startRow > source.startRow || target.endRow < source.endRow
      || target.startColumn > source.startColumn || target.endColumn < source.endColumn) {
      throw new Error('目标区域必须包含源区域')
    }
    const sourceHeight = source.endRow - source.startRow + 1
    const sourceWidth = source.endColumn - source.startColumn + 1
    const snapshot: ExcelCell[][] = []
    for (let row = source.startRow; row <= source.endRow; row += 1) {
      const line: ExcelCell[] = []
      for (let column = source.startColumn; column <= source.endColumn; column += 1) {
        const cell = sheet.rows[row - 1]?.[column - 1]
        line.push(cell ? structuredClone(cell) : emptyCell())
      }
      snapshot.push(line)
    }
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      pushHistory(project, '拖拽填充')
      const targetSheet = findSheet(project.sheets, sheet.name)
      for (let row = target.startRow; row <= target.endRow; row += 1) {
        for (let column = target.startColumn; column <= target.endColumn; column += 1) {
          if (row >= source.startRow && row <= source.endRow && column >= source.startColumn && column <= source.endColumn) continue
          const sourceRow = source.startRow + ((row - target.startRow) % sourceHeight)
          const sourceColumn = source.startColumn + ((column - target.startColumn) % sourceWidth)
          const template = snapshot[sourceRow - source.startRow]?.[sourceColumn - source.startColumn] ?? emptyCell()
          const copied: ExcelCell = { value: template.value }
          if (template.formula !== undefined) {
            copied.formula = translateFormula(template.formula, row - sourceRow, column - sourceColumn)
            copied.value = null
          }
          if (template.style !== undefined) copied.style = structuredClone(template.style)
          writeCell(targetSheet, row, column, copied)
        }
      }
      project.future = []
      return this.finishEdit(project)
    })
  }

  /** 在第 at 行前插入若干空行。 */
  insertRows(id: number, input: { sheet?: unknown; at?: unknown; count?: unknown }): Promise<ExcelWorkbook> {
    return this.rowOperation(id, 'insertRow', input, '插入行')
  }

  /** 删除第 at 行起的若干行。 */
  removeRows(id: number, input: { sheet?: unknown; at?: unknown; count?: unknown }): Promise<ExcelWorkbook> {
    return this.rowOperation(id, 'deleteRow', input, '删除行')
  }

  /** 在第 at 列前插入若干空列。 */
  insertColumns(id: number, input: { sheet?: unknown; at?: unknown; count?: unknown }): Promise<ExcelWorkbook> {
    return this.columnOperation(id, 'insertColumn', input, '插入列')
  }

  /** 删除第 at 列起的若干列。 */
  removeColumns(id: number, input: { sheet?: unknown; at?: unknown; count?: unknown }): Promise<ExcelWorkbook> {
    return this.columnOperation(id, 'deleteColumn', input, '删除列')
  }

  /**
   * 新增工作表并设为活动表。
   * @param name 表名；省略或重名时自动生成唯一名。
   */
  addSheet(id: number, name?: unknown): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const wanted = typeof name === 'string' && name.trim() ? name.trim() : `Sheet${record.sheets.length + 1}`
    if (!isSheetNameValid(wanted)) throw new Error(`工作表名不合规（1-${MAX_SHEET_NAME_CHARS} 个字符，不能含 []:*?/\\）`)
    return this.db.mutate((db) => {
      const target = findRecord(db, id)
      const created = blankSheet(uniqueSheetName(target.sheets, wanted))
      target.sheets.push(created)
      target.activeSheet = created.id
      return this.finishEdit(target)
    })
  }

  /** 把其他工作簿的工作表追加到当前工作簿；同名表自动加序号。 */
  async appendWorkbook(id: number, otherId: number): Promise<ExcelWorkbook> {
    if (id === otherId) throw new Error('不能把工作簿追加到自己')
    const other = this.get(otherId)
    const record = this.record(id)
    const names = new Set(record.sheets.map(sheet => sheet.name))
    const incoming = other.sheets.map(sheet => {
      let name = sheet.name
      for (let suffix = 2; names.has(name); suffix += 1) name = `${sheet.name} (${suffix})`
      names.add(name)
      return { ...structuredClone(sheet), id: randomUUID(), name }
    })
    return this.db.mutate((db) => {
      const target = findRecord(db, id)
      pushHistory(target, `追加工作簿 #${otherId}`)
      target.sheets.push(...incoming)
      target.future = []
      return this.finishEdit(target)
    })
  }

  /** 定义或删除工作簿级名称；ref 为空表示删除。 */
  setDefinedName(id: number, name: string, ref: string): Promise<ExcelWorkbook> {
    const clean = name.trim()
    if (!/^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*$/.test(clean)) throw new Error('名称必须以字母、下划线或中文开头，只能包含字母、数字、下划线、点和中文')
    if (/^[A-Z]{1,3}\d+$/i.test(clean)) throw new Error('名称不能与单元格地址相同（如 A1）')
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      pushHistory(project, ref.trim() ? `定义名称 ${clean}` : `删除名称 ${clean}`)
      const next = { ...(project.definedNames ?? {}) }
      if (ref.trim()) next[clean] = ref.trim().slice(0, 500)
      else delete next[clean]
      if (Object.keys(next).length) project.definedNames = next
      else delete project.definedNames
      project.future = []
      return this.finishEdit(project)
    })
  }

  /** 重命名工作表（按名称或 id 定位）。 */
  renameSheet(id: number, sheet: unknown, name: unknown): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const target = this.sheetRef(record, sheet)
    if (typeof name !== 'string' || !name.trim()) throw new Error('工作表名不能为空')
    if (!isSheetNameValid(name.trim())) throw new Error(`工作表名不合规（1-${MAX_SHEET_NAME_CHARS} 个字符，不能含 []:*?/\\）`)
    return this.commit(id, [{ op: 'renameSheet', sheet: target.name, name: name.trim() }], '重命名工作表')
  }

  /** 删除工作表；至少保留一张，删活动表时切到第一张。 */
  removeSheet(id: number, sheet: unknown): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const target = this.sheetRef(record, sheet)
    if (record.sheets.length <= 1) throw new Error('工作簿至少保留一张工作表')
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      const index = project.sheets.findIndex(item => item.id === target.id)
      if (index < 0) throw new Error(`工作表「${target.name}」不存在`)
      project.sheets.splice(index, 1)
      if (!project.sheets.some(item => item.id === project.activeSheet)) project.activeSheet = project.sheets[0]?.id ?? ''
      return this.finishEdit(project)
    })
  }

  /** 复制工作表（副本名自动去重，插在原表之后）。 */
  duplicateSheet(id: number, sheet: unknown): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const target = this.sheetRef(record, sheet)
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      const index = project.sheets.findIndex(item => item.id === target.id)
      if (index < 0) throw new Error(`工作表「${target.name}」不存在`)
      const copy: ExcelSheet = { ...structuredClone(project.sheets[index] as ExcelSheet), id: randomUUID(), name: uniqueSheetName(project.sheets, `${target.name} 副本`) }
      project.sheets.splice(index + 1, 0, copy)
      project.activeSheet = copy.id
      return this.finishEdit(project)
    })
  }

  /** 查找替换：默认作用于当前工作表，支持大小写与替换全部。 */
  findReplace(id: number, input: { sheet?: unknown; find?: unknown; replace?: unknown; matchCase?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({
      op: 'findReplace', sheet: sheet.name, find: input.find, replace: input.replace,
      ...(input.matchCase === true ? { matchCase: true } : {}),
    })
    return this.commit(id, [operation], '查找替换')
  }

  /** 给选区添加条件格式（文本包含 / 数值比较 / 区间 / 重复值）。 */
  addConditionalFormat(id: number, input: Record<string, unknown>): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({ ...input, op: 'addConditionalFormat', sheet: sheet.name })
    return this.commit(id, [operation], '添加条件格式')
  }

  /** 清除当前表或指定范围内的条件格式。 */
  clearConditionalFormats(id: number, input: { sheet?: unknown; range?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({
      op: 'clearConditionalFormats', sheet: sheet.name,
      ...(typeof input.range === 'string' && input.range.trim() ? { range: input.range } : {}),
    })
    return this.commit(id, [operation], '清除条件格式')
  }

  setDataValidation(id: number, input: Record<string, unknown>): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({ ...input, op: 'setDataValidation', sheet: sheet.name })
    return this.commit(id, [operation], '设置数据验证')
  }

  clearDataValidations(id: number, input: { sheet?: unknown; range?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({
      op: 'clearDataValidations', sheet: sheet.name,
      ...(typeof input.range === 'string' && input.range.trim() ? { range: input.range } : {}),
    })
    return this.commit(id, [operation], '清除数据验证')
  }

  setFilter(id: number, input: { sheet?: unknown; range?: unknown; rules?: unknown; hasHeader?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({
      op: 'setFilter', sheet: sheet.name, range: input.range, rules: input.rules,
      ...(input.hasHeader === false ? { hasHeader: false } : {}),
    })
    return this.commit(id, [operation], '设置筛选')
  }

  clearFilter(id: number, input: { sheet?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    return this.commit(id, [{ op: 'clearFilter', sheet: sheet.name }], '清除筛选')
  }

  addChart(id: number, input: Record<string, unknown>): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({ ...input, op: 'addChart', sheet: sheet.name })
    return this.commit(id, [operation], '添加图表')
  }

  removeChart(id: number, input: { sheet?: unknown; chartId?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const chartId = typeof input.chartId === 'string' ? input.chartId : ''
    return this.commit(id, [{ op: 'removeChart', sheet: sheet.name, chartId }], '删除图表')
  }

  addPivotTable(id: number, input: Record<string, unknown>): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({ ...input, op: 'addPivotTable', sheet: sheet.name })
    return this.commit(id, [operation], '创建数据透视表')
  }

  removePivotTable(id: number, input: { sheet?: unknown; pivotId?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const pivotId = typeof input.pivotId === 'string' ? input.pivotId : ''
    return this.commit(id, [{ op: 'removePivotTable', sheet: sheet.name, pivotId }], '删除数据透视表')
  }

  /** 按当前源数据重算所有或指定透视表输出。 */
  refreshPivotTables(id: number, input: { sheet?: unknown; pivotId?: unknown } = {}): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = input.sheet ? this.sheetRef(record, input.sheet) : undefined
    const pivotId = typeof input.pivotId === 'string' ? input.pivotId : ''
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      const pivots = project.sheets.flatMap(item => (item.pivotTables ?? []).map(pivot => ({ sheetName: item.name, pivot })))
        .filter(item => (!sheet || item.sheetName === sheet.name) && (!pivotId || item.pivot.id === pivotId))
      if (!pivots.length) throw new Error(pivotId ? `透视表 ${pivotId} 不存在` : '没有可刷新的数据透视表')
      const draft = structuredClone(project.sheets)
      for (const item of pivots) {
        const source = draft.find(candidate => candidate.name === item.pivot.sourceSheet)
          ?? draft.find(candidate => candidate.id === item.pivot.sourceSheet)
        if (!source) throw new Error(`透视表源工作表「${item.pivot.sourceSheet}」不存在`)
        item.pivot.sourceSheet = source.name
        const target = draft.find(candidate => candidate.name === (item.pivot.targetSheet || item.sheetName)) ?? source
        computePivot(draft, item.pivot, target)
      }
      pushHistory(project, '刷新数据透视表')
      project.sheets = draft
      project.future = []
      return this.finishEdit(project)
    })
  }

  setComment(id: number, input: { sheet?: unknown; cell?: unknown; text?: unknown; author?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({ ...input, op: 'setComment', sheet: sheet.name })
    return this.commit(id, [operation], '设置批注')
  }

  removeComment(id: number, input: { sheet?: unknown; cell?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const operation = normalizeOperation({ ...input, op: 'removeComment', sheet: sheet.name })
    return this.commit(id, [operation], '删除批注')
  }

  /** 合并区域；与已有合并重叠时拒绝。 */
  merge(id: number, input: { sheet?: unknown; range?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const range = typeof input.range === 'string' ? input.range.trim().toUpperCase() : ''
    return this.commit(id, [{ op: 'mergeRange', sheet: sheet.name, range }], '合并单元格')
  }

  /** 取消合并：删除覆盖给定范围的全部合并。 */
  unmerge(id: number, input: { sheet?: unknown; range?: unknown }): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const range = parseRange(typeof input.range === 'string' ? input.range.trim().toUpperCase() : '')
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      const target = findSheet(project.sheets, sheet.name)
      target.merges = target.merges.filter((merge) => {
        const parsed = mergeRangeOf(merge)
        if (!parsed) return false
        return !(parsed.startRow <= range.endRow && parsed.endRow >= range.startRow
          && parsed.startColumn <= range.endColumn && parsed.endColumn >= range.startColumn)
      })
      return this.finishEdit(project)
    })
  }

  /** 导出 .xlsx：公式带 <f>，原有缓存值与样式随模型一起写出。 */
  exportXlsx(id: number): ExcelExport {
    const record = this.record(id)
    return {
      filename: `${safeFilename(record.title)}.xlsx`,
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: buildXlsx(record.sheets, record.definedNames),
    }
  }

  /**
   * 导出单个工作表为 CSV（UTF-8 带 BOM，Excel 直接打开中文不乱码）。
   * @param id 项目 id。
   * @param sheet 工作表名或 id；省略时取第一张。
   * @returns 文件名、MIME 与 CSV 文本。
   */
  exportCsv(id: number, sheet?: string): ExcelExport {
    const record = this.record(id)
    const target = sheet ? findSheet(record.sheets, sheet) : record.sheets[0]
    if (!target) throw new Error(sheet ? `工作表「${sheet}」不存在` : '项目里没有工作表')
    const columns = widthOf(target)
    const lines = target.rows.map((row) => {
      const cells = Array.from({ length: columns }, (_, index) => csvCell(row[index]))
      while (cells.length && cells[cells.length - 1] === '') cells.pop()
      return cells.join(',')
    })
    return {
      filename: `${safeFilename(record.title)}-${safeFilename(target.name)}.csv`,
      type: 'text/csv; charset=utf-8',
      body: `\uFEFF${lines.join('\r\n')}\r\n`,
    }
  }

  /**
   * 用 LibreOffice 重算全部公式，把缓存值写回模型；没有桌面端 Office 引擎时给出可行动错误。
   * @param id 项目 id。
   * @returns 更新后的工作簿。
   */
  async recalculate(id: number): Promise<ExcelWorkbook> {
    const record = this.record(id)
    if (!this.deps.office) throw new Error('当前环境没有可用的 LibreOffice 引擎，无法重算公式')
    if (!record.sheets.length) throw new Error('工作簿没有工作表')
    const recalculated = await this.deps.office.recalculateXlsx(buildXlsx(record.sheets, record.definedNames))
    const parsed = readXlsx(recalculated)
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      const ids = project.sheets.map(sheet => sheet.id)
      project.sheets = parsed.sheets.map((sheet, index) => ({ ...sheet, id: ids[index] ?? sheet.id }))
      if (!project.sheets.some(sheet => sheet.id === project.activeSheet)) project.activeSheet = project.sheets[0]?.id ?? ''
      return this.finishEdit(project)
    })
  }

  /**
   * 自然语言 → 操作清单 → 校验 → 落到单元格模型。
   * dryRun 时返回变更摘要但不写入项目、不递增 revision、不记撤销。
   * @param id 项目 id。
   * @param input 指令、可选目标表与区域、dryRun 与中止信号。
   * @returns 应用后的工作簿、操作清单与变更摘要。
   */
  async applyInstruction(id: number, input: ExcelApplyInput): Promise<ExcelApplyResult> {
    const record = this.record(id)
    if (input.baseRevision !== undefined && input.baseRevision !== null && input.baseRevision !== '') {
      const expectedRevision = Math.floor(Number(input.baseRevision))
      if (!Number.isFinite(expectedRevision) || expectedRevision !== record.revision) {
        throw new Error(`工作簿已更新（当前修订 ${record.revision}），请刷新后重试`)
      }
    }
    const instruction = typeof input.instruction === 'string' ? input.instruction.trim().slice(0, MAX_INSTRUCTION_CHARS) : ''
    if (!instruction) throw new Error('请先输入要做的表格操作')
    const sheet = typeof input.sheet === 'string' && input.sheet.trim() ? this.sheetRef(record, input.sheet).name : undefined
    const range = typeof input.range === 'string' && input.range.trim() ? input.range.trim().toUpperCase() : undefined
    if (range) parseRange(range)
    const prompt = buildInstructionPrompt(record, range ? `${instruction}（只在区域 ${range} 内操作）` : instruction, sheet)
    const reply = await this.deps.llm.complete({ system: prompt.system, user: prompt.user, maxTokens: 4000, signal: input.signal })
    const operations = parseExcelOperations(parseJsonReply(reply))
    const applied = applyExcelOperations(record.sheets, operations)
    const summary = summarize(applied.changes)
    if (input.dryRun === true) {
      return { workbook: publicView(record), operations, summary, changed: applied.changes.length, changes: applied.changes, dryRun: true }
    }
    const workbook = await this.db.mutate((db) => {
      const project = findRecord(db, id)
      pushHistory(project, 'AI 指令', instruction)
      project.sheets = applied.sheets
      project.future = []
      return this.finishEdit(project)
    })
    return { workbook, operations, summary, changed: applied.changes.length, changes: applied.changes, dryRun: false }
  }

  /**
   * 解释公式 / 反推公式：只读，不改工作簿。
   *
   * 选中的单元格有公式时解释它；只有值（或一个区域）时，用表头与相邻数据样本反推能算出该结果的公式。
   * @param id 工作簿 id。
   * @param input 工作表、单元格或区域。
   * @returns 模型给出的中文说明。
   */
  async explainCell(id: number, input: { sheet?: unknown; cell?: unknown; range?: unknown }): Promise<{ explanation: string }> {
    const record = this.record(id)
    const sheet = typeof input.sheet === 'string' && input.sheet.trim() ? this.sheetRef(record, input.sheet) : record.sheets[0]
    if (!sheet) throw new Error('工作簿没有工作表')
    const range = typeof input.range === 'string' && input.range.trim() ? input.range.trim().toUpperCase() : ''
    const cell = typeof input.cell === 'string' ? input.cell.trim().toUpperCase() : ''
    if (!range && !cell) throw new Error('请先选中要解释的单元格或区域')
    const target = range || cell
    const rowsText = sheet.rows.slice(0, 30).map((row, rowIndex) =>
      row.map((item, columnIndex) => (item.value !== null || item.formula)
        ? `${columnName(columnIndex + 1)}${rowIndex + 1}=${item.formula ? '=' + item.formula : JSON.stringify(item.value)}`
        : '').filter(Boolean).join('  '),
    ).filter(Boolean).join('\n')
    const selected = range ? `区域 ${target}` : (() => {
      const parsed = parseA1(cell)
      const item = parsed ? sheet.rows[parsed.row - 1]?.[parsed.column - 1] : undefined
      return `单元格 ${target}：${item ? (item.formula ? '公式 =' + item.formula + '，当前值 ' + JSON.stringify(item.value) : '值 ' + JSON.stringify(item.value)) : '（空）'}`
    })()
    const reply = await this.deps.llm.complete({
      system: [
        '你是表格公式助手。用简洁中文说明所选内容的含义；如果它是公式，逐段解释；如果只有值，根据表头与数据样本反推最可能的公式。',
        '不要修改任何单元格，只输出 JSON：{"explanation":"..."}。',
      ].join('\n'),
      user: [
        `工作表「${sheet.name}」的数据样本（A1 记法=内容）：`,
        rowsText || '（空表）',
        `选中：${selected}`,
      ].join('\n'),
      maxTokens: 1200,
    })
    const parsed = parseJsonReply(reply)
    const row = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
    const explanation = typeof row.explanation === 'string' ? row.explanation.trim() : ''
    if (!explanation) throw new Error('模型没有给出解释，请重试')
    return { explanation }
  }

  /**
   * AI 修订历史：最近可撤销的 AI 修改（最新在前），供面板展示并逐条回退。
   * @param id 工作簿 id。
   */
  revisions(id: number): ExcelRevision[] {
    return excelRevisions(this.record(id))
  }

  /**
   * 撤销上一步编辑。
   * @returns 工作簿与剩余可撤销 / 可重做步数。
   */
  undo(id: number): Promise<ExcelHistoryResult> {
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      const snapshot = project.history.pop()
      if (!snapshot) throw new Error('没有可撤销的操作')
      project.future.push({ sheets: project.sheets, activeSheet: project.activeSheet, label: snapshot.label })
      project.sheets = snapshot.sheets
      project.activeSheet = snapshot.activeSheet
      project.revision += 1
      project.updatedAt = new Date().toISOString()
      return { workbook: publicView(project), undoable: project.history.length, redoable: project.future.length }
    })
  }

  /**
   * 只撤销最近一步 AI 修改：撤销栈顶不是 AI 修改时拒绝，避免产物历史「回退」误撤手动编辑。
   * @returns 工作簿与剩余可撤销 / 可重做步数。
   */
  async undoAi(id: number): Promise<ExcelHistoryResult> {
    const top = this.record(id).history[this.record(id).history.length - 1]
    if (!top) throw new Error('没有可回退的 AI 修改历史')
    if (!top.instruction) throw new Error('最近一步不是 AI 修改，无法按 AI 历史回退')
    return this.undo(id)
  }

  /**
   * 重做最近一次撤销。
   * @returns 工作簿与剩余可撤销 / 可重做步数。
   */
  redo(id: number): Promise<ExcelHistoryResult> {
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      const snapshot = project.future.pop()
      if (!snapshot) throw new Error('没有可重做的操作')
      project.history.push({ sheets: project.sheets, activeSheet: project.activeSheet, label: snapshot.label })
      project.sheets = snapshot.sheets
      project.activeSheet = snapshot.activeSheet
      project.revision += 1
      project.updatedAt = new Date().toISOString()
      return { workbook: publicView(project), undoable: project.history.length, redoable: project.future.length }
    })
  }

  /** 库内记录：带撤销栈，只在本类内部流转。 */
  private record(id: number): ExcelRecord {
    return findRecord(this.db.get(), id)
  }

  /** 工作表引用：名称优先，其次 id；省略时取活动表。 */
  private sheetRef(record: ExcelRecord, sheet: unknown): ExcelSheet {
    const key = typeof sheet === 'string' && sheet.trim() ? sheet.trim() : ''
    if (!key) {
      const active = record.sheets.find(item => item.id === record.activeSheet) ?? record.sheets[0]
      if (!active) throw new Error('工作簿没有工作表')
      return active
    }
    return findSheet(record.sheets, key)
  }

  private rowOperation(id: number, op: 'insertRow' | 'deleteRow', input: { sheet?: unknown; at?: unknown; count?: unknown }, label: string): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const at = requireRowIndex(input.at)
    const count = positiveCount(input.count, 1, MAX_ROWS)
    return this.commit(id, [{ op, sheet: sheet.name, at, count }], label)
  }

  private columnOperation(id: number, op: 'insertColumn' | 'deleteColumn', input: { sheet?: unknown; at?: unknown; count?: unknown }, label: string): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const sheet = this.sheetRef(record, input.sheet)
    const at = requireColumnLetter(input.at)
    const count = positiveCount(input.count, 1, MAX_COLUMNS)
    return this.commit(id, [{ op, sheet: sheet.name, at, count }], label)
  }

  /** 校验并应用操作清单，成功后记一步撤销。 */
  private commit(id: number, operations: ExcelOperation[], label: string): Promise<ExcelWorkbook> {
    const record = this.record(id)
    const applied = applyExcelOperations(record.sheets, operations)
    return this.db.mutate((db) => {
      const project = findRecord(db, id)
      pushHistory(project, label)
      project.sheets = applied.sheets
      project.future = []
      return this.finishEdit(project)
    })
  }

  /** 递增 revision、刷新时间并返回对外视图。 */
  private finishEdit(project: ExcelRecord): ExcelWorkbook {
    project.revision += 1
    project.updatedAt = new Date().toISOString()
    return publicView(project)
  }
}

/** 记一步撤销快照（有界）。 */
function pushHistory(project: ExcelRecord, label: string, instruction?: string): void {
  project.history.push({
    sheets: structuredClone(project.sheets), activeSheet: project.activeSheet, label,
    ...(instruction ? { instruction } : {}), at: new Date().toISOString(),
  })
  if (project.history.length > MAX_HISTORY) project.history.shift()
}

/** AI 修订历史的一项：AI 修改（标签、指令与时间）及是否可直接回退。 */
export interface ExcelRevision {
  label: string
  instruction: string
  at: string
  /** 仅在撤销栈顶是 AI 修改时为 true（与 undoAi 的判断一致）。 */
  canRevert: boolean
}

/** AI 修订历史（最新在前）：撤销栈顶的 AI 修改可直接回退，其余仅作记录展示。 */
export function excelRevisions(project: ExcelRecord): ExcelRevision[] {
  const top = project.history[project.history.length - 1]
  return project.history
    .filter(entry => Boolean(entry.instruction))
    .map(entry => ({
      label: entry.label, instruction: entry.instruction ?? '', at: entry.at ?? '', canRevert: entry === top,
    }))
    .reverse()
}

/** 对外视图：去掉撤销 / 重做栈，并深拷贝工作表，调用方拿到的是独立数据。 */
function publicView(record: ExcelRecord): ExcelWorkbook {
  return {
    id: record.id,
    title: record.title,
    sheets: structuredClone(record.sheets),
    activeSheet: record.activeSheet,
    ...(record.definedNames ? { definedNames: { ...record.definedNames } } : {}),
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function findRecord(db: ExcelDb, id: number): ExcelRecord {
  const found = db.projects.find(item => item.id === id)
  if (!found) throw new Error(`Excel 项目 #${id} 不存在`)
  return found
}




