import { describe, expect, it } from 'vitest'
import {
  dedupeUrl,
  htmlToText,
  normalizeContentRow,
  normalizeDate,
  normalizeProductRow,
  parseCount,
  parseDelimited,
  parseImportPayload,
  parsePrice,
  rowKey,
  splitList,
} from '../src/collect.ts'
import { resolveUrlTemplate, validateUrlTemplate } from '../src/constants.ts'

describe('insight collection helpers', () => {
  it('parses displayed counts and prices without guessing', () => {
    expect(parseCount('1.2万')).toBe(12_000)
    expect(parseCount('3k')).toBe(3000)
    expect(parseCount('1,234')).toBe(1234)
    expect(parseCount('暂无')).toBeNull()
    expect(parsePrice('￥199.9')).toBe(199.9)
    expect(parsePrice('')).toBeNull()
  })

  it('normalizes dates and lists dedupe', () => {
    expect(normalizeDate('2026-12-01 10:00')).toContain('2026-12-01T')
    expect(normalizeDate('')).toBe('')
    expect(splitList('护肤, 通勤、秋冬|护肤')).toEqual(['护肤', '通勤', '秋冬'])
  })

  it('parses CSV with quotes, tabs, and alias headers', () => {
    const rows = parseDelimited('标题,链接,点赞\n"带,逗号",https://a.example/1,1.5万')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.title).toBe('带,逗号')
    expect(rows[0]?.url).toBe('https://a.example/1')
    expect(rows[0]?.likes).toBe('1.5万')
    const tabbed = parseDelimited('title\turl\nA\thttps://a.example')
    expect(tabbed[0]?.title).toBe('A')
  })

  it('parses JSON arrays and wrapped payloads', () => {
    expect(parseImportPayload('[{"title":"A","url":"https://a.example"}]')).toHaveLength(1)
    expect(parseImportPayload('{"items":[{"title":"B"}]}')).toHaveLength(1)
    expect(() => parseImportPayload('not json')).not.toThrow()
    expect(parseImportPayload('not json')).toEqual([])
  })

  it('dedupes tracking parameters and builds stable keys', () => {
    expect(dedupeUrl('https://A.example/path?utm_source=x&id=1#top')).toBe('https://a.example/path?id=1')
    const content = normalizeContentRow({
      title: '标题',
      url: 'https://a.example/1',
      platform: 'weibo',
      likes: '2万',
      keywords: '护肤,通勤',
    })
    if (!content) throw new Error('content missing')
    expect(content.likes).toBe(20_000)
    expect(rowKey(content)).toBe('url:https://a.example/1')
  })

  it('normalizes product rows with unknown values kept empty', () => {
    const item = normalizeProductRow({
      title: '针织衫',
      url: 'https://shop.example/1',
      price: '299',
      sales: '',
      elementTags: '针织,秋冬',
      colors: '#abc',
    })
    if (!item) throw new Error('product missing')
    expect(item.price).toBe(299)
    expect(item.sales).toBeNull()
    expect(item.elementTags).toEqual(['针织', '秋冬'])
  })

  it('strips html noise', () => {
    expect(htmlToText('<script>bad()</script><p>正文 &amp; 摘要</p>')).toBe('正文 & 摘要')
  })

  it('validates URL templates before saving', () => {
    expect(validateUrlTemplate('https://example.com/search?q={keyword}', '护肤')).toBeNull()
    expect(validateUrlTemplate('ftp://example.com')).toContain('http')
    expect(validateUrlTemplate('https://example.com/{keyword}')).toContain('关键词')
    expect(validateUrlTemplate('https://example.com/../etc', '')).toContain('..')
    expect(resolveUrlTemplate('https://example.com/search?q={keyword}', '护肤')).toBe('https://example.com/search?q=%E6%8A%A4%E8%82%A4')
  })
})
