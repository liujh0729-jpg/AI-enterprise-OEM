// Node-host suite for the rule-based and model-backed report builders: src/report.ts.
import { describe, expect, it } from 'vitest'
import { analysisMarkdown, generateReport, ruleReport } from '../src/report.ts'
import type { InsightAnalysis } from '../src/types.ts'
import type { LlmRunner } from '../src/llm.ts'

function analysis (overrides: Partial<InsightAnalysis> = {}): InsightAnalysis {
  return {
    scope: 'trend',
    days: 30,
    generatedAt: '2026-12-02T12:00:00.000Z',
    contents: 0,
    products: 0,
    hotspots: [],
    elements: [],
    colors: [],
    priceBands: [],
    quadrant: [],
    categories: [],
    attributes: [],
    crossTabs: [],
    priceTrend: [],
    hotWords: [],
    competitors: [],
    rankings: [],
    platformDistribution: [],
    stageDistribution: [],
    newContent24h: 0,
    avgPrice: 0,
    topProducts: [],
    ...overrides,
  }
}

function llm (reply: string | Error): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: async () => {
      if (reply instanceof Error) throw reply
      return reply
    },
    json: async () => ({}),
  }
}

describe('ruleReport', () => {
  it('renders an empty hotspot window with an actionable hint', () => {
    const text = ruleReport(analysis({ scope: 'hotspot', days: 7 }))
    expect(text).toContain('热点快报')
    expect(text).toContain('当前窗口没有可分析的内容')
    expect(text).not.toContain('选题建议')
  })

  it('renders hotspot tables, sprint opportunities and topic suggestions', () => {
    const hotspot = {
      name: '早C晚A',
      keywords: ['早C晚A', '护肤'],
      platforms: ['xiaohongshu', 'weibo'],
      contentCount: 4,
      interaction: 1200,
      growthRate: 0.9,
      crossPlatform: 2,
      hotScore: 88,
      stage: 'emerging' as const,
      firstPublishAt: '',
      sentiment: {},
      members: [],
    }
    const text = ruleReport(analysis({ scope: 'hotspot', hotspots: [hotspot], newContent24h: 2 }))
    expect(text).toContain('| 早C晚A | emerging | 88 | 90% | 2 | 4 |')
    expect(text).toContain('萌芽机会')
    expect(text).toContain('抢先解读')
  })

  it('renders trend sections and explains missing element/colour data', () => {
    const empty = ruleReport(analysis())
    expect(empty).toContain('暂无元素标签数据')
    expect(empty).toContain('暂无颜色数据')
    expect(empty).toContain('平均价格 —')
    const filled = ruleReport(analysis({
      products: 2,
      avgPrice: 99.5,
      elements: [{ tag: '针织', count: 2, growthRate: 0.5 }],
      colors: [{ hex: '#aabbcc', count: 2, share: 100, growthRate: -0.2 }],
      priceBands: [{
        band: '50-100', min: 50, max: 100, count: 2, share: 100,
        avgPrice: 80, avgSales: 10, newRatio: 50, hotScore: 7,
      }],
      quadrant: [{ concept: '针织', interaction: 10, commercial: 20, contentCount: 1, productCount: 2 }],
    }))
    expect(filled).toContain('| 针织 | 2 | 50% |')
    expect(filled).toContain('- #aabbcc：占比 100%，增速 -20%')
    expect(filled).toContain('| 50-100 | 2 | 100%')
    expect(filled).toContain('红蓝海四象限')
  })

  it('is what analysisMarkdown returns', () => {
    expect(analysisMarkdown(analysis())).toBe(ruleReport(analysis()))
  })
})

describe('generateReport', () => {
  const at = new Date('2026-12-02T12:00:00.000Z')

  it('uses the model reply when the host model works', async () => {
    const result = await generateReport({ analysis: analysis({ scope: 'hotspot' }), llm: llm('  模型解读  '), generatedAt: at })
    expect(result).toMatchObject({ model: 'host', degraded: false, title: '热点快报 · 2026-12-02' })
    expect(result.content.startsWith('模型解读')).toBe(true)
    expect(result.content).toContain('仅供内部研判')
  })

  it('degrades to the rule report with the failure reason', async () => {
    const result = await generateReport({ analysis: analysis(), llm: llm(new Error('模型不可用')), generatedAt: at })
    expect(result).toMatchObject({ model: 'rules', degraded: true, title: '趋势报告 · 2026-12-02' })
    expect(result.content).toContain('AI 解读不可用（模型不可用）')
  })

  it('rethrows instead of degrading when the caller aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(generateReport({
      analysis: analysis(),
      llm: llm(new Error('aborted')),
      generatedAt: at,
      signal: controller.signal,
    })).rejects.toThrow('aborted')
  })
})
