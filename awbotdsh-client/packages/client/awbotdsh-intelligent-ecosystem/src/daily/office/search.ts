/**
 * 办公文档库全文检索：把 Word / Excel / PPT / PDF 的正文拆成带位置的片段，
 * 按标题与正文命中计分，返回可点击定位的摘要。纯函数实现，便于单测与 MCP 复用。
 */
import type { WordDoc } from '../word-types.ts'
import type { ExcelCell, ExcelWorkbook } from '../excel-types.ts'
import type { PptDeck } from '../ppt-service.ts'
import type { PdfSummary } from '../pdf/service.ts'

export const OFFICE_SEARCH_KINDS = ['word', 'excel', 'ppt', 'pdf'] as const
export type OfficeSearchKind = (typeof OFFICE_SEARCH_KINDS)[number]

export interface OfficeSearchSegment {
  /** 命中的位置描述，如「第 2 页」「Sheet1 第 3 行」。 */
  location: string
  text: string
}

export interface OfficeSearchDocument {
  kind: OfficeSearchKind
  id: number
  title: string
  updatedAt: string
  segments: OfficeSearchSegment[]
}

export interface OfficeSearchOptions {
  query: string
  kinds?: unknown
  limit?: number
}

export interface OfficeSearchHit {
  kind: OfficeSearchKind
  id: number
  title: string
  location: string
  snippet: string
  score: number
  updatedAt: string
  /** 命中片段去掉省略号后的完整正文，供问答取证使用。 */
  text: string
}

export interface OfficeSearchResult {
  query: string
  total: number
  counts: Record<OfficeSearchKind, number>
  items: OfficeSearchHit[]
  scanned: number
  skippedPdf: number
}

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
const SNIPPET_BEFORE = 48
const SNIPPET_AFTER = 112

/** 把未知输入收口为合法的文档类型过滤；为空表示全部类型。 */
export function parseOfficeSearchKinds (value: unknown): OfficeSearchKind[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string' ? value.split(',') : []
  const picked = raw
    .map(item => (typeof item === 'string' ? item.trim().toLowerCase() : ''))
    .filter((item): item is OfficeSearchKind => (OFFICE_SEARCH_KINDS as readonly string[]).includes(item))
  return [...new Set(picked)]
}

function cellText (cell: ExcelCell | undefined): string {
  if (!cell) return ''
  const value = cell.value === null ? '' : String(cell.value)
  const formula = cell.formula ? `（公式 =${cell.formula}）` : ''
  const comment = cell.comment?.text ? `（批注：${cell.comment.text}）` : ''
  return `${value}${formula}${comment}`.trim()
}

function wordBlockText (block: WordDoc['blocks'][number]): string {
  if (block.type === 'paragraph') return block.runs.map(run => run.text).join('')
  if (block.type === 'table') return block.rows.map(row => row.join(' | ')).join(' / ')
  if (block.type === 'image') return ''
  if (block.type === 'toc') return `${block.title}: ${block.entries.map(entry => entry.text).join(' / ')}`
  return ''
}

/** Word 文档 → 检索文档：每块一个片段。 */
export function wordSearchDocument (doc: WordDoc): OfficeSearchDocument {
  return {
    kind: 'word',
    id: doc.id,
    title: doc.title,
    updatedAt: doc.updatedAt,
    segments: doc.blocks
      .map((block, index) => ({ location: `第 ${index + 1} 块`, text: wordBlockText(block).trim() }))
      .filter(segment => segment.text !== ''),
  }
}

/** Excel 工作簿 → 检索文档：每行一个片段。 */
export function excelSearchDocument (workbook: ExcelWorkbook): OfficeSearchDocument {
  const segments: OfficeSearchSegment[] = []
  for (const sheet of workbook.sheets) {
    sheet.rows.forEach((row, index) => {
      const text = row.map(cellText).filter(Boolean).join(' | ')
      if (text) segments.push({ location: `${sheet.name} 第 ${index + 1} 行`, text })
    })
  }
  return { kind: 'excel', id: workbook.id, title: workbook.title, updatedAt: workbook.updatedAt, segments }
}

/** PPT 演示文稿 → 检索文档：每页一个片段（文本、表格、图表与备注）。 */
export function pptSearchDocument (deck: PptDeck): OfficeSearchDocument {
  const segments: OfficeSearchSegment[] = deck.slides.map((slide, index) => {
    const parts: string[] = []
    for (const element of slide.elements) {
      if (element.type === 'text') parts.push(element.text)
      else if (element.type === 'table') parts.push(element.rows.map(row => row.join(' | ')).join(' / '))
      else if (element.type === 'chart') {
        parts.push(element.title, ...element.categories, ...element.series.map(series => series.name))
      }
    }
    if (slide.speakerNotes.trim()) parts.push(`备注：${slide.speakerNotes}`)
    return { location: `第 ${index + 1} 页`, text: parts.map(part => part.trim()).filter(Boolean).join(' ') }
  }).filter(segment => segment.text !== '')
  return { kind: 'ppt', id: deck.id, title: deck.title, updatedAt: deck.updatedAt, segments }
}

