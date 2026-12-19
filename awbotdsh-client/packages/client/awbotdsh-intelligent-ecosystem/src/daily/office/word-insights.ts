/**
 * Word 文档洞察与对比：统计结构与可读性指标，并按块序列给出差异。
 * 纯函数实现，只读 WordDoc 模型，不触达存储。
 */
import type { WordBlock, WordDoc } from '../word-types.ts'

export interface WordInsights {
  blocks: number
  paragraphs: number
  tables: number
  characters: number
  words: number
  readingMinutes: number
  headingLevels: Record<string, number>
  longestParagraph: { blockId: string; characters: number } | null
  placeholders: Array<{ blockId: string; text: string }>
  repeatedPhrases: Array<{ phrase: string; count: number }>
  issues: Array<{ kind: string; blockId?: string; message: string }>
}

export interface WordDiffEntry {
  kind: 'added' | 'removed' | 'changed'
  index: number
  blockId?: string
  before?: string
  after?: string
}

/** 占位符关键字：不区分大小写。 */
const PLACEHOLDER = /【待补充】|\bTODO\b|\bTBD\b|\bXXX\b|lorem ipsum/i
/** 超长段落阈值（字符）。 */
const LONG_PARAGRAPH = 800
/** 重复短语的最短长度。 */
const MIN_PHRASE = 8
/** 单篇参与重复统计的段落上限，避免超长文档无界。 */
const MAX_PHRASE_BLOCKS = 500

/** 块的纯文本：表格按行拼接，图片与分页用占位文字，目录取标题与条目。 */
export function blockPlainText (block: WordBlock): string {
  if (block.type === 'paragraph') return block.runs.map(run => run.text).join('')
  if (block.type === 'table') return block.rows.map(row => row.join(' | ')).join('\n')
  if (block.type === 'image') return '[图片]'
  if (block.type === 'page-break') return '[分页]'
  if (block.type === 'toc') return `${block.title} ${block.entries.map(entry => entry.text).join(' ')}`.trim()
  if (block.type === 'footnote-ref') return `[脚注 ${block.footnoteId}]`
  return `[书签 ${block.name}]`
}

function countWords (text: string): number {
  const latin = text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g)?.length ?? 0
  const chinese = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0
  return latin + chinese
}

function sentences (text: string): string[] {
  return text
    .split(/[。！？!?;；]|(?<=[A-Za-z0-9])\.(?=\s|$)/)
    .map(item => item.replace(/\s+/g, ' ').trim())
    .filter(item => item.length >= MIN_PHRASE)
}

/**
 * 分析一篇 Word 文档：结构计数、阅读时长、最长段落、占位符、重复短语与问题清单。
 * @param doc - Word 文档。
 * @returns 可 JSON 化的统计与问题列表。
 */
