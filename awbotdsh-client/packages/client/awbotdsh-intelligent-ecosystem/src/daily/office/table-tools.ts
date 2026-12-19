/**
 * 表格文本数据工具：CSV / TSV / Markdown 表格的解析、格式化、统计、去重、转置与过滤。
 * 纯函数实现，不读写文件；输入超限时截断而不是抛错。
 */

/** 支持的表格文本格式。 */
export type TableFormat = 'csv' | 'tsv' | 'markdown'

/** 解析后的表格：行数组与最大列数（所有行已补齐到该列数）。 */
export interface ParsedTable {
  rows: string[][]
  columns: number
}

/** 单次解析保留的最大行数（含表头）。 */
const MAX_ROWS = 2000
/** 单次解析保留的最大列数。 */
const MAX_COLUMNS = 200
/** 单个单元格保留的最大字符数。 */
const MAX_CELL = 10000

/** CSV / TSV 的分隔符。 */
const DELIMITERS: Record<Exclude<TableFormat, 'markdown'>, string> = { csv: ',', tsv: '\t' }

/** 表格实际列数：声明列数与最长行取大者。 */
function tableColumns (table: ParsedTable): number {
  let columns = table.columns
  for (const row of table.rows) {
    if (row.length > columns) columns = row.length
  }
  return columns
}

/** 把一行补齐到指定列数（不修改原数组）。 */
function padRow (row: string[], columns: number): string[] {
  const out = row.slice(0, columns)
  while (out.length < columns) out.push('')
  return out
}

/**
 * 规范化原始行：截断行数 / 列数 / 单元格长度，丢弃全空尾行，并补齐所有行。
 */
function normalizeTable (input: string[][]): ParsedTable {
  const rows: string[][] = []
  let columns = 0
  for (const source of input) {
    if (rows.length >= MAX_ROWS) break
    const row = source.slice(0, MAX_COLUMNS).map(cell => cell.length > MAX_CELL ? cell.slice(0, MAX_CELL) : cell)
    if (row.length > columns) columns = row.length
    rows.push(row)
  }
  while (rows.length > 0) {
    const last = rows[rows.length - 1] ?? []
    if (last.some(cell => cell.trim() !== '')) break
    rows.pop()
  }
  if (rows.length === 0) return { rows: [], columns: 0 }
  for (const row of rows) {
    while (row.length < columns) row.push('')
  }
  return { rows, columns }
}

/** 按首行特征猜测格式：以 | 开头为 markdown，含制表符为 tsv，否则 csv。 */
function detectFormat (text: string): TableFormat {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    if (trimmed.startsWith('|')) return 'markdown'
    if (line.includes('\t')) return 'tsv'
    return 'csv'
  }
  return 'csv'
}

/**
 * 解析 CSV / TSV：支持双引号包裹、引号内的 "" 转义、分隔符与换行。
 */
function parseDelimited (text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? ''
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"' && cell === '') {
      quoted = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

/** 拆分 Markdown 表格行：去掉首尾竖线，支持 \| 与 \\ 转义，单元格去空白。 */
function splitMarkdownRow (line: string): string[] {
  let text = line.trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1)
  const cells: string[] = []
  let cell = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? ''
    const next = text[i + 1]
    if (ch === '\\' && (next === '|' || next === '\\')) {
      cell += next
      i++
    } else if (ch === '|') {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += ch
    }
  }
  cells.push(cell.trim())
  return cells
}

/** Markdown 分隔行（如 | --- | :---: |）。 */
function isMarkdownSeparator (cells: string[]): boolean {
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell.trim()))
}

/**
 * 解析表格文本。
 * @param text 表格文本
 * @param format 文本格式；auto 时自动检测
 */
export function parseTable (text: string, format: TableFormat | 'auto' = 'auto'): ParsedTable {
  if (text.trim() === '') return { rows: [], columns: 0 }
  const resolved = format === 'auto' ? detectFormat(text) : format
  if (resolved === 'markdown') {
    const rows = text.split(/\r?\n/)
      .filter(line => line.trim() !== '')
      .map(splitMarkdownRow)
      .filter(cells => !isMarkdownSeparator(cells))
    return normalizeTable(rows)
  }
  return normalizeTable(parseDelimited(text, DELIMITERS[resolved]))
}

