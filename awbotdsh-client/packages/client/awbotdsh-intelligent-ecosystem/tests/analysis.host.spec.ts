import { describe, expect, it } from 'vitest'
import {
  analyzeAttributes,
  analyzeCategories,
  analyzeColors,
  analyzeCompetitors,
  analyzeCrossTabs,
  analyzeElements,
  analyzeHotWords,
  analyzeHotspots,
  analyzePriceBands,
  analyzePriceTrend,
  analyzeRankings,
  buildAnalysis,
  deriveKeywords,
  hotspotStage,
  priceBandOf,
} from '../src/analysis.ts'
import { normalizeProductRow } from '../src/collect.ts'
import { ruleReport } from '../src/report.ts'
import type { InsightContent, InsightDatabase, InsightProduct } from '../src/types.ts'

const now = Date.parse('2026-12-02T12:00:00.000Z')
const hoursAgo = (hours: number): string => new Date(now - hours * 3_600_000).toISOString()

function content (id: number, overrides: Partial<InsightContent> = {}): InsightContent {
  return {
    id,
    kind: 'content',
    sourceId: 1,
    runId: 1,
    subscriptionId: 0,
    purpose: 'hotspot',
    title: '护肤新品讨论',
    url: `https://example.com/${id}`,
    platform: 'xiaohongshu',
    author: '作者',
    summary: '',
    keywords: ['护肤'],
    tags: [],
    sentiment: 'positive',
    likes: 10,
    comments: 2,
    shares: 1,
    views: 100,
    publishedAt: hoursAgo(2),
    collectedAt: hoursAgo(2),
    ...overrides,
  }
}

function product (id: number, overrides: Partial<InsightProduct> = {}): InsightProduct {
  return {
    id,
    kind: 'product',
    sourceId: 2,
    runId: 2,
    subscriptionId: 0,
    purpose: 'trend-element',
    title: '商品',
    url: `https://shop.example.com/${id}`,
    platform: 'taobao',
    shop: '店铺',
    price: 120,
    sales: 1000,
    reviews: 200,
    imageUrl: '',
    elementTags: ['针织'],
    colors: ['#aabbcc', '#abc'],
    listedAt: hoursAgo(24),
    collectedAt: hoursAgo(1),
    ...overrides,
  }
}

