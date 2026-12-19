import { describe, expect, it } from 'vitest'
import { cleanupOfficeText, extractKeyPoints } from '../../src/daily/office/text-cleanup.ts'

describe('cleanupOfficeText', () => {
  it('removes zero-width and control characters', () => {
    const result = cleanupOfficeText('正\u200B文\uFEFF内\u0007容')
    expect(result.text).toBe('正文内容')
    expect(result.changes).toEqual(expect.arrayContaining([{ kind: 'control-chars', count: 3 }]))
  })

  it('collapses spaces and trims line ends', () => {
    const result = cleanupOfficeText('a   b \n c\t\td  ')
    expect(result.text).toBe('a b\n c d')
    expect(result.changes.some(item => item.kind === 'collapsed-spaces')).toBe(true)
  })

  it('normalizes punctuation in Chinese context only', () => {
    expect(cleanupOfficeText('第一句,第二句.第三句!').text).toBe('第一句，第二句。第三句！')
    expect(cleanupOfficeText('Hello, world. Version 1.2!').text).toBe('Hello, world. Version 1.2!')
    expect(cleanupOfficeText('结束。。。').text).toBe('结束。')
    expect(cleanupOfficeText('好！！！！！').text).toBe('好！！')
  })

  it('merges broken Chinese lines but keeps list items', () => {
    const merged = cleanupOfficeText('这是一段被硬换行拆开的\n中文内容。', { mergeBrokenLines: true })
    expect(merged.text).toBe('这是一段被硬换行拆开的中文内容。')
    const list = cleanupOfficeText('上一行\n- 列表项', { mergeBrokenLines: true })
    expect(list.text).toBe('上一行\n- 列表项')
  })

  it('dedupes paragraphs only when enabled', () => {
    const text = '重复段落。\n重复段落。\n其他段落。'
    expect(cleanupOfficeText(text).text).toBe('重复段落。\n重复段落。\n其他段落。')
    const result = cleanupOfficeText(text, { dedupeParagraphs: true })
    expect(result.text).toBe('重复段落。\n其他段落。')
    expect(result.changes).toEqual(expect.arrayContaining([{ kind: 'duplicate-paragraphs', count: 1 }]))
  })

  it('handles empty input and truncates oversized input', () => {
    expect(cleanupOfficeText('')).toMatchObject({ text: '', before: 0, after: 0 })
    const huge = 'x'.repeat(1024 * 1024 + 10)
    const result = cleanupOfficeText(huge)
    expect(result.changes).toEqual(expect.arrayContaining([{ kind: 'truncated', count: 10 }]))
    expect(result.text.length).toBeLessThanOrEqual(1024 * 1024)
  })
})

describe('extractKeyPoints', () => {
  it('ranks sentences with numbers, signals and repeated terms', () => {
    const text = [
      '本季度营业收入同比增长百分之二十，达到 1200 万元。',
      '这是普通的一句话，没有特别信息。',
      '风险提示：应收账款周转天数上升，需要关注现金流。',
      '结论：下季度必须压缩费用，目标下降 10%。',
    ].join('\n')
    const points = extractKeyPoints(text, 3)
    expect(points).toHaveLength(3)
    expect(points[0]?.score).toBeGreaterThanOrEqual(points[1]?.score ?? 0)
    expect(points.map(point => point.text).join('')).toContain('结论')
    expect(points.every(point => point.score > 0)).toBe(true)
    expect(points[0]?.source).toBeTruthy()
  })

  it('dedupes identical sentences and respects the limit', () => {
    const text = Array.from({ length: 20 }, () => '同一条含有数字 42 的重要句子。').join('\n')
    const points = extractKeyPoints(text, 5)
    expect(points).toHaveLength(1)
    expect(extractKeyPoints('', 5)).toEqual([])
    expect(extractKeyPoints('短。', 5)).toEqual([])
  })

  it('caps the limit at 30', () => {
    const text = Array.from({ length: 50 }, (_, index) => `第 ${index} 条包含数字 ${index} 和结论的句子。`).join('\n')
    expect(extractKeyPoints(text, 100).length).toBeLessThanOrEqual(30)
  })
})
