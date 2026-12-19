/**
 * 邮件合并数据源解析：XLSX 取首表，CSV/TSV/TXT 按表格解析，首行作字段名。
 */
import { decodeLoose, parseCsv, xlsxToTable, type Table } from '../convert/readers.ts'

export interface MergeSourceResult {
  fields: string[]
  rows: Array<Record<string, string>>
}

const MAX_SOURCE_ROWS = 500
const MAX_SOURCE_FIELDS = 80

export function parseMergeSource(filename: string, bytes: Uint8Array): MergeSourceResult {
  if (!bytes.length) throw new Error('请选择要读取的 Excel 或 CSV 数据源')
  const lower = filename.toLowerCase()
  let table: Table
  if (lower.endsWith('.xlsx')) {
    table = xlsxToTable(bytes)
  } else if (lower.endsWith('.csv')) {
    table = parseCsv(decodeLoose(bytes))
  } else if (lower.endsWith('.tsv') || lower.endsWith('.txt')) {
    const text = decodeLoose(bytes).replace(/\r\n?/g, '\n')
    table = text.split('\n').filter(line => line.trim() !== '').map(line => line.split('\t'))
  } else {
    throw new Error('邮件合并数据源支持 .xlsx、.csv 与制表符分隔的 .txt 文件')
  }
  if (table.length < 2) throw new Error('数据源至少需要表头和一行数据')
  const header = table[0] ?? []
  const fields = header.slice(0, MAX_SOURCE_FIELDS).map((value, index) => value.trim() || `列${index + 1}`)
  const rows = table.slice(1, MAX_SOURCE_ROWS + 1).flatMap((line) => {
    if (line.every(cell => cell.trim() === '')) return []
    const row: Record<string, string> = {}
    fields.forEach((field, index) => { row[field] = (line[index] ?? '').trim() })
    return [row]
  })
  if (!rows.length) throw new Error('数据源里没有可合并的数据行')
  return { fields, rows }
}