/** 格式化 Markdown 单元格：转义反斜杠与竖线，换行折叠为 <br>。 */
function escapeMarkdownCell (cell: string): string {
  return cell.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

/** 格式化一行 Markdown 表格。 */
function markdownRow (cells: string[]): string {
  return `| ${cells.map(escapeMarkdownCell).join(' | ')} |`
}

/** 格式化 CSV / TSV 单元格：含分隔符、引号或换行时加引号并转义。 */
function quoteCell (cell: string, delimiter: string): string {
  if (!cell.includes(delimiter) && !cell.includes('"') && !cell.includes('\n') && !cell.includes('\r')) return cell
  return `"${cell.replace(/"/g, '""')}"`
}

/**
 * 格式化表格为文本。
 * @param table 表格数据
 * @param format 目标格式；markdown 输出表头与分隔行
 */
export function formatTable (table: ParsedTable, format: TableFormat): string {
  const columns = tableColumns(table)
  const rows = table.rows.map(row => padRow(row, columns))
  if (format === 'markdown') {
    if (rows.length === 0) return ''
    const header = rows[0] ?? []
    const lines = [markdownRow(header), markdownRow(header.map(() => '---'))]
    for (const row of rows.slice(1)) lines.push(markdownRow(row))
    return lines.join('\n')
  }
  const delimiter = DELIMITERS[format]
  return rows.map(row => row.map(cell => quoteCell(cell, delimiter)).join(delimiter)).join('\n')
}

/** 单列统计结果。 */
export interface ColumnStats {
  /** 0 起的列下标。 */
  index: number
  /** 表头文本（首行对应单元格）。 */
  header: string
  /** 非空单元格数。 */
  filled: number
  /** 非空去重值数量。 */
  unique: number
  /** 可解析为数字的单元格数。 */
  numeric: number
  min?: number
  max?: number
  sum?: number
  average?: number
}

/** 把单元格解析为有限数字；空或非数字返回 undefined。 */
function toNumber (cell: string): number | undefined {
  const trimmed = cell.trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/**
 * 统计各列：首行为表头，只统计数据行；整列非空单元格都是数字时给出 min / max / sum / average。
 */
export function tableStats (table: ParsedTable): ColumnStats[] {
  const [headerRow = [], ...dataRows] = table.rows
  const columns = tableColumns(table)
  const stats: ColumnStats[] = []
  for (let index = 0; index < columns; index++) {
    const values: string[] = []
    const numbers: number[] = []
    for (const row of dataRows) {
      const cell = (row[index] ?? '').trim()
      if (cell === '') continue
      values.push(cell)
      const value = toNumber(cell)
      if (value !== undefined) numbers.push(value)
    }
    const stat: ColumnStats = {
      index,
      header: headerRow[index] ?? '',
      filled: values.length,
      unique: new Set(values).size,
      numeric: numbers.length,
    }
    if (values.length > 0 && numbers.length === values.length) {
      let min = numbers[0] ?? 0
      let max = min
      let sum = 0
      for (const value of numbers) {
        if (value < min) min = value
        if (value > max) max = value
        sum += value
      }
      stat.min = min
      stat.max = max
      stat.sum = sum
      stat.average = sum / numbers.length
    }
    stats.push(stat)
  }
  return stats
}

/**
 * 按整行完全相等去重，保留表头与首次出现的行。
 * @returns 去重后的表格与被移除的行数
 */
export function dedupeRows (table: ParsedTable): { table: ParsedTable; removed: number } {
  const columns = tableColumns(table)
  const seen = new Set<string>()
  const rows: string[][] = []
  let removed = 0
  for (const source of table.rows) {
    const row = padRow(source, columns)
    const key = JSON.stringify(row)
    if (seen.has(key)) {
      removed++
      continue
    }
    seen.add(key)
    rows.push(row)
  }
  return { table: { rows, columns: rows.length > 0 ? columns : 0 }, removed }
}

/** 转置表格：行列互换，缺失单元格补空串。 */
export function transposeTable (table: ParsedTable): ParsedTable {
  const columns = tableColumns(table)
  if (table.rows.length === 0 || columns === 0) return { rows: [], columns: 0 }
  const rows: string[][] = []
  for (let index = 0; index < columns; index++) {
    rows.push(table.rows.map(row => row[index] ?? ''))
  }
  return { rows, columns: table.rows.length }
}

/**
 * 过滤数据行：保留表头，大小写不敏感包含匹配。
 * @param table 表格数据
 * @param query 匹配文本
 * @param column 1 起的列号；省略时搜索全部列
 */
export function filterTable (table: ParsedTable, query: string, column?: number): ParsedTable {
  const columns = tableColumns(table)
  const [header, ...dataRows] = table.rows
  if (header === undefined) return { rows: [], columns: 0 }
  const needle = query.toLowerCase()
  const target = column === undefined ? undefined : column - 1
  const rows = dataRows
    .filter((row) => {
      if (target !== undefined) {
        if (target < 0 || target >= columns) return false
        return (row[target] ?? '').toLowerCase().includes(needle)
      }
      return padRow(row, columns).some(cell => cell.toLowerCase().includes(needle))
    })
    .map(row => padRow(row, columns))
  return { rows: [padRow(header, columns), ...rows], columns }
}
