/**
 * 文档与 Markdown 的互转：知识库导入与文档型工具共用的纯函数层。
 *
 * 设计借鉴 AFFiNE 的块级递归解析（blocksuite/affine/model 的块模型 + doc-parser）：
 * 先把文档切成带层级的块，再按块种类序列化；解析端按围栏、标题、列表与表格行回读。
 * 这里只处理文本结构，不引入任何编辑器运行时，也不依赖 Yjs。
 */

/** 一个块节点的种类闭集：与 Markdown 能无损对应的最小集合。 */
export type DocBlockKind =
  | 'heading'
  | 'paragraph'
  | 'list-item'
  | 'code'
  | 'quote'
  | 'table-row'
  | 'divider'

/** 解析后的块：`level` 只对标题与列表有意义。 */
export interface DocBlock {
  kind: DocBlockKind
  /** 原始文本（表格行为单元格拼接后的原文）。 */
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
 * @param raw - 待解析的 Markdown 文本。
 * @returns 顶层块；代码围栏内的内容整块保留。
 */
export function parseMarkdownBlocks(raw: string): DocBlock[] {
  const blocks: DocBlock[] = []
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
      const close = line.match(/^\s*(`{3,}|~{3,})\s*$/)
      if (close && close[1][0] === fence.marker[0] && close[1].length >= fence.marker.length) {
        blocks.push({ kind: 'code', text: fence.lines.join('\n'), lang: fence.lang })
        fence = null
      } else fence.lines.push(line)
      continue
    }
    const open = line.match(fencePattern)
    if (open) {
      flush()
      fence = { marker: open[1], lang: open[2] ?? '', lines: [] }
      continue
    }
    const heading = line.match(headingPattern)
    const listItem = line.match(listPattern)
    if (heading) {
      flush()
      blocks.push({ kind: 'heading', text: heading[2].trim(), level: heading[1].length })
    } else if (listItem) {
      flush()
      const indent = Math.floor(listItem[1].replace(/\t/g, '  ').length / 2) + 1
      blocks.push({ kind: 'list-item', text: listItem[4].trim(), level: indent, ordered: Boolean(listItem[3]) })
    } else if (tablePattern.test(line)) {
      flush()
      blocks.push({ kind: 'table-row', text: line.trim() })
    } else if (dividerPattern.test(line)) {
      flush()
      blocks.push({ kind: 'divider', text: '' })
    } else if (quotePattern.test(line)) {
      flush()
      blocks.push({ kind: 'quote', text: quotePattern.exec(line)?.[1]?.trim() ?? '' })
    } else if (!line.trim()) {
      flush()
    } else {
      paragraph.push(line)
    }
  }
  if (fence) blocks.push({ kind: 'code', text: fence.lines.join('\n'), lang: fence.lang })
  flush()
  return blocks
}

/**
 * 把块序列序列化回 Markdown。
 * @param blocks - 块序列。
 * @returns Markdown 文本，每块之间保留一个空行。
 */
export function blocksToMarkdown(blocks: readonly DocBlock[]): string {
  const parts: string[] = []
  for (const block of blocks) {
    switch (block.kind) {
      case 'heading':
        parts.push(`${'#'.repeat(Math.min(6, Math.max(1, block.level ?? 1)))} ${block.text}`)
        break
      case 'paragraph':
        parts.push(block.text)
        break
      case 'list-item': {
        const indent = '  '.repeat(Math.max(0, (block.level ?? 1) - 1))
        parts.push(`${indent}${block.ordered ? '1.' : '-'} ${block.text}`)
        break
      }
      case 'code':
        parts.push(`\`\`\`${block.lang ?? ''}\n${block.text}\n\`\`\``)
        break
      case 'quote':
        parts.push(block.text.split('\n').map(line => `> ${line}`).join('\n'))
        break
      case 'table-row':
        parts.push(block.text)
        break
      case 'divider':
        parts.push('---')
        break
    }
  }
  return parts.join('\n\n') + (parts.length ? '\n' : '')
}

/** 从块序列抽出的文档纲要项。 */
export interface OutlineItem {
  level: number
  title: string
  /** 该标题到下一个同级或更高级标题之前的正文字数。 */
  characters: number
}

/**
 * 从块序列生成纲要：标题层级 + 每节正文字数，用于分节读取与分节编辑。
 * @param blocks - 块序列。
 * @returns 纲要项；没有标题时返回空数组。
 */
export function outlineOf(blocks: readonly DocBlock[]): OutlineItem[] {
  const items: OutlineItem[] = []
  let current: OutlineItem | null = null
  for (const block of blocks) {
    if (block.kind === 'heading') {
      current = { level: block.level ?? 1, title: block.text, characters: 0 }
      items.push(current)
      continue
    }
    if (current) current.characters += block.text.length
  }
  return items
}

/**
 * 按纲要标题取一节正文（标题之后到下一个同级或更高级标题之前）。
 * @param blocks - 块序列。
 * @param title - 纲要标题，精确匹配（去首尾空白）。
 * @returns 该节的 Markdown；未找到时返回 null。
 */
export function sectionOf(blocks: readonly DocBlock[], title: string): { title: string; level: number; markdown: string } | null {
  const wanted = title.trim()
  const start = blocks.findIndex(block => block.kind === 'heading' && block.text.trim() === wanted)
  if (start < 0) return null
  const level = blocks[start].level ?? 1
  let end = blocks.length
  for (let index = start + 1; index < blocks.length; index += 1) {
    const block = blocks[index]
    if (block.kind === 'heading' && (block.level ?? 1) <= level) { end = index; break }
  }
  return { title: blocks[start].text, level, markdown: blocksToMarkdown(blocks.slice(start, end)) }
}

/** 一节的摘要行。 */
export interface SectionSummary {
  title: string
  level: number
  /** 该节正文字数。 */
  characters: number
  /** 该节首句（最多两句）。 */
  lead: string
}

/**
 * 抽取式摘要：不调用模型，按标题分节，取每节首句。
 * @param blocks - 块序列。
 * @param maxSections - 最多返回的节数，0 表示不限。
 * @returns 各节摘要；无标题的文档整体作为一节。
 */
export function summaryOf(blocks: readonly DocBlock[], maxSections = 0): SectionSummary[] {
  const sections: SectionSummary[] = []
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
    } else {
      current ??= { title: '正文', level: 0, text: [] }
      current.text.push(block.text)
    }
  }
  flush()
  return maxSections > 0 ? sections.slice(0, maxSections) : sections
}
