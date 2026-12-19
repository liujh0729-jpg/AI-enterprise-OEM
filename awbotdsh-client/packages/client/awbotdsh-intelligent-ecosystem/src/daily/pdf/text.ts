/**
 * PDF 文字层：用 pdfjs 读取每页文本块的坐标与字号，供「提取文本」与「页面预览」共用。
 * 这是本插件已有的 pdfjs 依赖的薄封装，不引入新的渲染器。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/pdf/text
 */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

/** 一个文本片段：内容、PDF 坐标（左下角原点）与字号。 */
export interface TextSpan {
  text: string
  x: number
  y: number
  size: number
}

/** 一页的文本片段。 */
export interface PageSpans {
  width: number
  height: number
  spans: TextSpan[]
}

/** 逐页读取文本片段与页面尺寸。 */
export async function readTextSpans (bytes: Uint8Array): Promise<PageSpans[]> {
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true, disableFontFace: true })
  const pdf = await task.promise
  const pages: PageSpans[] = []
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      const content = await page.getTextContent()
      const spans: TextSpan[] = []
      for (const item of content.items) {
        if (!('str' in item) || !item.str) continue
        const transform = (item as { transform?: number[] }).transform ?? [1, 0, 0, 1, 0, 0]
        spans.push({
          text: item.str,
          x: transform[4] ?? 0,
          y: transform[5] ?? 0,
          size: Math.abs(transform[3] ?? transform[0] ?? 12) || 12,
        })
      }
      pages.push({ width: viewport.width, height: viewport.height, spans })
    }
  } finally {
    await task.destroy()
  }
  return pages
}

/** 把一页的片段按行聚合：同一基线（y 差小于半个字号）的片段拼成一行。 */
export function linesOfPage (page: PageSpans): string[] {
  const sorted = [...page.spans].sort((a, b) => b.y - a.y || a.x - b.x)
  const lines: string[] = []
  let currentY: number | null = null
  let buffer = ''
  for (const span of sorted) {
    if (currentY === null || Math.abs(span.y - currentY) > span.size * 0.5) {
      if (buffer.trim()) lines.push(buffer.trim())
      buffer = span.text
      currentY = span.y
    } else {
      buffer += span.text
    }
  }
  if (buffer.trim()) lines.push(buffer.trim())
  return lines
}
