/**
 * AI Excel 工作簿服务：导入 .xlsx 成项目、自然语言转单元格操作、导出 xlsx / CSV。
 * 项目记录存 <pluginRoot>/excel-projects.json，字节只落盘一次（导入即快照），
 * AI 只输出操作清单，由本服务校验后落到单元格模型上。
 */
import { join } from 'node:path'
import type { LlmRunner } from '../llm.ts'
import { parseJsonReply } from '../llm.ts'
import { pluginRoot } from '../settings.ts'
import { JsonDatabase } from '../shared/json-database.ts'
import type {
  CellChange,
  CellPrimitive,
  CellRange,
  CellValue,
  ExcelOperation,
  ExcelProject,
  ExcelSheet,
} from './excel-types.ts'
import { buildXlsx, columnIndex, columnName, formatA1, parseA1, readXlsx } from './xlsx-codec.ts'
import type { OfficeDocumentAdapter } from './office-adapter.ts'

interface ExcelDb {
  version: 1
  nextId: number
  projects: ExcelProject[]
}

const MAX_PROJECTS = 200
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
  '- {"op":"insertColumn","sheet":"表名","at":"C","count":1}（在 C 列前插入）',
  '- {"op":"renameSheet","sheet":"旧名","name":"新名"}',
  '- {"op":"addSheet","name":"新表名"}',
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
  return { version: 1, nextId: 1, projects: [] }
}

function normalizeDb(raw: unknown): ExcelDb {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const projects = Array.isArray(input.projects)
    ? input.projects.map(normalizeProject).filter((item): item is ExcelProject => Boolean(item))
    : []
  const nextId = Math.max(Number(input.nextId) || 1, projects.reduce((max, item) => Math.max(max, item.id), 0) + 1)
  return { version: 1, nextId, projects }
}

function emptyCell(): CellValue {
  return { value: null }
}

function isSheetNameValid(name: string): boolean {
  return name.length > 0 && name.length <= MAX_SHEET_NAME_CHARS && !/[[\]:*?/\\]/.test(name) && !name.startsWith("'") && !name.endsWith("'")
}

function normalizeCellValue(raw: unknown): CellPrimitive {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new Error('单元格数值必须是有限数字')
    return raw
  }
  if (typeof raw === 'string') return raw.slice(0, 32_000)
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

function normalizeOperation(raw: unknown): ExcelOperation {
  if (!raw || typeof raw !== 'object') throw new Error('操作必须是对象')
  const row = raw as Record<string, unknown>
  const op = typeof row.op === 'string' ? row.op.trim() : ''
  switch (op) {
    case 'setCell': {
      const sheet = requireText(row, 'sheet')
      const cell = requireCellRef(row, 'cell')
      const value = normalizeCellValue(row.value)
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
        : { op: 'fillRange', sheet, range, value: normalizeCellValue(row.value) }
    }
    case 'insertRow': {
      const rawAt = row.at
      const at = typeof rawAt === 'number' ? Math.floor(rawAt) : Math.floor(Number(requireText(row, 'at')))
      if (!Number.isInteger(at) || at < 1 || at > MAX_ROWS) throw new Error('at 必须是 1 到行数上限之间的整数')
      return { op: 'insertRow', sheet: requireText(row, 'sheet'), at, count: positiveCount(row.count, 1, MAX_ROWS) }
    }
    case 'insertColumn': {
      const raw = row.at
      const letters = typeof raw === 'number' ? columnName(raw) : requireText(row, 'at').toUpperCase()
      const column = columnIndex(letters)
      if (!column || column > MAX_COLUMNS) throw new Error(`at 不是有效的列（${String(raw)}）`)
      return { op: 'insertColumn', sheet: requireText(row, 'sheet'), at: letters, count: positiveCount(row.count, 1, MAX_COLUMNS) }
    }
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
    default:
      throw new Error(`不支持的操作类型「${op || '空'}」（可用 setCell/setFormula/fillRange/insertRow/insertColumn/renameSheet/addSheet）`)
  }
}

