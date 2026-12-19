import { describe, expect, it } from 'vitest'
import { diffPdfText } from '../../src/daily/pdf/text-diff.ts'

describe('pdf text diff', () => {
  it('reports identical documents as same', () => {
    const result = diffPdfText([['第一行', '第二行']], [['第一行', '第二行']])
    expect(result.same).toBe(true)
    expect(result.changedPages).toBe(0)
    expect(result.entries[0]).toEqual({ page: 1, status: 'same', lineChanges: [] })
  })

  it('detects added and removed pages with line counts', () => {
    const result = diffPdfText([['a']], [['a'], ['b', 'c']])
    expect(result.same).toBe(false)
    expect(result.pages).toEqual([1, 2])
    expect(result.entries[1]).toMatchObject({ page: 2, status: 'added' })
    expect(result.addedLines).toBe(2)

    const removed = diffPdfText([['a'], ['b']], [['a']])
    expect(removed.entries[1]).toMatchObject({ page: 2, status: 'removed' })
    expect(removed.removedLines).toBe(1)
  })

  it('merges a similar removed and added line into changed', () => {
    const result = diffPdfText([['营业收入同比增长 20%']], [['营业收入同比增长 25%']])
    expect(result.entries[0]?.lineChanges).toEqual([
      { kind: 'changed', page: 1, line: 1, before: '营业收入同比增长 20%', after: '营业收入同比增长 25%' },
    ])
  })

  it('keeps unrelated lines as separate removed and added entries', () => {
    const result = diffPdfText([['完全不同的第一句']], [['zzzz']])
    expect(result.entries[0]?.lineChanges.map(change => change.kind)).toEqual(['removed', 'added'])
  })

  it('ignores whitespace by default and can be disabled', () => {
    expect(diffPdfText([['  a   b  ']], [['a b']]).same).toBe(true)
    expect(diffPdfText([['  a   b  ']], [['a b']], { ignoreWhitespace: false }).same).toBe(false)
  })

  it('truncates entries but keeps full counts', () => {
    const left = Array.from({ length: 5 }, (_, index) => [`old ${index}`])
    const right = Array.from({ length: 5 }, (_, index) => [`new ${index}`])
    const result = diffPdfText(left, right, { maxEntries: 2 })
    expect(result.entries).toHaveLength(2)
    expect(result.truncated).toBe(true)
    expect(result.changedPages).toBe(5)
  })

  it('handles empty documents', () => {
    expect(diffPdfText([], [])).toMatchObject({ same: true, pages: [0, 0], entries: [], truncated: false })
  })
})
