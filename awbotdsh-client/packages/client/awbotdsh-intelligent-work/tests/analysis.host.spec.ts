import { describe, expect, it } from 'vitest'
import {
  analyzeColors,
  analyzeElements,
  analyzeHotspots,
  analyzePriceBands,
  buildAnalysis,
  deriveKeywords,
  hotspotStage,
  priceBandOf,
} from '../src/analysis.ts'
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
