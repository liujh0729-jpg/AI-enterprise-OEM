/**
 * Excel 工作簿审计：错误值、自引用、循环引用、外部引用、缺失工作表、表头与合并区域问题。
 * 纯函数实现，只读 ExcelWorkbook；不修改工作簿。
 */
import type { ExcelCell, ExcelWorkbook } from '../excel-types.ts'
import { formatA1, parseA1 } from '../xlsx-codec.ts'

export interface ExcelAuditIssue {
  severity: 'error' | 'warning' | 'info'
  kind: string
  sheet: string
  cell: string
  message: string
}

export interface ExcelAuditReport {
  issues: ExcelAuditIssue[]
  counts: { error: number; warning: number; info: number }
  sheets: number
  formulas: number
}

/** 单次审计返回的问题上限。 */
const MAX_ISSUES = 500
/** 错误值闭集（大小写不敏感）。 */
const ERROR_VALUES = ['#REF!', '#DIV/0!', '#VALUE!', '#NAME?', '#N/A', '#NUM!', '#NULL!']

interface Reference {
  sheet: string
  cell: string
  external: boolean
}

/** 去掉字符串字面量，避免把 "Sheet!A1" 当成引用；Excel 字符串用双引号，转义为 ""。 */
function stripStrings (formula: string): string {
  return formula.replace(/"(?:[^"]|"")*"/g, '""')
}

/** 从公式里提取单元格引用（含可选的表名与外部工作簿前缀）。 */
function referencesOf (formula: string, defaultSheet: string): Reference[] {
  const text = stripStrings(formula)
  const out: Reference[] = []
  const pattern = new RegExp(
    String.raw`(?:(?<external>\[[^\]]+\])?(?<sheet>'(?:[^']|'')+'|[A-Za-z0-9_\u4e00-\u9fff.-]+)!)?` +
    String.raw`(?<ref>\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6})(?![A-Za-z0-9_(])`,
    'g',
  )
  for (const match of text.matchAll(pattern)) {
    const groups = match.groups ?? {}
    const rawRef = (groups.ref ?? '').replace(/\$/g, '')
    if (!parseA1(rawRef)) continue
    const sheetRaw = groups.sheet
    const sheet = sheetRaw ? sheetRaw.replace(/^'|'$/g, '').replace(/''/g, "'") : defaultSheet
    out.push({ sheet, cell: rawRef.toUpperCase(), external: Boolean(groups.external) })
  }
  return out
}

function cellLabel (row: number, column: number): string {
  return formatA1(row, column)
}

function cellDisplay (cell: ExcelCell): string {
  return cell.value === null ? '' : String(cell.value)
}