/** PDF 文档与已提取文本 → 检索文档：每页一个片段。 */
export function pdfSearchDocument (item: PdfSummary, pages: string[][]): OfficeSearchDocument {
  return {
    kind: 'pdf',
    id: item.id,
    title: item.name,
    updatedAt: item.updatedAt,
    segments: pages
      .map((lines, index) => ({ location: `第 ${index + 1} 页`, text: lines.join('\n').trim() }))
      .filter(segment => segment.text !== ''),
  }
}

function snippetOf (text: string, index: number, length: number): string {
  const compact = text.replace(/\s+/g, ' ').trim()
  const start = Math.max(0, index - SNIPPET_BEFORE)
  const end = Math.min(compact.length, index + Math.max(length, 1) + SNIPPET_AFTER)
  const slice = compact.slice(start, end)
  return `${start > 0 ? '…' : ''}${slice}${end < compact.length ? '…' : ''}`
}

function countOccurrences (text: string, term: string): number {
  let count = 0
  let from = 0
  while (count < 20) {
    const index = text.indexOf(term, from)
    if (index < 0) break
    count += 1
    from = index + term.length
  }
  return count
}

/** 跨文档检索：命中词按标题与正文加权计分，返回按分数排序的摘要列表。 */
export function searchOfficeDocuments (docs: OfficeSearchDocument[], options: OfficeSearchOptions): OfficeSearchResult {
  const query = typeof options.query === 'string' ? options.query.trim() : ''
  if (!query) throw new Error('query 不能为空')
  const lowered = query.toLowerCase()
  const terms = lowered.split(/\s+/).map(term => term.trim()).filter(Boolean)
  const kinds = parseOfficeSearchKinds(options.kinds)
  const allowed = new Set<OfficeSearchKind>(kinds.length ? kinds : [...OFFICE_SEARCH_KINDS])
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(Number(options.limit) || DEFAULT_LIMIT)))
  const counts: Record<OfficeSearchKind, number> = { word: 0, excel: 0, ppt: 0, pdf: 0 }
  const hits: OfficeSearchHit[] = []
  for (const doc of docs) {
    if (!allowed.has(doc.kind)) continue
    const title = doc.title.toLowerCase()
    let titleScore = 0
    for (const term of terms) {
      if (title.includes(term)) titleScore += lowered.includes(term) ? 30 : 12
    }
    if (title.includes(lowered)) titleScore += 20
    let best: OfficeSearchHit | undefined
    if (doc.segments.length === 0 && titleScore > 0) {
      best = {
        kind: doc.kind, id: doc.id, title: doc.title, location: '标题',
        snippet: snippetOf(doc.title, 0, doc.title.length), score: titleScore, updatedAt: doc.updatedAt, text: doc.title,
      }
    }
    for (const segment of doc.segments) {
      const text = segment.text.toLowerCase()
      let score = titleScore
      let firstIndex = -1
      let firstLength = lowered.length
      if (text.includes(lowered)) {
        score += 10 + Math.min(countOccurrences(text, lowered) - 1, 4) * 2
        firstIndex = text.indexOf(lowered)
      }
      const location = segment.location.toLowerCase()
      if (location.includes(lowered)) score += 6
      for (const term of terms) {
        if (text.includes(term)) {
          score += 3 + Math.min(countOccurrences(text, term) - 1, 3)
          if (firstIndex < 0) { firstIndex = text.indexOf(term); firstLength = term.length }
        } else if (titleScore > 0 || location.includes(term)) {
          score += 1
        }
      }
      if (score <= 0) continue
      const index = firstIndex >= 0 ? firstIndex : 0
      const hit: OfficeSearchHit = {
        kind: doc.kind,
        id: doc.id,
        title: doc.title,
        location: segment.location,
        snippet: firstIndex >= 0 ? snippetOf(segment.text, index, firstLength) : snippetOf(segment.text, 0, 0),
        score,
        updatedAt: doc.updatedAt,
        text: segment.text,
      }
      if (!best || hit.score > best.score) best = hit
    }
    if (best) {
      counts[doc.kind] += 1
      hits.push(best)
    }
  }
  hits.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt) || a.kind.localeCompare(b.kind) || a.id - b.id)
  return {
    query,
    total: hits.length,
    counts,
    items: hits.slice(0, limit),
    scanned: docs.length,
    skippedPdf: 0,
  }
}
