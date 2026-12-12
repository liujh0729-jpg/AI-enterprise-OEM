import { describe, expect, it } from 'vitest'
import {
  classifyIntent,
  clusterKeywords,
  parseSeoPage,
  seoHealthScore,
  seoIssuesOf,
  validateJsonLd,
  buildJsonLd,
} from '../../src/awb-marketing/seo.ts'

describe('SEO parsing and analysis', () => {
  it('extracts page fields from HTML', () => {
    const html = '<html><head><title>产品页</title>'
      + '<meta name="description" content="描述">'
      + '<link rel="canonical" href="https://example.com/a">'
      + '<meta name="robots" content="index"></head><body>'
      + '<h1>主标题</h1><h1>第二个</h1>'
      + '<p>一些正文内容 用于统计字数</p>'
      + '<img src="x.png"><img src="y.png" alt="y">'
      + '<a href="/b">内链</a><a href="https://other.com/">外链</a>'
      + '<script>var a=1</script><script async src="a.js"></script>'
      + '<script type="application/ld+json">{}</script>'
      + '</body></html>'
    const page = parseSeoPage('https://example.com/a', 200, 'text/html', html, 120)
    expect(page.fetchStatus).toBe('OK')
    expect(page.title).toBe('产品页')
    expect(page.metaDescription).toBe('描述')
    expect(page.canonical).toBe('https://example.com/a')
    expect(page.h1).toEqual(['主标题', '第二个'])
    expect(page.imageCount).toBe(2)
    expect(page.imagesMissingAlt).toBe(1)
    expect(page.externalLinks).toBe(1)
    expect(page.internalLinks).toBe(1)
    expect(page.hasJsonLd).toBe(true)
    expect(page.blockingScripts).toBe(2)
  })

  it('marks non-html, blocked and errored fetches honestly', () => {
    expect(parseSeoPage('https://x/', 200, 'application/json', '{}', 5).fetchStatus).toBe('NON_HTML')
    expect(parseSeoPage('https://x/', 403, 'text/html', '<html></html>', 5).fetchStatus).toBe('BLOCKED')
    expect(parseSeoPage('https://x/', 0, '', '', 5).fetchStatus).toBe('ERROR')
  })

  it('derives issues and a health score', () => {
    const page = parseSeoPage('https://example.com/', 200, 'text/html', '<html><head></head><body></body></html>', 10)
    const issues = seoIssuesOf(page, new Map())
    const types = issues.map(issue => issue.type)
    expect(types).toContain('TITLE_MISSING')
    expect(types).toContain('H1_MISSING')
    expect(seoHealthScore(issues.map(issue => ({ severity: issue.severity })))).toBeLessThan(100)
    expect(seoHealthScore([])).toBe(100)
  })

  it('classifies intent and clusters keywords', () => {
    expect(classifyIntent('怎么选代运营')).toBe('informational')
    expect(classifyIntent('代运营价格')).toBe('transactional')
    const clusters = clusterKeywords([
      { keyword: 'a', intent: 'informational' },
      { keyword: 'b', intent: 'informational' },
      { keyword: 'c', intent: 'transactional' },
    ])
    expect(clusters.find(cluster => cluster.intent === 'informational')?.keywords).toHaveLength(2)
  })

  it('builds and validates JSON-LD', () => {
    const jsonLd = buildJsonLd('ARTICLE', { name: '文章', url: 'https://example.com/a' })
    expect(validateJsonLd(jsonLd).valid).toBe(true)
    expect(validateJsonLd('not json').valid).toBe(false)
    expect(validateJsonLd('{"@context":"https://schema.org"}').issues).toContain('缺少 @type')
  })
})
