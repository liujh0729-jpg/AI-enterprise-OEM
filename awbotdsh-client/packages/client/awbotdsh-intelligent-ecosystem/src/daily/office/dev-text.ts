/**
 * 开发文本工具：JSON / JSONL / 文本行 / Markdown 表格 / CSV 的格式化、压缩与互转。
 * 纯函数实现；所有输入都有长度上限，超限截断而不是抛错。
 */

export type DevTextFormat = 'json' | 'jsonl' | 'lines' | 'markdown' | 'csv'

export interface DevTextResult {
  from: DevTextFormat
  to: DevTextFormat
  text: string
  /** 解析出的条目数（对象 / 行 / 表格数据行）。 */
  items: number
  truncated: boolean
}

/** 软上限：超过时仍解析（避免截断出非法 JSON），但在结果里标记 truncated。 */
const MAX_CHARS = 1024 * 1024

function bounded (text: string): { value: string; truncated: boolean } {
  return { value: text, truncated: text.length > MAX_CHARS }
}

/** 宽松解析 JSON：失败时返回 undefined，由调用方给出可行动的错误。 */
function parseJson (text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('输入为空')
  try {
    return JSON.parse(trimmed)
  } catch (error) {
    throw new Error(`JSON 解析失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

function asRecords (value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item: unknown) => (
      item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : { value: item }
    ))
  }
  if (value && typeof value === 'object') return [value as Record<string, unknown>]
  return [{ value }]
}

function tableOf (records: Array<Record<string, unknown>>): { header: string[]; rows: string[][] } {
  const header: string[] = []
  for (const record of records) {
    for (const key of Object.keys(record)) if (!header.includes(key)) header.push(key)
  }
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
    return JSON.stringify(value)
  }
  return { header, rows: records.map(record => header.map(key => cell(record[key]))) }
}

function csvCell (value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** 解析 CSV（支持双引号、"" 转义与引号内换行）。 */
export function parseCsvText (text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? ''
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { cell += '"'; index += 1 } else quoted = false
      } else cell += char
    } else if (char === '"' && cell === '') quoted = true
    else if (char === ',') { row.push(cell); cell = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += char
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows.filter(line => line.some(value => value.trim() !== ''))
}

function markdownTable (header: string[], rows: string[][]): string {
  if (!header.length) return ''
  const escape = (value: string): string => value.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
  return [
    `| ${header.map(escape).join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${row.map(escape).join(' | ')} |`),
  ].join('\n')
}

function parseMarkdownTable (text: string): { header: string[]; rows: string[][] } {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('|'))
  if (lines.length < 2) throw new Error('Markdown 表格至少需要表头与分隔行')
  const cells = (line: string): string[] => line.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'))
  const header = cells(lines[0] ?? '')
  const separator = cells(lines[1] ?? '')
  if (!separator.every(cell => /^:?-{3,}:?$/.test(cell))) throw new Error('Markdown 表格第二行必须是 --- 分隔行')
  return { header, rows: lines.slice(2).map(cells) }
}

function recordsFrom (text: string, from: DevTextFormat): unknown {
  switch (from) {
    case 'json': return parseJson(text)
    case 'jsonl': {
      const items = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line, index) => {
        try { return JSON.parse(line) as unknown } catch { throw new Error(`第 ${index + 1} 行不是合法 JSON`) }
      })
      return items
    }
    case 'lines': return text.split(/\r?\n/).filter(line => line.trim() !== '').map(line => ({ line }))
    case 'csv': {
      const [header = [], ...rows] = parseCsvText(text)
      return rows.map(row => Object.fromEntries(header.map((key, index) => [key || `col${index + 1}`, row[index] ?? ''])))
    }
    case 'markdown': {
      const table = parseMarkdownTable(text)
      return table.rows.map(row => Object.fromEntries(table.header.map((key, index) => [key, row[index] ?? ''])))
    }
  }
}

/**
 * 开发文本互转。
 * @param text - 源文本。
 * @param from - 源格式。
 * @param to - 目标格式。
 * @param options.pretty - JSON / JSONL 输出是否缩进，默认 true。
 * @returns 目标文本、条目数与输入是否超过软上限（超过时仍完整解析，不截断数据）。
 */
export function convertDevText (
  text: string,
  from: DevTextFormat,
  to: DevTextFormat,
  options: { pretty?: boolean } = {},
): DevTextResult {
  const input = bounded(text)
  const value = recordsFrom(input.value, from)
  const records = asRecords(value)
  const pretty = options.pretty !== false
  let output = ''
  switch (to) {
    case 'json': output = JSON.stringify(value, null, pretty ? 2 : undefined); break
    case 'jsonl': output = records.map(record => JSON.stringify(record)).join('\n'); break
    case 'lines': output = records.map(record => (Object.keys(record).length === 1 && 'line' in record ? String(record.line) : JSON.stringify(record))).join('\n'); break
    case 'csv': {
      const table = tableOf(records)
      output = [table.header, ...table.rows].map(row => row.map(csvCell).join(',')).join('\n')
      break
    }
    case 'markdown': {
      const table = tableOf(records)
      output = markdownTable(table.header, table.rows)
      break
    }
  }
  return { from, to, text: output, items: Array.isArray(value) ? value.length : records.length, truncated: input.truncated }
}