function findSheet(sheets: ExcelSheet[], name: string): ExcelSheet {
  const found = sheets.find(sheet => sheet.name === name)
  if (!found) throw new Error(`工作表「${name}」不存在`)
  return found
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
    if (operation.name === operation.sheet) throw new Error('新表名与原表名相同')
    if (sheets.some(item => item.name === operation.name)) throw new Error(`工作表「${operation.name}」已存在`)
    return
  }
  if (operation.op === 'insertRow') {
    if (sheet.rows.length + (operation.count ?? 1) > MAX_ROWS) throw new Error(`插行后超过 ${MAX_ROWS} 行上限`)
    return
  }
  if (operation.op === 'insertColumn') {
    const columns = sheet.rows.reduce((max, row) => Math.max(max, row.length), 0)
    if (columns + (operation.count ?? 1) > MAX_COLUMNS) throw new Error(`插列后超过 ${MAX_COLUMNS} 列上限`)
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
}

/** 取（必要时创建）某行的单元格数组。 */
function padRow(sheet: ExcelSheet, row: number): CellValue[] {
  while (sheet.rows.length < row) sheet.rows.push([])
  const index = row - 1
  const existing = sheet.rows[index]
  if (existing) return existing
  const created: CellValue[] = []
  sheet.rows[index] = created
  return created
}

function writeCell(sheet: ExcelSheet, row: number, column: number, cell: CellValue): void {
  const target = padRow(sheet, row)
  while (target.length < column) target.push(emptyCell())
  target[column - 1] = cell
}

/** 把合并区域按行列插入点平移；跨越插入点的区域扩张。 */
function shiftMerges(merges: string[], axis: 'row' | 'column', at: number, count: number): string[] {
  const out: string[] = []
  for (const merge of merges) {
    const [startText, endText] = merge.split(':')
    const start = startText ? parseA1(startText) : null
    const end = endText ? parseA1(endText) : start
    if (!start || !end) continue
    const range: CellRange = {
      startRow: Math.min(start.row, end.row),
      startColumn: Math.min(start.column, end.column),
      endRow: Math.max(start.row, end.row),
      endColumn: Math.max(start.column, end.column),
    }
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
 * 把操作清单落到工作表的副本上。
 * @param sheets 当前工作表模型（不会被修改）。
 * @param operations 已通过结构校验的操作。
 * @returns 新的工作表模型与变更列表。
 */
export function applyExcelOperations(sheets: ExcelSheet[], operations: ExcelOperation[]): { sheets: ExcelSheet[]; changes: CellChange[] } {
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
        const blank = Array.from({ length: count }, () => [] as CellValue[])
        sheet.rows.splice(operation.at - 1, 0, ...blank)
        sheet.merges = shiftMerges(sheet.merges, 'row', operation.at, count)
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
      case 'renameSheet': {
        const sheet = findSheet(draft, operation.sheet)
        sheet.name = operation.name
        break
      }
      case 'addSheet':
        draft.push({ name: operation.name, rows: [], merges: [] })
        break
    }
  }
  return { sheets: draft, changes: diffSheets(sheets, draft) }
}

function cellKey(cell: CellValue | undefined): string {
  return cell ? JSON.stringify(cell) : 'null'
}

function diffSheets(before: ExcelSheet[], after: ExcelSheet[]): CellChange[] {
  const changes: CellChange[] = []
  for (const [sheetIndex, sheet] of after.entries()) {
    const previous = before[sheetIndex]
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
          before: prev ?? null,
          after: next ?? null,
        })
        if (changes.length >= 5000) return changes
      }
    }
  }
  return changes
}

