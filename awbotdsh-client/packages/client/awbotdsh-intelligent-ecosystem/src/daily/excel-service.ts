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
  ExcelCell,
  ExcelOperation,
  ExcelSheet,
  ExcelWorkbook,
} from './excel-types.ts'
import { buildXlsx, columnIndex, columnName, formatA1, parseA1, readXlsx } from './xlsx-codec.ts'
import type { OfficeDocumentAdapter } from './office-adapter.ts'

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
  '- {"op":"setCell","sheet":"表名","cell":"B2","value":"文本或数字或布尔或 null"}',
  '- {"op":"setFormula","sheet":"表名","cell":"D2","formula":"=C2*B2"}',
  '- {"op":"fillRange","sheet":"表名","range":"D2:D10","formula":"=C2*B2"} 或 {"op":"fillRange","range":"A1:A3","value":"待定"}',
  '- {"op":"insertRow","sheet":"表名","at":3,"count":1}（在第 3 行前插入，1-based）',
  '- {"op":"deleteRow","sheet":"表名","at":3,"count":1}（删除第 3 行起，1-based）',
  '- {"op":"insertColumn","sheet":"表名","at":"C","count":1}（在 C 列前插入）',
  '- {"op":"deleteColumn","sheet":"表名","at":"C","count":1}（删除 C 列起）',
  '- {"op":"renameSheet","sheet":"旧名","name":"新名"}',
  '- {"op":"addSheet","name":"新表名"}',
  '- {"op":"mergeRange","sheet":"表名","range":"A1:D1"}',
  '- {"op":"setStyle","sheet":"表名","range":"A1:D1","style":{"bold":true,"fill":"#FFF2CC","align":"center"}}',
  '',
  '规则：',
  '1. sheet 必须是工作簿清单里已有的表名（addSheet 除外，且新表名不能重复）；',
  '2. cell / range 用 A1 记法，列不超过 128 列、行不超过 5000 行；',
  '3. 公式以 = 开头，引用同一工作簿其它表写 Sheet1!A1；',
  '4. 禁止外部工作簿引用（方括号）、宏、WEBSERVICE 等外部取数函数；',
  '5. fillRange 的公式模板按相对引用逐格平移（$ 锁定不位移），写 D2:D10 时模板用首行 D2 的写法；',
  '6. 用户只给了目标而没给数据时，用 setCell 写入「待补充」等占位文本，不要编造具体数字；',
  '7. 一次最多 200 条操作，按执行顺序排列。',
  '',
  '公式示例（按场景选用）：',
  '- 精确查找：=VLOOKUP(A2,价格表!$A$2:$B$100,2,FALSE)',
  '- 容错查找：=XLOOKUP(A2,价格表!$A:$A,价格表!$B:$B,"未找到")',
  '- 条件求和：=SUMIF(明细!$B$2:$B$999,A2,明细!$C$2:$C$999)',
  '- 条件判断：=IF(C2>=1000,"达标","未达标")',
  '- 多条件求和：=SUMIFS(明细!$D$2:$D$999,明细!$B$2:$B$999,A2,明细!$C$2:$C$999,"已付")',
].join('\n')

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
  return { value, ...(formula ? { formula } : {}), ...(style ? { style } : {}) }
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
  return {
    id,
    name,
    rows,
    merges,
    ...(columnWidths.some(Boolean) ? { columnWidths: Array.from(columnWidths, value => value ?? 8.43) } : {}),
    ...(rowHeights.some(Boolean) ? { rowHeights: Array.from(rowHeights, value => value ?? 15) } : {}),
    ...(frozenRows || frozenColumns ? { frozen: { rows: frozenRows, columns: frozenColumns } } : {}),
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
  return {
    id,
    title: typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : `工作簿 ${id}`,
    sheets,
    activeSheet,
    revision: Math.max(0, Math.floor(Number(input.revision) || 0)),
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : '',
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : '',
    history,
    future,
  }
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

const OPERATION_NAMES = 'setCell/setFormula/fillRange/insertRow/deleteRow/insertColumn/deleteColumn/renameSheet/addSheet/mergeRange/setStyle'

function normalizeOperation(raw: unknown): ExcelOperation {
  if (!raw || typeof raw !== 'object') throw new Error('操作必须是对象')
  const row = raw as Record<string, unknown>
  const op = typeof row.op === 'string' ? row.op.trim() : ''
  switch (op) {
    case 'setCell': {
      const sheet = requireText(row, 'sheet')
      const cell = requireCellRef(row, 'cell')
      const value = cellValueOf(row.value)
      if (typeof value === 'string' && value.trim().startsWith('=')) {
        return { op: 'setFormula', sheet, cell, formula: normalizeFormula(value) }
      }
      return { op: 'setCell', sheet, cell, value }
    }
    case 'setFormula':
      return { op: 'setFormula', sheet: requireText(row, 'sheet'), cell: requireCellRef(row, 'cell'), formula: normalizeFormula(row.formula) }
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
  if (operation.op === 'setCell' || operation.op === 'setFormula') {
    const ref = parseA1(operation.cell)
    if (!ref) throw new Error(`单元格引用无效：${operation.cell}`)
    if (ref.row > MAX_ROWS || ref.column > MAX_COLUMNS) throw new Error(`单元格超出 ${MAX_ROWS} 行 × ${MAX_COLUMNS} 列上限`)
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
        writeCell(sheet, ref.row, ref.column, { value: operation.value })
        break
      }
      case 'setFormula': {
        const sheet = findSheet(draft, operation.sheet)
        const ref = parseA1(operation.cell)
        if (!ref) throw new Error(`单元格引用无效：${operation.cell}`)
        writeCell(sheet, ref.row, ref.column, { value: null, formula: operation.formula })
        break
      }
      case 'fillRange': {
        const sheet = findSheet(draft, operation.sheet)
        const range = parseRange(operation.range)
        for (let row = range.startRow; row <= range.endRow; row += 1) {
          for (let column = range.startColumn; column <= range.endColumn; column += 1) {
            if (operation.formula !== undefined) {
              const formula = translateFormula(operation.formula, row - range.startRow, column - range.startColumn)
              writeCell(sheet, row, column, { value: null, formula })
            } else {
              writeCell(sheet, row, column, { value: operation.value ?? null })
            }
          }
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
  if (cell.value === null && !cell.formula && !cell.style) return null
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
  signal?: AbortSignal | undefined
}

export interface ExcelApplyResult {
  workbook: ExcelWorkbook
  operations: ExcelOperation[]
  summary: string[]
  changed: number
  dryRun: boolean
}

/** 对外返回的文件载荷：xlsx 是字节，CSV 是文本。 */
export interface ExcelExport {
  filename: string
  type: string
  body: Uint8Array | string
}
/**
 * 工作簿项目服务：一处管理导入的项目、AI 操作、行列 / 工作表 / 合并编辑与撤销重做，落盘为单个 JSON。
 */
export class ExcelService {
  private readonly db: JsonDatabase<ExcelDb>

  constructor(private readonly deps: { llm: LlmRunner; office?: OfficeDocumentAdapter }, file: string = excelFile()) {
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

  /**
   * 导入 .xlsx 字节创建项目：拒绝宏、旧版 .xls 与超限文件。
   * @param input 文件字节、可选标题与来源文件名。
   * @returns 新建工作簿的完整模型。
   */
  async importXlsx(input: ExcelImportInput): Promise<ExcelWorkbook> {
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
    return this.db.mutate((db) => {
      const now = new Date().toISOString()
      const record: ExcelRecord = {
        id: db.nextId++,
        title,
        sheets: parsed.sheets,
        activeSheet: parsed.sheets[0]?.id ?? '',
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
      body: buildXlsx(record.sheets),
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
    const recalculated = await this.deps.office.recalculateXlsx(buildXlsx(record.sheets))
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
      return { workbook: publicView(record), operations, summary, changed: applied.changes.length, dryRun: true }
    }
    const workbook = await this.db.mutate((db) => {
      const project = findRecord(db, id)
      pushHistory(project, 'AI 指令', instruction)
      project.sheets = applied.sheets
      project.future = []
      return this.finishEdit(project)
    })
    return { workbook, operations, summary, changed: applied.changes.length, dryRun: false }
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

/** AI 修订历史的一项：可撤销的 AI 修改（标签、指令与时间）。 */
export interface ExcelRevision {
  label: string
  instruction: string
  at: string
}

/** AI 修订历史：最近的可撤销 AI 修改，最新在前。 */
export function excelRevisions(project: ExcelRecord): ExcelRevision[] {
  return project.history
    .filter(entry => Boolean(entry.instruction))
    .map(entry => ({ label: entry.label, instruction: entry.instruction ?? '', at: entry.at ?? '' }))
    .reverse()
}

/** 对外视图：去掉撤销 / 重做栈，并深拷贝工作表，调用方拿到的是独立数据。 */
function publicView(record: ExcelRecord): ExcelWorkbook {
  return {
    id: record.id,
    title: record.title,
    sheets: structuredClone(record.sheets),
    activeSheet: record.activeSheet,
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




