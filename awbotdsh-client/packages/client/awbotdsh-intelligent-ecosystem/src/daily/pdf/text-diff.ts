/**
 * PDF 文本差异：把两页的行序列对齐后，输出新增 / 删除 / 修改的行级变更。
 * 纯函数实现，不依赖 PDF 解析；调用方传入 PdfService.text 的 pages。
 */

export interface PdfLineChange {
  kind: 'added' | 'removed' | 'changed'
  /** 页号，1 起；只在右侧存在的新增页取右侧页号。 */
  page: number
  /** 行号，1 起。 */
  line: number
  before?: string
  after?: string
}

export interface PdfPageDiff {
  page: number
  status: 'same' | 'changed' | 'added' | 'removed'
  lineChanges: PdfLineChange[]
}

export interface PdfTextDiff {
  same: boolean
  pages: [number, number]
  changedPages: number
  addedLines: number
  removedLines: number
  entries: PdfPageDiff[]
  truncated: boolean
}

export interface PdfTextDiffOptions {
  /** 最多保留多少页的 entries，默认 500；计数始终基于完整对比。 */
  maxEntries?: number
  /** 比较时折叠连续空白并 trim，默认 true；before/after 保留原文本。 */
  ignoreWhitespace?: boolean
}

/** 单页行数超过该值时放弃 LCS，退化为逐行位置比较，避免 O(n*m) 内存膨胀。 */
const LCS_LINE_LIMIT = 5000

function normalizeLine (line: string, ignoreWhitespace: boolean): string {
  return ignoreWhitespace ? line.replace(/\s+/g, ' ').trim() : line
}

/** 最长公共子序列的对齐索引：返回 [左侧下标, 右侧下标] 序列。 */
function lcsPairs (left: string[], right: string[]): Array<[number, number]> {
  if (left.length === 0 || right.length === 0) return []
  if (left.length > LCS_LINE_LIMIT || right.length > LCS_LINE_LIMIT) {
    const pairs: Array<[number, number]> = []
    for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
      if (left[index] === right[index]) pairs.push([index, index])
    }
    return pairs
  }
  const width = right.length + 1
  const table = new Int32Array((left.length + 1) * width)
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i * width + j] = left[i] === right[j]
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0)
    }
  }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      pairs.push([i, j])
      i += 1
      j += 1
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      i += 1
    } else {
      j += 1
    }
  }
  return pairs
}

/** 最长公共子串占较长者的比例，用于判断删除行与新增行是否算同一行的修改。 */
function similarity (left: string, right: string): number {
  const longer = Math.max(left.length, right.length)
  if (longer === 0) return 1
  let best = 0
  let previous = new Int32Array(right.length + 1)
  for (let i = 1; i <= left.length; i += 1) {
    const current = new Int32Array(right.length + 1)
    for (let j = 1; j <= right.length; j += 1) {
      if (left[i - 1] === right[j - 1]) {
        const value = (previous[j - 1] ?? 0) + 1
        current[j] = value
        if (value > best) best = value
      }
    }
    previous = current
  }
  return best / longer
}

/** 对齐一页的行：相同的行跳过，成对的删除/新增在足够相似时合并为 changed。 */
function diffLines (
  left: string[],
  right: string[],
  page: number,
  ignoreWhitespace: boolean,
): PdfLineChange[] {
  const normalizedLeft = left.map(line => normalizeLine(line, ignoreWhitespace))
  const normalizedRight = right.map(line => normalizeLine(line, ignoreWhitespace))
  const pairs = lcsPairs(normalizedLeft, normalizedRight)
  const changes: PdfLineChange[] = []
  let leftIndex = 0
  let rightIndex = 0
  const flush = (leftEnd: number, rightEnd: number): void => {
    const removed = left.slice(leftIndex, leftEnd)
    const added = right.slice(rightIndex, rightEnd)
    const paired = Math.min(removed.length, added.length)
    for (let offset = 0; offset < paired; offset += 1) {
      const before = removed[offset] ?? ''
      const after = added[offset] ?? ''
      if (similarity(before, after) >= 0.3) {
        changes.push({ kind: 'changed', page, line: rightIndex + offset + 1, before, after })
      } else {
        changes.push({ kind: 'removed', page, line: leftIndex + offset + 1, before })
        changes.push({ kind: 'added', page, line: rightIndex + offset + 1, after })
      }
    }
    for (let offset = paired; offset < removed.length; offset += 1) {
      changes.push({ kind: 'removed', page, line: leftIndex + offset + 1, before: removed[offset] ?? '' })
    }
    for (let offset = paired; offset < added.length; offset += 1) {
      changes.push({ kind: 'added', page, line: rightIndex + offset + 1, after: added[offset] ?? '' })
    }
  }
  for (const [leftMatch, rightMatch] of pairs) {
    flush(leftMatch, rightMatch)
    leftIndex = leftMatch + 1
    rightIndex = rightMatch + 1
  }
  flush(left.length, right.length)
  return changes
}

/**
 * 对比两份 PDF 的文本。
 * @param left - 左侧每页的行。
 * @param right - 右侧每页的行。
 * @param options - 截断上限与空白处理。
 * @returns 页状态、行级变更与计数；`truncated` 表示 entries 因上限被截断。
 */
export function diffPdfText (
  left: string[][],
  right: string[][],
  options: PdfTextDiffOptions = {},
): PdfTextDiff {
  const ignoreWhitespace = options.ignoreWhitespace !== false
  const maxEntries = Math.max(1, Math.floor(Number(options.maxEntries) || 500))
  const total = Math.max(left.length, right.length)
  const entries: PdfPageDiff[] = []
  let changedPages = 0
  let addedLines = 0
  let removedLines = 0
  let same = left.length === right.length
  for (let index = 0; index < total; index += 1) {
    const leftPage = left[index]
    const rightPage = right[index]
    let entry: PdfPageDiff
    if (leftPage === undefined) {
      entry = {
        page: index + 1,
        status: 'added',
        lineChanges: (rightPage ?? []).map((line, lineIndex) => ({ kind: 'added', page: index + 1, line: lineIndex + 1, after: line })),
      }
    } else if (rightPage === undefined) {
      entry = {
        page: index + 1,
        status: 'removed',
        lineChanges: leftPage.map((line, lineIndex) => ({ kind: 'removed', page: index + 1, line: lineIndex + 1, before: line })),
      }
    } else {
      const changes = diffLines(leftPage, rightPage, index + 1, ignoreWhitespace)
      entry = { page: index + 1, status: changes.length ? 'changed' : 'same', lineChanges: changes }
    }
    if (entry.status !== 'same') {
      same = false
      changedPages += 1
      for (const change of entry.lineChanges) {
        if (change.kind === 'added') addedLines += 1
        if (change.kind === 'removed') removedLines += 1
      }
    }
    if (entries.length < maxEntries) entries.push(entry)
  }
  return {
    same,
    pages: [left.length, right.length],
    changedPages,
    addedLines,
    removedLines,
    entries,
    truncated: total > entries.length,
  }
}
