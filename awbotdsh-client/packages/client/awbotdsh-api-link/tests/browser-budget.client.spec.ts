import { describe, expect, it } from 'vitest'
import { boundaryAt, chunkText, fitText } from '../src/browser/budget.ts'

describe('content budgets', () => {
  it('keeps text under the budget untouched and reports nothing dropped', () => {
    expect(fitText('short', 10)).toEqual({ text: 'short', truncated: false })
    expect(fitText('', 0)).toEqual({ text: '', truncated: false })
  })

  it('cuts at a line or sentence boundary instead of mid-word', () => {
    const text = 'first line\nsecond line\nthird line'
    expect(fitText(text, 15)).toEqual({ text: 'first line', truncated: true })
    const sentence = 'One sentence here. Another sentence follows.'
    expect(fitText(sentence, 25).text).toBe('One sentence here.')
  })

  it('falls back to the exact limit when no boundary is near', () => {
    expect(boundaryAt('abcdefghij', 5)).toBe(5)
    expect(fitText('abcdefghij', 5)).toEqual({ text: 'abcde', truncated: true })
  })

  it('never splits a surrogate pair', () => {
    const text = 'a\u{1F600}b'
    const end = boundaryAt(text, 2)
    expect(end).toBe(1)
    expect(fitText(text, 2).text).toBe('a')
  })

  it('treats a negative budget as empty rather than unbounded', () => {
    expect(fitText('abc', -1)).toEqual({ text: '', truncated: true })
  })

  it('chunks long text with overlap and covers every character', () => {
    const text = Array.from({ length: 40 }, (_, i) => `line ${i} of the document`).join('\n')
    const chunks = chunkText(text, 100, 20)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.map(chunk => chunk.index)).toEqual(chunks.map((_, i) => i))
    expect(chunks[0]?.start).toBe(0)
    expect(chunks.at(-1)?.end).toBe(text.length)
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(100)
      expect(chunk.end - chunk.start).toBe(chunk.text.length)
    }
    for (let i = 1; i < chunks.length; i += 1) {
      expect(chunks[i]!.start).toBeLessThan(chunks[i - 1]!.end)
    }
  })

  it('always advances so an overlap at or above the size cannot loop forever', () => {
    const chunks = chunkText('x'.repeat(500), 50, 500)
    expect(chunks.length).toBe(451)
    expect(chunks.slice(0, -1).every(chunk => chunk.text.length === 50)).toBe(true)
    expect(chunks[0]?.end).toBe(50)
    expect(chunks.at(-1)?.end).toBe(500)
    expect(chunkText('', 10)).toEqual([])
  })
})
