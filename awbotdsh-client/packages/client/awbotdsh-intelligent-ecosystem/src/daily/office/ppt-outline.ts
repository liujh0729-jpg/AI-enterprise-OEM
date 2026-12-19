/**
 * PPT 与 Markdown 大纲的往返转换：演示文稿 → 可读 Markdown → 结构化大纲。
 * 纯函数实现，不读写存储；接入服务时可把大纲交给 PptService 新建或追加页面。
 */
import type { PptDeck } from '../ppt-service.ts'

export interface OutlineSlide {
  title: string
  bullets: string[]
  table?: string[][]
  notes: string
}

/** 后续接入 PptService 的纯输入结构：一页的标题、正文、表格与备注。 */
export interface OutlineSlideInput {
  title: string
  text: string
  table?: string[][]
  notes: string
}

const MAX_PAGE_TEXT = 20_000
const MAX_TABLE_ROWS = 50
const MAX_TABLE_COLUMNS = 20

function clip (value: string, max: number): string {
  const text = value.trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function tableToMarkdown (rows: string[][]): string[] {
  const bounded = rows.slice(0, MAX_TABLE_ROWS).map(row => row.slice(0, MAX_TABLE_COLUMNS))
  if (!bounded.length) return []
  const width = Math.max(...bounded.map(row => row.length))
  const line = (row: string[]): string => `| ${Array.from({ length: width }, (_, index) => (row[index] ?? '').replace(/\|/g, '/')).join(' | ')} |`
  const [header, ...body] = bounded
  return [line(header ?? []), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...body.map(line)]
}

function slideTitle (deck: PptDeck, index: number): string {
  const slide = deck.slides[index]
  for (const element of slide?.elements ?? []) {
    if (element.type === 'text') {
      const first = element.text.split('\n').map(line => line.trim()).find(Boolean)
      if (first) return clip(first, 120)
    }
  }
  return `第 ${index + 1} 页`
}

/** 把演示文稿写成 Markdown：每页一个二级标题，表格、图表、图片与备注按顺序保留。 */
export function pptToMarkdown (deck: PptDeck): string {
  const lines: string[] = [`# ${deck.title || '演示文稿'}`, '']
  deck.slides.forEach((slide, index) => {
    lines.push(`## 第 ${index + 1} 页：${slideTitle(deck, index)}`, '')
    for (const element of slide.elements) {
      if (element.type === 'text') {
        const text = element.text.trim()
        if (text) lines.push(clip(text, MAX_PAGE_TEXT), '')
      } else if (element.type === 'table') {
        lines.push(...tableToMarkdown(element.rows), '')
      } else if (element.type === 'chart') {
        lines.push(`**图表：${element.title || element.chartType}**`, '')
        element.categories.forEach((category, categoryIndex) => {
          const values = element.series.map(series => `${series.name}: ${series.values[categoryIndex] ?? ''}`).join('，')
          lines.push(`- ${category}：${values}`)
        })
        lines.push('')
      } else if (element.type === 'image') {
        lines.push('![图片]', '')
      } else {
        lines.push(`[形状: ${element.shape}]`, '')
      }
    }
    if (slide.speakerNotes.trim()) lines.push(`> 备注：${clip(slide.speakerNotes, MAX_PAGE_TEXT)}`, '')
  })
  return lines.join('\n').trimEnd() + '\n'
}

function parseTable (lines: string[]): string[][] | undefined {
  if (lines.length < 2 || !lines.every(line => line.trim().startsWith('|'))) return undefined
  const cells = (line: string): string[] => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
  if (!cells(lines[1] ?? '').every(cell => /^:?-{3,}:?$/.test(cell))) return undefined
  return lines.map(cells).filter((_, index) => index !== 1)
}

/** 解析 Markdown 大纲；兼容列表、表格与「> 备注：」。 */
export function markdownToOutline (markdown: string): OutlineSlide[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const slides: OutlineSlide[] = []
  let current: OutlineSlide | undefined
  let tableBuffer: string[] = []
  const flushTable = (): void => {
    if (!current || !tableBuffer.length) { tableBuffer = []; return }
    const table = parseTable(tableBuffer)
    if (table) current.table = [...(current.table ?? []), ...table]
    else current.bullets.push(...tableBuffer.map(line => clip(line, MAX_PAGE_TEXT)))
    tableBuffer = []
  }
  for (const raw of lines) {
    const line = raw.trimEnd()
    const heading = /^##\s+(?:第\s*\d+\s*页[：:]\s*)?(.+)$/.exec(line)
    if (heading) {
      flushTable()
      current = { title: clip(heading[1] ?? '', 120), bullets: [], notes: '' }
      slides.push(current)
      continue
    }
    if (/^#\s+/.test(line)) continue
    if (!current) continue
    if (line.trim().startsWith('|')) { tableBuffer.push(line); continue }
    flushTable()
    const note = /^>\s*备注[：:]\s*(.*)$/.exec(line)
    if (note) { current.notes = clip(`${current.notes} ${note[1] ?? ''}`, MAX_PAGE_TEXT); continue }
    const bullet = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (bullet) {
      const text = clip(bullet[1] ?? '', MAX_PAGE_TEXT)
      if (text) current.bullets.push(text)
      continue
    }
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('>') || trimmed.startsWith('![') || trimmed.startsWith('**图表')) continue
    current.bullets.push(clip(trimmed, MAX_PAGE_TEXT))
  }
  flushTable()
  return slides
}

/**
 * 大纲转成可直接交给 PPT 新建页的输入。
 * @param outline - markdownToOutline 的结果。
 * @returns 每页的标题、正文（要点用换行连接）、表格与备注，超出上限的部分截断。
 */
export function outlineToSlideInputs (outline: OutlineSlide[]): OutlineSlideInput[] {
  return outline.slice(0, 80).map(slide => ({
    title: clip(slide.title, 120),
    text: clip(slide.bullets.join('\n'), MAX_PAGE_TEXT),
    ...(slide.table?.length ? { table: slide.table.slice(0, MAX_TABLE_ROWS).map(row => row.slice(0, MAX_TABLE_COLUMNS)) } : {}),
    notes: clip(slide.notes, MAX_PAGE_TEXT),
  }))
}
