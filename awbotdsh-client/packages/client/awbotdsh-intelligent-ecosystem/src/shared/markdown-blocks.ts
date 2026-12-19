/**
 * Markdown → 块序列的最小解析器：知识域与日常工作域的演示放映页共用。
 * 共享层实现，避免任一业务域直接引用另一域的内部模块。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/shared/markdown-blocks
 */

/** 一个块节点的种类闭集：与 Markdown 能无损对应的最小集合。 */
export type MarkdownBlockKind = 'heading' | 'paragraph' | 'list-item' | 'code' | 'quote' | 'table-row' | 'divider'

/** 解析后的块：`level` 只对标题与列表有意义。 */
export interface MarkdownBlock {
  kind: MarkdownBlockKind
  /** 原始文本（表格行为整行原文）。 */
  text: string
  /** 标题级别 1–6，或列表缩进层级（从 1 起）。 */
  level?: number
  /** 列表是否为有序项。 */
  ordered?: boolean
  /** 代码块的围栏语言。 */
  lang?: string
}

const headingPattern = /^(#{1,6})\s+(.*)$/
const listPattern = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/
const tablePattern = /^\s*\|.*\|\s*$/
const dividerPattern = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/
const quotePattern = /^\s*>\s?(.*)$/
const fencePattern = /^\s*(`{3,}|~{3,})\s*([\w#+.-]*)\s*$/

/**
 * 把一段 Markdown 文本解析成块序列。
 * @param raw - Markdown 原文。
 * @returns 按出现顺序排列的块。
 */
export function parseMarkdownBlocks (raw: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  let fence: { marker: string; lang: string; lines: string[] } | null = null
  let paragraph: string[] = []
  const flush = (): void => {
    const text = paragraph.join('\n').trim()
    if (text) blocks.push({ kind: 'paragraph', text })
    paragraph = []
  }
  for (const line of lines) {
    if (fence) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line)
      if (close && close[1] && close[1][0] === fence.marker[0] && close[1].length >= fence.marker.length) {
        blocks.push({ kind: 'code', text: fence.lines.join('\n'), lang: fence.lang })
        fence = null
      } else fence.lines.push(line)
      continue
    }
    const open = fencePattern.exec(line)
    if (open) {
      flush()
      fence = { marker: open[1] ?? '```', lang: open[2] ?? '', lines: [] }
      continue
    }
    const heading = headingPattern.exec(line)
    const listItem = listPattern.exec(line)
    if (heading) {
      flush()
      blocks.push({ kind: 'heading', text: (heading[2] ?? '').trim(), level: (heading[1] ?? '').length })
    } else if (listItem) {
      flush()
      const indent = Math.floor((listItem[1] ?? '').replace(/\t/g, '  ').length / 2) + 1
      blocks.push({ kind: 'list-item', text: (listItem[4] ?? '').trim(), level: indent, ordered: Boolean(listItem[3]) })
    } else if (tablePattern.test(line)) {
      flush()
      blocks.push({ kind: 'table-row', text: line.trim() })
    } else if (dividerPattern.test(line)) {
      flush()
      blocks.push({ kind: 'divider', text: '' })
    } else if (quotePattern.test(line)) {
      flush()
      blocks.push({ kind: 'quote', text: (quotePattern.exec(line)?.[1] ?? '').trim() })
    } else if (!line.trim()) {
      flush()
    } else {
      paragraph.push(line)
    }
  }
  if (fence) blocks.push({ kind: 'code', text: fence.lines.join('\n'), lang: (fence as { lang: string }).lang })
  flush()
  return blocks
}

/** 一节摘要：标题、层级、字数与首句。 */
export interface MarkdownSectionSummary {
  title: string
  level: number
  characters: number
  lead: string
}

/**
 * 抽取式摘要：不调用模型，按标题分节，取每节首句。
 * @param blocks - 块序列。
 * @param maxSections - 最多返回的节数，0 表示不限。
 * @returns 各节摘要；无标题的文档整体作为一节。
 */
export function summarizeMarkdownBlocks (blocks: readonly MarkdownBlock[], maxSections = 0): MarkdownSectionSummary[] {
  const sections: MarkdownSectionSummary[] = []
  let current: { title: string; level: number; text: string[] } | null = null
  const flush = (): void => {
    if (!current) return
    const body = current.text.join('\n').trim()
    const sentences = body.replace(/\s+/g, ' ').match(/[^。！？!?]+[。！？!?]?/g) ?? []
    sections.push({
      title: current.title,
      level: current.level,
      characters: body.length,
      lead: sentences.slice(0, 2).join('').trim().slice(0, 200),
    })
    current = null
  }
  for (const block of blocks) {
    if (block.kind === 'heading') {
      flush()
      current = { title: block.text, level: block.level ?? 1, text: [] }
    } else if (current) {
      current.text.push(block.text)
    } else {
      current = { title: '', level: 0, text: [block.text] }
    }
  }
  flush()
  return maxSections > 0 ? sections.slice(0, maxSections) : sections
}
