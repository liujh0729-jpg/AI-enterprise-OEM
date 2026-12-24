import { describe, expect, it } from 'vitest'
import { screenStock, screenStocks } from '../src/asset/screening.ts'
import { rateImportance, scoreSentiment, sectorsOf, sentimentLabel } from '../src/asset/news-signal.ts'
import { businessQueries, marketSizing } from '../src/asset/market-sizing.ts'
import { linearTrend } from '../src/asset/math.ts'
import { assetAction } from '../src/asset-analysis/routes.ts'

const rising = Array.from({ length: 80 }, (_, index) => 10 + index * 0.2)

describe('screening strategies', () => {
  it('scores valuation, dividend and growth when data is present', () => {
    const signals = screenStock({ close: rising, volume: Array.from({ length: 40 }, () => 100), pe: 8, pb: 1, roe: 20, dividendYield: 4, dividendYears: 5, revenueGrowth: 30, profitGrowth: 35, grossMargin: 40 })
    const byKey = Object.fromEntries(signals.map(signal => [signal.strategy, signal]))
    expect(byKey.valuation?.passed).toBe(true)
    expect(byKey.dividend?.passed).toBe(true)
    expect(byKey.growth?.passed).toBe(true)
    expect(byKey.roe?.passed).toBe(true)
    expect(byKey.trend?.passed).toBe(true)
    expect(signals.every(signal => signal.score >= 0 && signal.score <= 100)).toBe(true)
  })

  it('marks missing data as not passed with a reason', () => {
    const signals = screenStock({ close: [10, 11] })
    const boll = signals.find(signal => signal.strategy === 'bollinger')
    expect(boll?.passed).toBe(false)
    expect(String(boll?.evidence.reason)).toContain('数据不足')
  })

  it('filters and sorts a stock list', () => {
    const rows = screenStocks([
      { code: 'A', name: '甲', close: rising, pe: 8, roe: 20 },
      { code: 'B', name: '乙', close: rising },
    ])
    expect(rows[0]?.code).toBe('A')
    expect(screenStocks([{ code: 'B', close: [1] }], 'and')[0]).toBeUndefined()
    expect(screenStocks([{ code: 'B', close: rising }], 'or')).toHaveLength(1)
  })
})

describe('news signals', () => {
  it('scores positive and negative headlines symmetrically', () => {
    const good = scoreSentiment('公司中标重大项目，业绩大幅增长')
    const bad = scoreSentiment('公司爆雷，巨额亏损，股价暴跌')
    expect(good).toBeGreaterThan(0)
    expect(bad).toBeLessThan(0)
    expect(scoreSentiment('')).toBe(0)
    expect(sentimentLabel(good)).toMatch(/利好/)
    expect(sentimentLabel(bad)).toMatch(/利空/)
    expect(sentimentLabel(0)).toBe('中性')
  })

  it('does not double count sub-words', () => {
    // 「立案调查」命中强词后被遮蔽：「立案」「调查」不再各自重复计分，
    // 因此强于只含普通词「调查」单独出现的文本。
    expect(scoreSentiment('立案调查')).toBeLessThan(scoreSentiment('调查'))
  })

  it('rates importance with authority and caps uncertain or roundup items', () => {
    expect(rateImportance({ title: '央行宣布降准', level: 'A' })).toBeGreaterThan(rateImportance({ title: '某公司公告', level: 'C' }))
    expect(rateImportance({ title: '传闻，尚未回应', level: 'A' })).toBeLessThanOrEqual(5)
    expect(rateImportance({ title: '今日收评', level: 'A' })).toBeLessThanOrEqual(6)
  })

  it('maps sectors by keywords', () => {
    expect(sectorsOf('半导体芯片大涨')).toContain('半导体')
    expect(sectorsOf('无关内容')).toEqual([])
  })
})

describe('market sizing and business queries', () => {
  it('sizes TAM/SAM/SOM with evidence confidence', () => {
    const result = marketSizing({ tam: 1000, samShare: 0.4, somShare: 0.25, customers: 100, annualSpend: 2, penetration: 0.5, evidence: ['A', 'B'] })
    expect(result.sam).toBe(400)
    expect(result.som).toBe(100)
    expect(result.bottomUp).toBe(100)
    // 置信度保留两位小数：(1 + 0.75) / 2 = 0.875 → 0.88
    expect(result.confidence).toBe(0.88)
    // 自下而上（100）与 TAM（1000）差 10 倍，必须提示口径不一致。
    expect(result.notes.some(note => note.includes('差异超过 3 倍'))).toBe(true)
  })

  it('flags missing inputs and inconsistent ratios', () => {
    const empty = marketSizing({})
    expect(empty.notes.length).toBeGreaterThan(0)
    const mismatch = marketSizing({ tam: 100, samShare: 0.1, somShare: 0.5, customers: 1000, annualSpend: 10 })
    expect(mismatch.notes.some(note => note.includes('差异超过 3 倍'))).toBe(true)
    expect(mismatch.notes.some(note => note.includes('SOM 比例不应大于 SAM'))).toBe(true)
  })

    it('builds business search queries without calling any platform', () => {
    expect(businessQueries('').length).toBe(0)
    const all = businessQueries('某公司', 'all')
    expect(all.map(item => item.type)).toContain('risk')
    expect(all.every(item => item.query.includes('某公司'))).toBe(true)
    expect(businessQueries('某公司', 'basic')).toHaveLength(2)
    // 原型链上的键不是合法查询类型，必须报可读错误而不是取到原型值再崩。
    expect(() => businessQueries('某公司', 'toString' as never)).toThrow(/未知的商业查询类型/)
    expect(() => businessQueries('某公司', 'constructor' as never)).toThrow(/未知的商业查询类型/)
  })

  it('ignores prototype keys in evidence grades', () => {
    const result = marketSizing({ tam: 100, evidence: ['A', 'toString' as never] })
    expect(result.evidence).toHaveLength(1)
    expect(result.confidence).toBe(1)
  })
})

describe('market signal actions through the asset route', () => {
  it('dispatches screening, news and sizing actions', () => {
    const screen = assetAction('screen/stock', { close: rising, pe: 8 }) as { signals: unknown[] }
    expect(screen.signals.length).toBeGreaterThan(0)
    expect((assetAction('screen/list', { stocks: [{ code: 'A', close: rising }] }) as { rows: unknown[] }).rows).toHaveLength(1)
    const news = assetAction('news/score', { title: '央行降准利好市场' }) as { score: number; label: string; importance: number; sectors: string[] }
    expect(news.score).toBeGreaterThan(0)
    expect(news.importance).toBeGreaterThanOrEqual(1)
    expect(news.sectors).toContain('金融')
    expect((assetAction('market/sizing', { tam: 100, samShare: 50 }) as { sam: number }).sam).toBe(50)
    expect((assetAction('business/queries', { name: '某公司', type: 'all' }) as { queries: unknown[] }).queries.length).toBeGreaterThan(0)
    expect(() => assetAction('business/queries', { name: '某公司', type: 'constructor' })).toThrow(/未知的商业查询类型/)
    expect(() => assetAction('market/sizing', { tam: 'abc' })).toThrow(/有限数值/)
  })
})

describe('linear trend', () => {
  it('fits a line and reports R²', () => {
    expect(linearTrend([1])).toBeNull()
    const fit = linearTrend([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(fit?.slope).toBeCloseTo(1)
    expect(fit?.r2).toBeCloseTo(1)
    expect(linearTrend(Array.from({ length: 10 }, () => 5))?.r2).toBe(0)
  })
})
