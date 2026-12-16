/**
 * 资产 AI 分析的素材提取：把用户上传的表格 / 文档字节转成可交给大模型的纯文本。
 * 复用日常工作已有的 XLSX / DOCX 解析器；PDF 只有写出能力，这里不收。
 * 只读不改：不落盘、不发网络请求。
 */
import { readXlsx, readCentralDirectory, extractEntry } from '../daily/xlsx-codec.ts'
import { importDocxParagraphs } from '../daily/docx.ts'
import { decodeText } from '../knowledge/import-files.ts'

export interface MaterialFile {
  name: string
  data: string
}

export interface ExtractedMaterial {
  name: string
  kind: 'sheet' | 'document' | 'text' | 'skipped'
  chars: number
  text: string
}

/** 单文件解码上限与整体材料上限：超过的部分截断，不拒绝整次分析。 */
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_FILES = 6
const MAX_CHARS_PER_FILE = 60_000
const MAX_CHARS_TOTAL = 180_000
const MAX_SHEET_ROWS = 300
const MAX_SHEET_COLUMNS = 40

function extensionOf (name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name)
  return match?.[1]?.toLowerCase() ?? ''
}

function cellText (value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** XLSX 字节 → 每张表一段 TSV 文本；行列都封顶，避免超大表撑爆提示词。 */
function xlsxText (bytes: Uint8Array): string {
  const book = readXlsx(bytes)
  const blocks: string[] = []
  for (const sheet of book.sheets) {
    const lines: string[] = [`## 工作表：${sheet.name}`]
    for (const row of sheet.rows.slice(0, MAX_SHEET_ROWS)) {
      const cells = row.slice(0, MAX_SHEET_COLUMNS).map(cell => cellText(cell?.value).replace(/\s+/g, ' '))
      if (cells.every(cell => !cell)) continue
      lines.push(cells.join('\t'))
    }
    if (sheet.rows.length > MAX_SHEET_ROWS) lines.push(`（表格较长，只取前 ${MAX_SHEET_ROWS} 行）`)
    blocks.push(lines.join('\n'))
  }
  return blocks.join('\n\n')
}

/** DOCX 字节 → 正文段落；表格行已由解析器拍平成 `a | b`。 */
function docxText (bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts = new Map<string, Uint8Array>()
  for (const entry of readCentralDirectory(bytes)) parts.set(entry.name, extractEntry(bytes, view, entry))
  return importDocxParagraphs(parts).map(paragraph => paragraph.text).join('\n')
}

/**
 * 把上传的素材逐个转成文本。
 * @param files - 面板传来的 `{ name, data }`，data 是 base64。
 * @returns 每个文件的结果；不支持的类型标记为 skipped 并写明原因，不中断整次分析。
 */
export function extractMaterials (files: MaterialFile[]): ExtractedMaterial[] {
  const out: ExtractedMaterial[] = []
  let budget = MAX_CHARS_TOTAL
  for (const file of files.slice(0, MAX_FILES)) {
    const name = String(file.name || '未命名文件').slice(0, 200)
    const ext = extensionOf(name)
    try {
      const bytes = new Uint8Array(Buffer.from(String(file.data || ''), 'base64'))
      if (!bytes.length) throw new Error('文件内容为空')
      if (bytes.length > MAX_FILE_BYTES) throw new Error('文件超过 8 MB 上限')
      let kind: ExtractedMaterial['kind'] = 'text'
      let text = ''
      if (ext === 'xlsx') { kind = 'sheet'; text = xlsxText(bytes) }
      else if (ext === 'docx') { kind = 'document'; text = docxText(bytes) }
      else if (['csv', 'tsv', 'txt', 'md', 'json', 'xml', 'yaml', 'yml', 'log'].includes(ext)) text = decodeText(Buffer.from(bytes))
      else {
        out.push({ name, kind: 'skipped', chars: 0, text: `不支持的文件类型 .${ext || '未知'}（支持 xlsx / docx / csv / tsv / txt / md / json / xml / yaml）` })
        continue
      }
      text = text.slice(0, Math.min(MAX_CHARS_PER_FILE, budget)).trim()
      budget -= text.length
      out.push({ name, kind, chars: text.length, text })
      if (budget <= 0) break
    } catch (error) {
      out.push({ name, kind: 'skipped', chars: 0, text: `读取失败：${error instanceof Error ? error.message : String(error)}` })
    }
  }
  return out
}