export function analyzeWordDocument (doc: WordDoc): WordInsights {
  const headingLevels: Record<string, number> = {}
  const placeholders: Array<{ blockId: string; text: string }> = []
  const phraseCounts = new Map<string, number>()
  const paragraphCounts = new Map<string, number>()
  const issues: WordInsights['issues'] = []
  let paragraphs = 0
  let tables = 0
  let characters = 0
  let words = 0
  let longest: { blockId: string; characters: number } | null = null
  let previousHeading = 0
  let blankStreak = 0
  let phraseBlocks = 0
  doc.blocks.forEach((block, index) => {
    const text = blockPlainText(block).trim()
    if (block.type === 'table') tables += 1
    if (block.type === 'paragraph') {
      paragraphs += 1
      characters += text.length
      words += countWords(text)
      if (!text) blankStreak += 1
      else blankStreak = 0
      if (blankStreak >= 3) issues.push({ kind: 'blank-streak', blockId: block.id, message: `连续 ${blankStreak} 个空段落` })
      if (text.length > LONG_PARAGRAPH) issues.push({ kind: 'long-paragraph', blockId: block.id, message: `段落 ${text.length} 字，建议拆分` })
      if (text && (!longest || text.length > longest.characters)) longest = { blockId: block.id, characters: text.length }
      if (text) {
        const seen = paragraphCounts.get(text) ?? 0
        paragraphCounts.set(text, seen + 1)
        if (seen === 1) issues.push({ kind: 'duplicate-paragraph', blockId: block.id, message: '段落与前文完全相同' })
      }
      if (PLACEHOLDER.test(text)) placeholders.push({ blockId: block.id, text })
      const level = /^h([1-6])$/.exec(block.style)?.[1]
      if (level) {
        const value = Number(level)
        headingLevels[`h${value}`] = (headingLevels[`h${value}`] ?? 0) + 1
        if (previousHeading && value > previousHeading + 1) {
          issues.push({ kind: 'heading-skip', blockId: block.id, message: `标题从 h${previousHeading} 跳到 h${value}` })
        }
        previousHeading = value
      }
      if (phraseBlocks < MAX_PHRASE_BLOCKS) {
        phraseBlocks += 1
        for (const sentence of new Set(sentences(text))) phraseCounts.set(sentence, (phraseCounts.get(sentence) ?? 0) + 1)
      }
    }
    if (PLACEHOLDER.test(text) && block.type !== 'paragraph') placeholders.push({ blockId: block.id, text })
    if (!text && block.type !== 'paragraph') issues.push({ kind: 'empty-block', blockId: block.id, message: `第 ${index + 1} 块为空` })
  })
  for (const item of placeholders) issues.push({ kind: 'placeholder', blockId: item.blockId, message: '含占位文本' })
  const repeatedPhrases = [...phraseCounts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([phrase, count]) => ({ phrase, count }))
  return {
    blocks: doc.blocks.length,
    paragraphs,
    tables,
    characters,
    words,
    readingMinutes: Math.max(1, Math.ceil((characters + words) / 400)),
    headingLevels,
    longestParagraph: longest,
    placeholders,
    repeatedPhrases,
    issues,
  }
}

/** 按块序列对比两篇文档：先裁剪公共前后缀，再在中间段做 LCS。 */
export function diffWordDocuments (before: WordDoc, after: WordDoc): WordDiffEntry[] {
  const left = before.blocks.map(blockPlainText)
  const right = after.blocks.map(blockPlainText)
  const leftBlocks = before.blocks
  const rightBlocks = after.blocks
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1
  let leftEnd = left.length
  let rightEnd = right.length
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd -= 1
    rightEnd -= 1
  }
  const middleLeft = left.slice(start, leftEnd)
  const middleRight = right.slice(start, rightEnd)
  const width = middleRight.length + 1
  const table = new Int32Array((middleLeft.length + 1) * width)
  for (let i = middleLeft.length - 1; i >= 0; i -= 1) {
    for (let j = middleRight.length - 1; j >= 0; j -= 1) {
      table[i * width + j] = middleLeft[i] === middleRight[j]
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0)
    }
  }
  const entries: WordDiffEntry[] = []
  let i = 0
  let j = 0
  while (i < middleLeft.length || j < middleRight.length) {
    if (i < middleLeft.length && j < middleRight.length && middleLeft[i] === middleRight[j]) {
      i += 1
      j += 1
      continue
    }
    const down = i < middleLeft.length ? table[(i + 1) * width + j] ?? 0 : -1
    const rightValue = j < middleRight.length ? table[i * width + j + 1] ?? 0 : -1
    if (i < middleLeft.length && (j >= middleRight.length || down >= rightValue)) {
      const blockId = leftBlocks[start + i]?.id
      entries.push({
        kind: 'removed', index: start + i,
        ...(blockId ? { blockId } : {}),
        before: middleLeft[i] ?? '',
      })
      i += 1
    } else {
      const blockId = rightBlocks[start + j]?.id
      entries.push({
        kind: 'added', index: start + j,
        ...(blockId ? { blockId } : {}),
        after: middleRight[j] ?? '',
      })
      j += 1
    }
  }
  // 相邻的删除 + 新增（同一 id 或相邻位置）合并为 changed，便于界面展示。
  const merged: WordDiffEntry[] = []
  for (const entry of entries) {
    const previous = merged[merged.length - 1]
    if (entry.kind === 'added' && previous?.kind === 'removed' && previous.index === entry.index) {
      merged[merged.length - 1] = {
        kind: 'changed', index: entry.index,
        ...(entry.blockId ? { blockId: entry.blockId } : previous.blockId ? { blockId: previous.blockId } : {}),
        ...(previous.before !== undefined ? { before: previous.before } : {}),
        ...(entry.after !== undefined ? { after: entry.after } : {}),
      }
    } else {
      merged.push(entry)
    }
  }
  return merged
}
