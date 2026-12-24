/**
 * 图表文字排版度量：估算文字宽度、自适应折行与节点内双向居中。
 * 熔炼自 diagram-builder 的 text-fit-and-centering 规范，全部本地计算。
 * 经验系数：CJK / 全角 ≈ 1.0em，ASCII ≈ 0.55em，空格 ≈ 0.32em；宁可估宽。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/flowchart/text-fit
 */

/** 单个字符的宽度系数（相对字号）。 */
function unit (char: string): number {
  if (char === ' ') return 0.32
  return (char.codePointAt(0) ?? 0) > 0x2E80 ? 1.0 : 0.55
}

/**
 * 估算文字宽度。
 * @param text - 文字。
 * @param size - 字号（px）。
 * @returns 估算宽度（px）。
 */
export function textWidth (text: string, size: number): number {
  let sum = 0
  for (const char of text) sum += unit(char)
  return sum * size
}

/** 一行文字：内容与所用字号。 */
export interface FittedLines {
  lines: string[]
  size: number
}

/**
 * 按估算宽度自适应：先整体缩字号，仍放不下再折行，折行后逐行复查。
 * @param text - 文字。
 * @param size - 期望字号。
 * @param maxWidth - 可用宽度。
 * @param options - 最小字号、最多行数与步长。
 * @returns 折好的行与实际字号。
 */
export function fitLines (text: string, size: number, maxWidth: number, options: { minSize?: number; maxLines?: number; step?: number } = {}): FittedLines {
  const minSize = options.minSize ?? 8.5
  const maxLines = options.maxLines ?? 2
  const step = Math.max(0.1, options.step ?? 0.5)
  let current = size
  while (current > minSize && textWidth(text, current) > maxWidth) current -= step
  if (textWidth(text, current) <= maxWidth) return { lines: [text], size: current }
  let lines = wrapText(text, current, maxWidth, maxLines)
  while (current > minSize && lines.some(line => textWidth(line, current) > maxWidth)) {
    current -= step
    lines = wrapText(text, current, maxWidth, maxLines)
  }
  return { lines, size: current }
}

/** 按估算宽度折行，优先在分隔符（空格 / · 、 ，）后断开。 */
export function wrapText (text: string, size: number, maxWidth: number, maxLines = 2): string[] {
  if (textWidth(text, size) <= maxWidth) return [text]
  const units = text.match(/[^\s/·、，]+[\s/·、，]*/g) ?? [...text]
  const lines: string[] = []
  let current = ''
  for (const unitText of units) {
    if (!current || textWidth(current + unitText, size) <= maxWidth) current += unitText
    else {
      lines.push(current.trim())
      current = unitText
      if (lines.length >= maxLines) { current = ''; break }
    }
  }
  if (current.trim() && lines.length < maxLines) lines.push(current.trim())
  return lines.slice(0, maxLines)
}

/** 节点内的一行文字（已定位）。 */
export interface PlacedText {
  text: string
  x: number
  /** 基线 y。 */
  y: number
  size: number
}

/**
 * 节点内文字：标题 + 副标题在框内水平居中、按行盒累计高度垂直居中，保证不出框。
 * @param box - 节点矩形。
 * @param label - 标题。
 * @param sub - 副标题（可空）。
 * @param padding - 左右内边距。
 * @returns 按绘制顺序排列的文字行。
 */
export function nodeText (box: { x: number; y: number; w: number; h: number }, label: string, sub = '', padding = 11): PlacedText[] {
  const inner = Math.max(10, box.w - padding * 2)
  const centerX = box.x + box.w / 2
  const labelFit = fitLines(label, 12, inner, { minSize: 9 })
  const subFit = sub ? fitLines(sub, 10, inner, { minSize: 8 }) : { lines: [] as string[], size: 10 }
  const labelLineHeight = labelFit.size * 1.18
  const subLineHeight = subFit.size * 1.3
  const total = labelLineHeight * labelFit.lines.length + subLineHeight * subFit.lines.length
  let cursor = box.y + (box.h - total) / 2
  const placed: PlacedText[] = []
  for (const line of labelFit.lines) {
    cursor += labelLineHeight
    placed.push({ text: line, x: centerX, y: cursor - labelFit.size * 0.26, size: labelFit.size })
  }
  for (const line of subFit.lines) {
    cursor += subLineHeight
    placed.push({ text: line, x: centerX, y: cursor - subFit.size * 0.26, size: subFit.size })
  }
  return placed
}

/**
 * 一排节点在分组框内水平居中：返回每个节点的起始 x。
 * @param boxX - 分组框左边界。
 * @param boxWidth - 分组框宽度。
 * @param widths - 每个节点宽度。
 * @param gap - 节点间距。
 */
export function rowX (boxX: number, boxWidth: number, widths: number[], gap = 12): number[] {
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1)
  let cursor = Math.max(boxX, boxX + (boxWidth - total) / 2)
  return widths.map(width => {
    const x = Math.round(cursor * 10) / 10
    cursor += width + gap
    return x
  })
}
