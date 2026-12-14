// Dependency-free text wrapping and layout for the rasterized text tool. The
// caller supplies `measure` (normally `ctx.measureText(t).width`); nothing here
// touches a canvas or the DOM, so the math is testable with a fake measurer.

export type TextAlign = 'left' | 'center' | 'right'

/** Horizontal start offset of a line inside a box of `boxWidth`. */
export function alignOffset(align: TextAlign, lineWidth: number, boxWidth: number): number {
  const slack = boxWidth - lineWidth
  switch (align) {
    case 'left':
      return 0
    case 'center':
      // An over-wide line has no slack to distribute; pin it to the box start.
      return slack > 0 ? slack / 2 : 0
    case 'right':
      return slack > 0 ? slack : 0
  }
}

// Breaks a single over-wide token by code point, so surrogate pairs (emoji,
// rare CJK) are never split. One code point wider than the box stays alone.
function breakToken(token: string, maxWidth: number, measure: (text: string) => number): string[] {
  const pieces: string[] = []
  let current = ''
  for (const char of token) {
    const candidate = current + char
    if (current !== '' && measure(candidate) > maxWidth) {
      pieces.push(current)
      current = char
    } else {
      current = candidate
    }
  }
  if (current !== '') pieces.push(current)
  return pieces
}

// Greedy word wrap for one explicit line. Words are space-separated; runs of
// spaces collapse to the single separator rewrite. A word that alone exceeds
// maxWidth (CJK runs, URLs) falls back to per-code-point wrapping.
function wrapLine(line: string, maxWidth: number, measure: (text: string) => number): string[] {
  if (line === '') return ['']
  const words = line.split(' ').filter(word => word !== '')
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    if (measure(word) > maxWidth) {
      if (current !== '') {
        lines.push(current)
        current = ''
      }
      const pieces = breakToken(word, maxWidth, measure)
      for (let index = 0; index < pieces.length - 1; index += 1) {
        const piece = pieces[index]
        if (piece !== undefined) lines.push(piece)
      }
      current = pieces[pieces.length - 1] ?? ''
      continue
    }
    if (current === '') {
      current = word
      continue
    }
    const candidate = `${current} ${word}`
    if (measure(candidate) <= maxWidth) {
      current = candidate
    } else {
      lines.push(current)
      current = word
    }
  }
  if (current !== '') lines.push(current)
  // A whitespace-only line collapses to nothing; keep one (empty) line.
  return lines.length > 0 ? lines : ['']
}

/**
 * Splits `text` into lines that fit `maxWidth`.
 *
 * Explicit newlines always start a new line. A non-positive or NaN `maxWidth`
 * disables wrapping and returns the explicit lines untouched; `Infinity`
 * wraps only at explicit newlines (no measured line can exceed it).
 */
export function wrapText(text: string, maxWidth: number, measure: (text: string) => number): string[] {
  const explicit = text.split('\n')
  if (!(maxWidth > 0)) return explicit
  const lines: string[] = []
  for (const line of explicit) lines.push(...wrapLine(line, maxWidth, measure))
  return lines
}

export interface LaidOutLine {
  text: string
  x: number
  y: number
  width: number
}

export interface TextLayout {
  lines: LaidOutLine[]
  width: number
  height: number
}

/**
 * Lays out `text` for drawing at a text origin: `x` is the aligned start
 * offset inside `maxWidth`, `y` is the top of the line (advance it by
 * `lineHeight` per line, matching `textBaseline = 'top'`).
 *
 * A box narrower than any line (maxWidth <= 0) pins every line to x = 0. A
 * non-finite `maxWidth` (Infinity or NaN) is treated as exactly as wide as the
 * widest line, so unbounded text also lays out from x = 0.
 */
export function layoutText(
  text: string,
  options: {
    maxWidth: number
    lineHeight: number
    align: TextAlign
    measure: (text: string) => number
  },
): TextLayout {
  const { maxWidth, lineHeight, align, measure } = options
  const wrapped = wrapText(text, maxWidth, measure)
  const widths = wrapped.map(line => measure(line))
  let widest = 0
  for (const width of widths) if (width > widest) widest = width
  const box = Number.isFinite(maxWidth) ? Math.max(0, maxWidth) : widest
  const lines = wrapped.map((line, index) => {
    const width = widths[index] ?? 0
    return { text: line, x: alignOffset(align, width, box), y: index * lineHeight, width }
  })
  return { lines, width: widest, height: lines.length * lineHeight }
}
