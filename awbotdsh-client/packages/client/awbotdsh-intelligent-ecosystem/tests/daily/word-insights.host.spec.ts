import { describe, expect, it } from 'vitest'
import { analyzeWordDocument, blockPlainText, diffWordDocuments } from '../../src/daily/office/word-insights.ts'
import type { WordDoc, WordParagraphBlock } from '../../src/daily/word-types.ts'

function paragraph (id: string, text: string, style: WordParagraphBlock['style'] = 'normal'): WordParagraphBlock {
  return { id, type: 'paragraph', style, runs: text ? [{ text }] : [] }
}

function doc (id: number, blocks: WordDoc['blocks']): WordDoc {
  return {
    id, title: `文档 ${id}`, blocks,
    page: { size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
  }
}

describe('word insights', () => {
  it('counts structure, reading time and the longest paragraph', () => {
    const report = analyzeWordDocument(doc(1, [
      paragraph('h1', '第一章', 'h1'),
      paragraph('p1', '这是第一段正文，包含 English words。'),
      { id: 't1', type: 'table', rows: [['列一', '列二'], ['值', '值']] },
      paragraph('p2', '第二段更长一些的正文。'),
    ]))
    expect(report).toMatchObject({ blocks: 4, paragraphs: 3, tables: 1, headingLevels: { h1: 1 } })
    expect(report.characters).toBeGreaterThan(0)
    expect(report.words).toBeGreaterThan(0)
    expect(report.readingMinutes).toBe(1)
    expect(report.longestParagraph?.blockId).toBe('p1')
  })

  it('reports heading skips, placeholders, blank streaks, long and duplicate paragraphs', () => {
    const long = '长'.repeat(820)
    const report = analyzeWordDocument(doc(2, [
      paragraph('h1', '标题', 'h1'),
      paragraph('h3', '跳级标题', 'h3'),
      paragraph('todo', 'TODO 补充数据'),
      paragraph('blank1', ''),
      paragraph('blank2', ''),
      paragraph('blank3', ''),
      paragraph('long', long),
      paragraph('dup', '重复的段落内容。'),
      paragraph('dup2', '重复的段落内容。'),
    ]))
    const kinds = report.issues.map(issue => issue.kind)
    expect(kinds).toContain('heading-skip')
    expect(kinds).toContain('placeholder')
    expect(kinds).toContain('blank-streak')
    expect(kinds).toContain('long-paragraph')
    expect(kinds).toContain('duplicate-paragraph')
    expect(report.placeholders.map(item => item.blockId)).toContain('todo')
  })

  it('collects repeated sentences', () => {
    const report = analyzeWordDocument(doc(3, [
      paragraph('a', '这是一个需要统一的重复句子。'),
      paragraph('b', '这是一个需要统一的重复句子。'),
      paragraph('c', '这是一个需要统一的重复句子。'),
    ]))
    expect(report.repeatedPhrases[0]).toEqual({ phrase: '这是一个需要统一的重复句子', count: 3 })
  })

  it('renders non-paragraph blocks as plain text', () => {
    expect(blockPlainText({ id: 't', type: 'table', rows: [['a', 'b']] })).toBe('a | b')
    expect(blockPlainText({ id: 'i', type: 'image', mime: 'image/png', width: 10, height: 10, base64: '' } as never)).toBe('[图片]')
    expect(blockPlainText({ id: 'p', type: 'page-break' })).toBe('[分页]')
  })

  it('diffs documents by block sequence', () => {
    const before = doc(4, [paragraph('a', '不变'), paragraph('b', '旧内容'), paragraph('c', '保留')])
    const after = doc(5, [paragraph('a', '不变'), paragraph('b2', '新内容'), paragraph('c', '保留'), paragraph('d', '新增')])
    const entries = diffWordDocuments(before, after)
    expect(entries.map(entry => entry.kind)).toEqual(['changed', 'added'])
    expect(entries[0]).toMatchObject({ before: '旧内容', after: '新内容' })
    expect(entries[1]).toMatchObject({ kind: 'added', after: '新增' })
    expect(diffWordDocuments(before, before)).toEqual([])
  })
})