function describeCell(cell: CellValue | null): string {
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

function previewCell(cell: CellValue | undefined): string {
  if (!cell) return ''
  if (cell.formula) return `=${cell.formula}`.slice(0, 60)
  if (cell.value === null) return ''
  return String(cell.value).slice(0, 60)
}

function sheetOutline(sheet: ExcelSheet): string {
  const columns = sheet.rows.reduce((max, row) => Math.max(max, row.length), 0)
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
 * @param project 当前项目。
 * @param instruction 用户自然语言指令。
 * @param sheet 可选的目标工作表；给定时提示模型优先只改这张表。
 * @returns 可直接交给 LlmRunner.complete 的 system 与 user。
 */
export function buildInstructionPrompt(project: ExcelProject, instruction: string, sheet?: string): { system: string; user: string } {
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

function normalizeSheetModel(raw: unknown): ExcelSheet | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim().slice(0, MAX_SHEET_NAME_CHARS) : ''
  if (!name) return null
  const rows: CellValue[][] = Array.isArray(row.rows)
    ? row.rows.slice(0, MAX_ROWS).map((line) => {
      if (!Array.isArray(line)) return []
      return line.slice(0, MAX_COLUMNS).map((cell) => {
        if (!cell || typeof cell !== 'object') return emptyCell()
        const value = cell as Record<string, unknown>
        const formula = typeof value.formula === 'string' && value.formula ? value.formula.slice(0, MAX_FORMULA_CHARS) : ''
        let raw: CellPrimitive = null
        const candidate = value.value
        if ((typeof candidate === 'number' && Number.isFinite(candidate)) || typeof candidate === 'string' || typeof candidate === 'boolean') {
          raw = candidate
        }
        return formula ? { value: raw, formula } : { value: raw }
      })
    })
    : []
  const merges = Array.isArray(row.merges) ? row.merges.filter((item): item is string => typeof item === 'string').slice(0, 500) : []
  return { name, rows, merges }
}

function normalizeProject(raw: unknown): ExcelProject | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const id = Math.floor(Number(row.id) || 0)
  if (id <= 0) return null
  return {
    id,
    title: typeof row.title === 'string' && row.title.trim() ? row.title.trim().slice(0, 200) : `工作簿 ${id}`,
    sourceName: typeof row.sourceName === 'string' ? row.sourceName.slice(0, 200) : '',
    sheets: Array.isArray(row.sheets) ? row.sheets.map(normalizeSheetModel).filter((item): item is ExcelSheet => Boolean(item)) : [],
    revision: Math.max(0, Math.floor(Number(row.revision) || 0)),
    model: typeof row.model === 'string' ? row.model.slice(0, 200) : '',
    createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : '',
  }
}

function safeFilename(title: string): string {
  return title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'workbook'
}

function csvCell(cell: CellValue | undefined): string {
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

export interface ExcelImportInput {
  bytes: Uint8Array
  title?: unknown
  filename?: unknown
}

export interface ExcelApplyInput {
  instruction: unknown
  sheet?: unknown
  dryRun?: unknown
  signal?: AbortSignal | undefined
}

export interface ExcelApplyResult {
  project: ExcelProject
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
 * 工作簿项目服务：一处管理导入的项目与 AI 操作，落盘为单个 JSON。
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
      },
    })
  }

  /** 读取项目库；缺失或损坏时重建空库。 */
  init(): Promise<void> {
    return this.db.init()
  }

  /** 项目列表（不含单元格数据）。 */
  list(): Array<Omit<ExcelProject, 'sheets'> & { sheetCount: number; rowCount: number; cellCount: number }> {
    return this.db.get().projects
      .map(({ sheets, ...rest }) => ({
        ...rest,
        sheetCount: sheets.length,
        rowCount: sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0),
        cellCount: sheets.reduce((sum, sheet) => sum + sheet.rows.reduce((rowSum, row) => rowSum + row.length, 0), 0),
      }))
      .sort((a, b) => b.id - a.id)
  }

  /** 取单个项目的完整模型。 */
  get(id: number): ExcelProject {
    const found = this.db.get().projects.find(project => project.id === id)
    if (!found) throw new Error(`Excel 项目 #${id} 不存在`)
    return structuredClone(found)
  }

  /**
   * 导入 .xlsx 字节创建项目：拒绝宏、旧版 .xls 与超限文件。
   * @param input 文件字节、可选标题与来源文件名。
   * @returns 新建项目的完整模型。
   */
  async importXlsx(input: ExcelImportInput): Promise<ExcelProject> {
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
      const columns = sheet.rows.reduce((max, row) => Math.max(max, row.length), 0)
      if (columns > MAX_COLUMNS) throw new Error(`工作表「${sheet.name}」有 ${columns} 列，超过 ${MAX_COLUMNS} 列上限`)
      const cells = sheet.rows.reduce((sum, row) => sum + row.length, 0)
      if (cells > MAX_CELLS) throw new Error(`工作表「${sheet.name}」有 ${cells} 个单元格，超过 ${MAX_CELLS} 上限`)
    }
    const fallbackTitle = filename.replace(/\.[^.]+$/, '').slice(0, 200)
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : fallbackTitle || '未命名工作簿'
    return this.db.mutate((db) => {
      const now = new Date().toISOString()
      const project: ExcelProject = {
        id: db.nextId++,
        title,
        sourceName: filename,
        sheets: parsed.sheets,
        revision: 0,
        model: '',
        createdAt: now,
        updatedAt: now,
      }
      db.projects.push(project)
      return structuredClone(project)
    })
  }

  /** 重命名项目标题。 */
  rename(id: number, title: unknown): Promise<ExcelProject> {
    return this.db.mutate((db) => {
      const project = db.projects.find(item => item.id === id)
      if (!project) throw new Error(`Excel 项目 #${id} 不存在`)
      if (typeof title !== 'string' || !title.trim()) throw new Error('标题不能为空')
      project.title = title.trim().slice(0, 200)
      project.updatedAt = new Date().toISOString()
      return structuredClone(project)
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
   * @param input 工作表名、A1 地址与用户输入。
   * @returns 更新后的项目。
   */
  setCell(id: number, input: { sheet?: unknown; cell?: unknown; value?: unknown }): Promise<ExcelProject> {
    const project = this.get(id)
    const sheetName = typeof input.sheet === 'string' && input.sheet ? input.sheet : project.sheets[0]?.name
    if (!sheetName) throw new Error('工作簿没有工作表')
    if (!project.sheets.some(item => item.name === sheetName)) throw new Error(`工作表「${sheetName}」不存在`)
    const cell = typeof input.cell === 'string' ? input.cell.trim().toUpperCase() : ''
    if (!parseA1(cell)) throw new Error('单元格地址无效')
    const raw = typeof input.value === 'string'
      ? input.value
      : typeof input.value === 'number' || typeof input.value === 'boolean' ? String(input.value) : ''
    const operation: ExcelOperation = raw.trim().startsWith('=')
      ? { op: 'setFormula', sheet: sheetName, cell, formula: raw.trim().slice(1) }
      : { op: 'setCell', sheet: sheetName, cell, value: manualCellValue(raw) }
    const applied = applyExcelOperations(project.sheets, [operation])
    return this.db.mutate((db) => {
      const target = db.projects.find(item => item.id === id)
      if (!target) throw new Error(`Excel 项目 #${id} 不存在`)
      target.sheets = applied.sheets
      target.revision += 1
      target.updatedAt = new Date().toISOString()
      return structuredClone(target)
    })
  }

  /**
   * 用 LibreOffice 重算全部公式，把缓存值写回模型；没有桌面端 Office 引擎时给出可行动错误。
   * @param id 项目 id。
   * @returns 更新后的项目。
   */
  async recalculate(id: number): Promise<ExcelProject> {
    const project = this.get(id)
    if (!this.deps.office) throw new Error('当前环境没有可用的 LibreOffice 引擎，无法重算公式')
    if (!project.sheets.length) throw new Error('工作簿没有工作表')
    const recalculated = await this.deps.office.recalculateXlsx(buildXlsx(project.sheets))
    const parsed = readXlsx(recalculated)
    return this.db.mutate((db) => {
      const target = db.projects.find(item => item.id === id)
      if (!target) throw new Error(`Excel 项目 #${id} 不存在`)
      target.sheets = parsed.sheets
      target.revision += 1
      target.updatedAt = new Date().toISOString()
      return structuredClone(target)
    })
  }

  /** 导出 .xlsx：公式带 <f>，原有缓存值随模型一起写出。 */
  exportXlsx(id: number): ExcelExport {    const project = this.get(id)
    return {
      filename: `${safeFilename(project.title)}.xlsx`,
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: buildXlsx(project.sheets),
    }
  }

  /**
   * 导出单个工作表为 CSV（UTF-8 带 BOM，Excel 直接打开中文不乱码）。
   * @param id 项目 id。
   * @param sheet 工作表名；省略时取第一张。
   * @returns 文件名、MIME 与 CSV 文本。
   */
  exportCsv(id: number, sheet?: string): ExcelExport {
    const project = this.get(id)
    const target = sheet ? project.sheets.find(item => item.name === sheet) : project.sheets[0]
    if (!target) throw new Error(sheet ? `工作表「${sheet}」不存在` : '项目里没有工作表')
    const columns = target.rows.reduce((max, row) => Math.max(max, row.length), 0)
    const lines = target.rows.map((row) => {
      const cells = Array.from({ length: columns }, (_, index) => csvCell(row[index]))
      while (cells.length && cells[cells.length - 1] === '') cells.pop()
      return cells.join(',')
    })
    return {
      filename: `${safeFilename(project.title)}-${safeFilename(target.name)}.csv`,
      type: 'text/csv; charset=utf-8',
      body: `\uFEFF${lines.join('\r\n')}\r\n`,
    }
  }

  /**
   * 自然语言 → 操作清单 → 校验 → 落到单元格模型。
   * dryRun 时返回变更摘要但不写入项目、不递增 revision。
   * @param id 项目 id。
   * @param input 指令、可选目标表、dryRun 与中止信号。
   * @returns 应用后的项目、操作清单与变更摘要。
   */
  async applyInstruction(id: number, input: ExcelApplyInput): Promise<ExcelApplyResult> {
    const project = this.get(id)
    const instruction = typeof input.instruction === 'string' ? input.instruction.trim().slice(0, MAX_INSTRUCTION_CHARS) : ''
    if (!instruction) throw new Error('请先输入要做的表格操作')
    const sheet = typeof input.sheet === 'string' && input.sheet.trim() ? input.sheet.trim() : undefined
    if (sheet && !project.sheets.some(item => item.name === sheet)) throw new Error(`工作表「${sheet}」不存在`)
    const prompt = buildInstructionPrompt(project, instruction, sheet)
    const reply = await this.deps.llm.complete({ system: prompt.system, user: prompt.user, maxTokens: 4000, signal: input.signal })
    const operations = parseExcelOperations(parseJsonReply(reply))
    const applied = applyExcelOperations(project.sheets, operations)
    const summary = summarize(applied.changes)
    if (input.dryRun === true) {
      return { project, operations, summary, changed: applied.changes.length, dryRun: true }
    }
    const model = (() => {
      try {
        const picked = this.deps.llm.selection()
        return `${picked.provider}/${picked.model}`.slice(0, 200)
      } catch {
        return ''
      }
    })()
    const updated = await this.db.mutate((db) => {
      const target = db.projects.find(item => item.id === id)
      if (!target) throw new Error(`Excel 项目 #${id} 不存在`)
      target.sheets = applied.sheets
      target.revision += 1
      target.model = model
      target.updatedAt = new Date().toISOString()
      return structuredClone(target)
    })
    return { project: updated, operations, summary, changed: applied.changes.length, dryRun: false }
  }
}
