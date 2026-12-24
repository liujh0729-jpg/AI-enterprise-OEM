import { describe, expect, it } from 'vitest'
import { compareOffers, priceTrend } from '../src/asset/commerce-compare.ts'
import { mapCatalyst } from '../src/asset/theme-mapping.ts'
import { funnelMetrics, roiBreakdown, sentimentAlert } from '../src/awb-marketing/kpi.ts'
import { assetAction } from '../src/asset-analysis/routes.ts'

describe('commerce compare', () => {
  const offers = [
    { platform: '京东', price: 5999, shipping: 0, shopRating: 4.8, positiveRate: 0.97, reviewCount: 2000, shopType: 'official' as const, deliveryScore: 5, afterSaleScore: 4.5, serviceScore: 4.5 },
    { platform: '拼多多', price: 5499, shipping: 8, shopRating: 4.2, positiveRate: 0.9, reviewCount: 50, shopType: 'normal' as const },
    { platform: '天猫', price: 5799, shipping: 0, shopRating: 4.6, positiveRate: 0.95, reviewCount: 800, shopType: 'brand' as const },
  ]

  it('scores and ranks offers with the four weighted dimensions', () => {
    const result = compareOffers(offers)
    expect(result.rows).toHaveLength(3)
    expect(result.best?.platform).toBe('京东')
    // 最高总价 5999 − 最低总价 5499+8 = 492
    expect(result.savings).toBeCloseTo(492)
    const pdd = result.rows.find(row => row.platform === '拼多多')
    expect(pdd?.warnings.some(warning => warning.includes('评价数偏少'))).toBe(true)
    expect(result.rows.every(row => row.priceScore <= 100 && row.total >= 0 && row.total <= 100)).toBe(true)
    // 最便宜的平台价格分满分。
    expect(pdd?.priceScore).toBe(100)
  })

  it('handles empty and invalid offers', () => {
    expect(compareOffers([]).notes.length).toBeGreaterThan(0)
    expect(compareOffers([{ platform: 'x', price: -1 }]).best).toBeNull()
    // 大数组求极值不能因展开参数栈溢出。
    const offer = { platform: 'P', price: 100 }
    const many = compareOffers(Array.from({ length: 150000 }, () => offer))
    expect(many.rows).toHaveLength(150000)
    expect(many.best).not.toBeNull()
    expect(many.savings).toBe(0)
  })

  it('reads price trend', () => {
    expect(priceTrend([100, 90]).trend).toBe('下跌')
    expect(priceTrend([100, 110]).trend).toBe('上涨')
    expect(priceTrend([100, 101]).trend).toBe('平稳')
    expect(priceTrend([100]).trend).toBe('数据不足')
  })
})

describe('theme mapping', () => {
  it('infers kind, entities and conservative logic', () => {
    const result = mapCatalyst({ text: '网传中东冲突升级，国际油价盘中拉升 5%' })
    expect(result.kind).toBe('地缘')
    expect(result.entities.sectors).toContain('油气')
    expect(result.entities.amounts).toContain('5%')
    // 传闻 → 题材炒作，即便有证据也要标注。
    expect(result.logic).toBe('题材炒作')
    expect(result.chain.map(level => level.level)).toEqual(['直接影响', '二阶传导', 'A股映射'])
    expect(result.filters.excludesSt).toBe(true)
  })

  it('marks hard logic only with evidence and no rumor wording', () => {
    expect(mapCatalyst({ text: '工信部发布支持固态电池量产政策', evidence: [{ source: '官网', summary: '文件原文' }] }).logic).toBe('硬逻辑')
    expect(mapCatalyst({ text: '某行业涨价', evidence: [] }).logic).toBe('待确认')
    expect(mapCatalyst({ text: '' }).chain[0]?.points[0]).toContain('需要补充资料')
  })
})

describe('marketing kpi', () => {
  it('computes funnel metrics and leaves missing denominators null', () => {
    const metrics = funnelMetrics({ spend: 1000, impressions: 100000, clicks: 4000, orders: 200, revenue: 20000, newCustomers: 50, repeatOrders: 40, cohortStart: 100, cohortRetained: 60 })
    expect(metrics.cac).toBe(20)
    expect(metrics.ctr).toBeCloseTo(0.04)
    expect(metrics.cvr).toBeCloseTo(0.05)
    expect(metrics.aov).toBe(100)
    expect(metrics.roas).toBe(20)
    expect(metrics.repeatRate).toBeCloseTo(0.2)
    expect(metrics.retention).toBeCloseTo(0.6)
    expect(funnelMetrics({ spend: 0, revenue: 10 }).cac).toBeNull()
    expect(funnelMetrics({ spend: 0, revenue: 10 }).notes.length).toBeGreaterThan(0)
  })

  it('breaks ROI down by dimension and sorts', () => {
    const rows = roiBreakdown([
      { dimension: '华东', spend: 100, revenue: 150 },
      { dimension: '华北', spend: 100, revenue: 400 },
      { dimension: '华南', spend: 0, revenue: 50 },
    ])
    expect(rows[0]?.dimension).toBe('华北')
    expect(rows[0]?.roi).toBeCloseTo(3)
    expect(rows[rows.length - 1]?.dimension).toBe('华南')
    expect(rows[0]?.revenueShare).toBeCloseTo(400 / 600)
  })

  it('alerts only above the threshold with enough samples', () => {
    const few = Array.from({ length: 3 }, () => ({ text: '差评', score: -0.9 }))
    expect(sentimentAlert(few).triggered).toBe(false)
    const many = Array.from({ length: 12 }, (_, index) => ({ text: '差评', score: index < 6 ? -0.9 : 0.5 }))
    const result = sentimentAlert(many)
    expect(result.negative).toBe(6)
    expect(result.triggered).toBe(true)
    expect(sentimentAlert(many, { negativeThreshold: 0.9 }).triggered).toBe(false)
  })
})

describe('commerce and catalyst actions through the asset route', () => {
  it('dispatches compare, trend and catalyst actions', () => {
    const compare = assetAction('commerce/compare', { offers: [{ platform: 'A', price: 100 }, { platform: 'B', price: 90 }] }) as { best: { platform: string } | null }
    expect(compare.best?.platform).toBe('B')
    expect((assetAction('commerce/price-trend', { prices: [100, 80] }) as { trend: string }).trend).toBe('下跌')
    const catalyst = assetAction('catalyst/map', { text: '芯片出口管制收紧', evidence: [{ source: '官方', summary: '公告' }] }) as { entities: { sectors: string[] }; logic: string }
    expect(catalyst.entities.sectors).toContain('半导体')
    expect(catalyst.logic).toBe('硬逻辑')
  })
})