describe('insight analysis', () => {
  it('derives keywords from hashtags, tags, and Chinese titles', () => {
    const keywords = deriveKeywords('秋冬 #护肤# 新品测评', ['通勤穿搭'])
    expect(keywords).toContain('护肤')
    expect(keywords).toContain('通勤穿搭')
    expect(keywords.length).toBeGreaterThan(0)
  })

  it('groups contents and ranks hotspots with stages', () => {
    const contents = [
      content(1, { keywords: ['早C晚A'], likes: 100 }),
      content(2, { keywords: ['早C晚A'], likes: 80, collectedAt: hoursAgo(30), publishedAt: hoursAgo(30) }),
      content(3, { keywords: ['敏感肌'], likes: 5, collectedAt: hoursAgo(40), publishedAt: hoursAgo(40) }),
    ]
    const hotspots = analyzeHotspots(contents, now, 7)
    expect(hotspots.length).toBe(2)
    expect(hotspots[0]?.name).toBe('早C晚A')
    expect(hotspots[0]?.contentCount).toBe(2)
    expect(hotspots[0]?.hotScore).toBeGreaterThanOrEqual(hotspots[1]?.hotScore ?? 0)
    expect(['emerging', 'rising', 'peak', 'declining', 'stable']).toContain(hotspots[0]?.stage)
  })

  it('classifies stages by growth and percentile', () => {
    expect(hotspotStage({ growthRate: 1, percentile: 0.1 })).toBe('emerging')
    expect(hotspotStage({ growthRate: -0.5, percentile: 0.5 })).toBe('declining')
    expect(hotspotStage({ growthRate: 0.1, percentile: 0.95 })).toBe('peak')
    expect(hotspotStage({ growthRate: 0.4, percentile: 0.5 })).toBe('rising')
    expect(hotspotStage({ growthRate: 0, percentile: 0.5 })).toBe('stable')
  })

  it('aggregates element and color metrics with normalized hex', () => {
    const products = [product(1), product(2, { elementTags: ['针织', '羊绒'] })]
    const elements = analyzeElements(products, now, 30)
    expect(elements[0]?.tag).toBe('针织')
    const analysis = buildAnalysis({
      version: 1,
      counters: { sources: 0, subscriptions: 0, runs: 0, contents: 0, products: 2, reports: 0, prospects: 0 },
      sources: [],
      subscriptions: [],
      runs: [],
      contents: [],
      products,
      reports: [],
      favorites: [],
      prospects: [],
    } satisfies InsightDatabase, 'trend', 30, now)
    expect(analysis.colors.map(color => color.hex)).toContain('#aabbcc')
    expect(analyzeColors([product(1, { colors: ['黑色'] })], now, 30)[0]?.hex).toBe('#000000')
    expect(analyzeElements([product(1, { elementTags: [] })], now, 30).length).toBeGreaterThan(0)
  })

  it('maps price bands and computes commercial metrics', () => {
    expect(priceBandOf(49)).toBe('0-50')
    expect(priceBandOf(120)).toBe('100-200')
    expect(priceBandOf(1500)).toBe('1000+')
    expect(priceBandOf(null)).toBe('未标价')
    const bands = analyzePriceBands([product(1), product(2, { price: 800 })], now)
    const mid = bands.find(band => band.band === '100-200')
    expect(mid?.count).toBe(1)
    expect(mid?.avgPrice).toBe(120)
  })

  it('builds alignment points for the quadrant', () => {
    const contents = [content(1, { keywords: ['针织'], tags: ['针织'] })]
    const products = [product(1, { elementTags: ['针织'] })]
    const elements = analyzeElements(products, now, 30)
    const analysis = buildAnalysis({
      version: 1,
      counters: { sources: 0, subscriptions: 0, runs: 0, contents: 1, products: 1, reports: 0, prospects: 0 },
      sources: [],
      subscriptions: [],
      runs: [],
      contents,
      products,
      reports: [],
      favorites: [],
      prospects: [],
    } satisfies InsightDatabase, 'trend', 30, now)
    expect(analysis.quadrant[0]?.concept).toBe(elements[0]?.tag)
    expect(analysis.quadrant[0]?.contentCount).toBe(1)
  })
})

