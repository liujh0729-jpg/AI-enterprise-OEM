/**
 * PDF 分节读取：从 PdfService.text 的逐页文本行里启发式识别节标题，生成纲要并按节取正文。
 *
 * 只处理已抽取的文本（不做版式分析）：某页第一个非空行是短行且形如章节标题时，视为新节起点。
 * 借鉴 AFFiNE 文档纲要的思路，落到我们已有的 PDF 文本层上。
 */

/** 一节摘要：起始页、标题、正文字数与首段摘录。 */
export interface PdfSectionSummary {
  /** 起始页，从 1 起。 */
  page: number
  title: string
  characters: number
  lead: string
}

const headingPatterns = [
  /^第[\s\d一二三四五六七八九十百千０-９]+[章节篇部]/u,
  /^\d+(?:\.\d+)*[.、．\s]/u,
  /^[一二三四五六七八九十]+[、.．]/u,
  /^附录/u,
  /^#{1,6}\s/u,
]

/** 一行能否当作节标题：短行、非空、匹配编号/章节模式或全大写英文。 */
function isHeading(line: string): boolean {
  const text = line.trim()
  if (!text || text.length > 60) return false
  if (headingPatterns.some(pattern => pattern.test(text))) return true
  // 全大写英文标题至少要有两个字母，且不能整行是数字。
  return /[A-Z]{2}/.test(text) && text === text.toUpperCase() && /[A-Za-z]/.test(text)
}

/** 每页的首个非空行；没有内容的页为 -1。 */
function firstLineOf(page: string[]): number {
  return page.findIndex(line => line.trim() !== '')
}

/** 按标题找出各节的起始页（1 起）；没有识别到标题时每页一节。 */
function detectSections(pages: string[][]): Array<{ page: number; title: string }> {
  const sections: Array<{ page: number; title: string }> = []
  pages.forEach((lines, index) => {
    const first = firstLineOf(lines)
    const candidate = first >= 0 ? lines[first]?.trim() ?? '' : ''
    if (candidate && isHeading(candidate)) sections.push({ page: index + 1, title: candidate })
  })
  if (sections.length) return sections
  return pages.map((_, index) => ({ page: index + 1, title: `第 ${index + 1} 页` }))
}

/** 一节从起始页到下一节起始页（不含）之间的全部文本。 */
function textBetween(pages: string[][], start: number, end: number): string {
  const parts: string[] = []
  for (let page = start; page < end && page <= pages.length; page += 1) {
    parts.push((pages[page - 1] ?? []).join('\n'))
  }
  return parts.join('\n').trim()
}

/**
 * 生成 PDF 纲要。
 * @param pages - 每页的文本行。
 * @param maxSections - 最多节数；0 表示全部。
 * @returns 各节起始页、标题、字数与首段摘录。
 */
export function pdfOutline(pages: string[][], maxSections = 0): PdfSectionSummary[] {
  const sections = detectSections(pages)
  const result = sections.map((section, index) => {
    const end = sections[index + 1]?.page ?? pages.length + 1
    const body = textBetween(pages, section.page, end)
    return {
      page: section.page,
      title: section.title,
      characters: body.length,
      lead: body.replace(/\s+/g, ' ').slice(0, 120),
    }
  })
  return maxSections > 0 ? result.slice(0, maxSections) : result
}

/**
 * 读取某一节的完整正文。
 * @param pages - 每页的文本行。
 * @param page - 节的起始页（1 起），须是纲要里列出的页。
 * @returns 该节文本；page 超出范围时抛出中文错误。
 */
export function pdfSectionText(pages: string[][], page: number): string {
  if (!Number.isInteger(page) || page < 1 || page > pages.length) throw new Error('页码超出范围')
  const sections = detectSections(pages)
  const index = sections.findIndex(section => section.page === page)
  // 非法页码已在上面拦截；此处页不是节起点时，按“从该页到下一节”处理。
  const start = index >= 0 ? index : sections.findIndex((section, i) => section.page <= page && (sections[i + 1]?.page ?? pages.length + 1) > page)
  if (start < 0) return textBetween(pages, page, pages.length + 1)
  const section = sections[start]
  if (!section) return textBetween(pages, page, pages.length + 1)
  const end = sections[start + 1]?.page ?? pages.length + 1
  return textBetween(pages, Math.max(page, section.page), end)
}

/**
 * 总页数。
 * @param pages - 每页的文本行。
 * @returns 页数。
 */
export function pdfPageNumbers(pages: string[][]): number {
  return pages.length
}