/** 审计一个工作簿。 */
export function auditExcelWorkbook (workbook: ExcelWorkbook): ExcelAuditReport {
  const seen = new Set<string>()
  const issues: ExcelAuditIssue[] = []
  const sheetNames = new Set(workbook.sheets.map(sheet => sheet.name))
  const graph = new Map<string, string[]>()
  let formulas = 0
  const push = (issue: ExcelAuditIssue): void => {
    if (issues.length >= MAX_ISSUES) return
    const key = `${issue.severity}|${issue.kind}|${issue.sheet}|${issue.cell}|${issue.message}`
    if (seen.has(key)) return
    seen.add(key)
    issues.push(issue)
  }
  for (const sheet of workbook.sheets) {
    if (!sheet.rows.some(row => row.some(cell => cellDisplay(cell).trim() !== ''))) {
      push({ severity: 'info', kind: 'empty-sheet', sheet: sheet.name, cell: 'A1', message: '工作表为空' })
    }
    const merges = sheet.merges.map((range) => {
      const [from, to] = range.split(':')
      const start = parseA1(from ?? '')
      const end = parseA1(to ?? from ?? '')
      return start && end ? { start, end } : null
    }).filter((item): item is { start: { row: number; column: number }; end: { row: number; column: number } } => Boolean(item))
    sheet.rows.forEach((row, rowIndex) => {
      row.forEach((cell, columnIndex) => {
        const label = cellLabel(rowIndex + 1, columnIndex + 1)
        const display = cellDisplay(cell).trim().toUpperCase()
        if (ERROR_VALUES.includes(display)) {
          push({ severity: 'error', kind: 'error-value', sheet: sheet.name, cell: label, message: `缓存值为 ${display}` })
        }
        const insideMerge = merges.find(range => (
          rowIndex + 1 >= range.start.row && rowIndex + 1 <= range.end.row &&
          columnIndex + 1 >= range.start.column && columnIndex + 1 <= range.end.column
        ))
        if (insideMerge && (rowIndex + 1 !== insideMerge.start.row || columnIndex + 1 !== insideMerge.start.column) && display) {
          push({ severity: 'warning', kind: 'merged-value', sheet: sheet.name, cell: label, message: '合并区域内非左上角单元格有值，显示时会被忽略' })
        }
        if (!cell.formula) return
        formulas += 1
        const node = `${sheet.name}!${label}`
        const refs = referencesOf(cell.formula, sheet.name)
        const targets: string[] = []
        for (const ref of refs) {
          if (ref.external) {
            push({ severity: 'warning', kind: 'external-reference', sheet: sheet.name, cell: label, message: `引用了外部工作簿：${ref.sheet}!${ref.cell}` })
            continue
          }
          if (!sheetNames.has(ref.sheet)) {
            push({ severity: 'error', kind: 'missing-sheet', sheet: sheet.name, cell: label, message: `引用了不存在的工作表「${ref.sheet}」` })
            continue
          }
          const target = `${ref.sheet}!${ref.cell}`
          targets.push(target)
          if (target === node) {
            push({ severity: 'error', kind: 'self-reference', sheet: sheet.name, cell: label, message: '公式引用了自身单元格' })
          }
        }
        graph.set(node, [...new Set([...(graph.get(node) ?? []), ...targets])])
      })
    })
    // 重复表头：相邻两行完全相同的非空表头。
    for (let index = 1; index < sheet.rows.length; index += 1) {
      const previous = (sheet.rows[index - 1] ?? []).map(cell => cellDisplay(cell).trim())
      const current = (sheet.rows[index] ?? []).map(cell => cellDisplay(cell).trim())
      if (!previous.some(Boolean) || previous.length !== current.length) continue
      if (previous.every((value, position) => value === current[position])) {
        push({ severity: 'warning', kind: 'duplicate-header', sheet: sheet.name, cell: cellLabel(index + 1, 1), message: `第 ${index} 与 ${index + 1} 行表头完全相同` })
      }
    }
    // 数据中间的全空行。
    const lastFilled = sheet.rows.reduce((last, row, index) => (row.some(cell => cellDisplay(cell).trim()) ? index : last), -1)
    for (let index = 1; index < lastFilled; index += 1) {
      if ((sheet.rows[index] ?? []).every(cell => !cellDisplay(cell).trim())) {
        push({ severity: 'info', kind: 'blank-row', sheet: sheet.name, cell: cellLabel(index + 1, 1), message: '数据中间存在全空行' })
      }
    }
  }
  // 循环引用：在依赖图上做三色 DFS，找到第一个闭合环就记录。
  const state = new Map<string, 1 | 2>()
  const reportedCycles = new Set<string>()
  const visit = (node: string, stack: string[]): void => {
    if (state.get(node) === 2) return
    if (state.get(node) === 1) {
      const start = stack.indexOf(node)
      const cycle = [...stack.slice(start >= 0 ? start : 0), node]
      const key = [...cycle].sort().join('→')
      if (!reportedCycles.has(key)) {
        reportedCycles.add(key)
        const [sheet, cell] = node.split('!')
        push({ severity: 'error', kind: 'circular-reference', sheet: sheet ?? '', cell: cell ?? '', message: `循环引用：${cycle.join(' → ')}` })
      }
      return
    }
    state.set(node, 1)
    stack.push(node)
    for (const next of graph.get(node) ?? []) visit(next, stack)
    stack.pop()
    state.set(node, 2)
  }
  for (const node of graph.keys()) visit(node, [])
  issues.sort((a, b) => (
    a.sheet.localeCompare(b.sheet) ||
    a.cell.localeCompare(b.cell, undefined, { numeric: true }) ||
    a.kind.localeCompare(b.kind)
  ))
  const counts = { error: 0, warning: 0, info: 0 }
  for (const issue of issues) counts[issue.severity] += 1
  return { issues, counts, sheets: workbook.sheets.length, formulas }
}