describe('fashion trend upgrade metrics', () => {
  const jan = '2026-10-05T00:00:00.000Z'
  const feb = '2026-11-05T00:00:00.000Z'
  const products: InsightProduct[] = [
    product(1, { title: '法式碎花连衣裙', category: '连衣裙', brand: '品牌甲', shop: '店铺甲', style: '法式', fabric: '雪纺', silhouette: 'A字', pattern: '碎花', craft: '抽褶', length: '长款', price: 199, sales: 500, reviews: 80, colors: ['#ff0000'], listedAt: jan, collectedAt: hoursAgo(1) }),
    product(2, { title: '法式雪纺连衣裙', category: '连衣裙', brand: '品牌甲', shop: '店铺甲', style: '法式', fabric: '雪纺', silhouette: 'A字', pattern: '纯色', craft: '抽褶', length: '中长款', price: 299, sales: 300, reviews: 40, colors: ['#00ff00'], listedAt: feb, collectedAt: hoursAgo(1) }),
    product(3, { title: '通勤针织外套', category: '外套', brand: '品牌乙', shop: '店铺乙', style: '通勤', fabric: '针织', silhouette: '直筒', pattern: '纯色', craft: '拼接', length: '常规', price: 499, sales: 200, reviews: 20, colors: ['#0000ff'], listedAt: feb, collectedAt: hoursAgo(1) }),
  ]

  it('parses the new product fields from Chinese and English aliases', () => {
    const row = normalizeProductRow({
      '标题': '测试连衣裙',
      '链接': 'https://shop.example.com/1',
      '平台': 'taobao',
      '店铺': '店铺甲',
      '价格': '¥199',
      '销量': '1.2万',
      '品类': '连衣裙',
      '品牌': '品牌甲',
      '风格': '法式',
      '面料': '雪纺',
      '廓形': 'A字',
      '图案': '碎花',
      '工艺': '抽褶',
      '衣长': '长款',
      '尺码': 'S, M, L',
      '销售额': '39800',
      '收藏': '120',
      '评分': '4.8分',
    })
    expect(row).toMatchObject({
      category: '连衣裙',
      brand: '品牌甲',
      style: '法式',
      fabric: '雪纺',
      silhouette: 'A字',
      pattern: '碎花',
      craft: '抽褶',
      length: '长款',
      sizes: ['S', 'M', 'L'],
      salesAmount: 39800,
      favorites: 120,
      rating: 4.8,
    })
    const english = normalizeProductRow({
      title: 'Test dress',
      url: 'https://shop.example.com/2',
      platform: 'taobao',
      category: 'dress',
      brand: 'BrandA',
      fabric: 'chiffon',
      silhouette: 'A-line',
      pattern: 'floral',
      craft: 'gathered',
      length: 'long',
      sizes: ['S', 'M'],
      salesAmount: 1234.5,
      favorites: 9,
      rating: 4.6,
    })
    expect(english).toMatchObject({ category: 'dress', brand: 'BrandA', fabric: 'chiffon', silhouette: 'A-line', pattern: 'floral', craft: 'gathered', length: 'long', sizes: ['S', 'M'], salesAmount: 1234.5, favorites: 9, rating: 4.6 })
  })

  it('computes category structure with share, averages and hot score', () => {
    const rows = analyzeCategories(products, now)
    expect(rows.map(row => row.category)).toEqual(['连衣裙', '外套'])
    const dress = rows[0]
    expect(dress?.count).toBe(2)
    expect(dress?.share).toBeCloseTo(66.7, 1)
    expect(dress?.avgPrice).toBe(249)
    expect(dress?.avgSales).toBe(400)
    expect(dress?.hotScore).toBeGreaterThan(0)
    const coat = rows[1]
    expect(coat?.count).toBe(1)
    expect(coat?.avgPrice).toBe(499)
    expect(coat?.avgSales).toBe(200)
  })

  it('computes attribute distributions per dimension and skips missing ones', () => {
    const rows = analyzeAttributes(products)
    const fabrics = rows.filter(row => row.dimension === 'fabric')
    expect(fabrics.map(row => row.value)).toEqual(['雪纺', '针织'])
    expect(fabrics[0]?.count).toBe(2)
    expect(fabrics[0]?.share).toBeCloseTo(66.7, 1)
    expect(rows.some(row => row.dimension === 'brand' && row.value === '品牌甲' && row.count === 2)).toBe(true)
    expect(rows.map(row => String(row.dimension))).not.toContain('category')
    // 只有缺失某维度时跳过该维度：全部没有构造字段时不产出行。
    expect(analyzeAttributes([product(9, {})])).toEqual([])
  })

  it('builds cross tabs for category × color and category × price band', () => {
    const tabs = analyzeCrossTabs(products)
    expect(tabs.map(tab => tab.id)).toEqual(['category-color', 'category-price', 'brand-price'])
    const colorTab = tabs[0]
    expect(colorTab?.rows).toEqual(expect.arrayContaining(['连衣裙', '外套']))
    const dressesRed = colorTab?.cells.find(cell => cell.row === '连衣裙' && cell.col === '#ff0000')
    expect(dressesRed).toMatchObject({ count: 1, avgPrice: 199, avgSales: 500 })
  })

  it('builds a monthly price trend sorted by period', () => {
    const points = analyzePriceTrend(products)
    expect(points.map(point => point.period)).toEqual(['2026-10', '2026-11'])
    expect(points[0]).toMatchObject({ period: '2026-10', count: 1, avgPrice: 199, avgSales: 500 })
    expect(points[1]).toMatchObject({ period: '2026-11', count: 2, avgPrice: 399, avgSales: 250 })
  })

  it('extracts hot words from titles and element tags', () => {
    const words = analyzeHotWords(products)
    expect(words.some(word => word.word === '法式' && word.count === 2)).toBe(true)
    expect(words[0]?.count).toBeGreaterThanOrEqual(words[words.length - 1]?.count ?? 0)
  })

  it('aggregates shops and ranks products by commercial hot score', () => {
    const competitors = analyzeCompetitors(products, now)
    // 店铺乙的新品占比 100% 推高它的热分，排在店铺甲前面；店铺甲总量更大但有一款非新品。
    expect(competitors.map(row => row.shop)).toEqual(['店铺乙', '店铺甲'])
    const first = competitors.find(row => row.shop === '店铺甲')
    expect(first).toMatchObject({ shop: '店铺甲', count: 2, totalSales: 800, avgPrice: 249 })
    expect(competitors[0]!.hotScore).toBeGreaterThanOrEqual(first!.hotScore)
    const rankings = analyzeRankings(products, now)
    expect(rankings[0]?.shop).toBe('店铺甲')
    expect(rankings.map(row => row.id)).toContain(3)
    expect(rankings[0]!.hotScore).toBeGreaterThanOrEqual(rankings[rankings.length - 1]!.hotScore)
  })

  it('fills trend fields in buildAnalysis and leaves hotspot lists empty', () => {
    const db = {
      version: 1,
      counters: { sources: 0, subscriptions: 0, runs: 0, contents: 0, products: 3, reports: 0, prospects: 0 },
      sources: [], subscriptions: [], runs: [], contents: [], products, reports: [], favorites: [], prospects: [],
    } satisfies InsightDatabase
    const trend = buildAnalysis(db, 'trend', 30, now)
    expect(trend.categories).toHaveLength(2)
    expect(trend.attributes.length).toBeGreaterThan(0)
    expect(trend.crossTabs.length).toBeGreaterThan(0)
    expect(trend.priceTrend).toHaveLength(2)
    expect(trend.hotWords.length).toBeGreaterThan(0)
    expect(trend.competitors).toHaveLength(2)
    expect(trend.rankings).toHaveLength(3)
    const hotspot = buildAnalysis(db, 'hotspot', 7, now)
    expect(hotspot.categories).toEqual([])
    expect(hotspot.attributes).toEqual([])
    expect(hotspot.crossTabs).toEqual([])
    expect(hotspot.priceTrend).toEqual([])
    expect(hotspot.hotWords).toEqual([])
    expect(hotspot.competitors).toEqual([])
    expect(hotspot.rankings).toEqual([])
  })

  it('renders the upgraded trend sections in the rule report', () => {
    const db = {
      version: 1,
      counters: { sources: 0, subscriptions: 0, runs: 0, contents: 0, products: 3, reports: 0, prospects: 0 },
      sources: [], subscriptions: [], runs: [], contents: [], products, reports: [], favorites: [], prospects: [],
    } satisfies InsightDatabase
    const text = ruleReport(buildAnalysis(db, 'trend', 30, now))
    expect(text).toContain('### 品类结构')
    expect(text).toContain('| 连衣裙 | 2 | 66.7%')
    expect(text).toContain('### 属性分布')
    expect(text).toContain('### 交叉分析')
    expect(text).toContain('### 价格趋势')
    expect(text).toContain('### 热词')
    expect(text).toContain('### 店铺 / 品牌对比')
    expect(text).toContain('### 爆款榜')
  })
})
