import { describe, expect, it } from 'vitest'
import {
  assessOpportunity,
  calculateDcf,
  discountRateOf,
  grahamNumber,
  growthRatesOf,
  ncav,
  percentileOf,
  scenarioAnalysis,
  valuationAnalysis,
} from '../src/asset/valuation.ts'
import { moatScore, redFlagCheck } from '../src/asset/quality.ts'
import { fuseDimensions, signalOf } from '../src/asset/signal-fusion.ts'
import { assetAction } from '../src/asset-analysis/routes.ts'

const dcfInput = {
  currentFcf: 10,
  growthRates: growthRatesOf(0.15),
  terminalGrowth: 0.03,
  discountRate: 0.1,
  netDebt: 5,
  sharesOutstanding: 10,
}

describe('valuation', () => {
  it('adjusts the discount rate by risk factors', () => {
    const base = discountRateOf(0.105, [])
    expect(base.rate).toBeCloseTo(0.105)
    const adjusted = discountRateOf(0.105, ['high_leverage', 'cyclical', 'unknown'])
    expect(adjusted.rate).toBeCloseTo(0.135)
    expect(adjusted.items).toHaveLength(2)
    // 原型链上的键不能被当成风险因素。
    const polluted = discountRateOf(0.105, ['toString', 'constructor'])
    expect(polluted.items).toHaveLength(0)
    expect(polluted.rate).toBeCloseTo(0.105)
  })

  it('decays growth after year five', () => {
    const rates = growthRatesOf(0.2, 0.2, 10)
    expect(rates.slice(0, 5).every(rate => rate === 0.2)).toBe(true)
    expect(rates[5]).toBeCloseTo(0.16)
    expect(rates).toHaveLength(10)
  })

  it('computes DCF and rejects impossible inputs', () => {
    const result = calculateDcf(dcfInput)
    expect(result.intrinsicValuePerShare).toBeGreaterThan(0)
    expect(result.pvTerminal).toBeGreaterThan(0)
    expect(result.projections).toHaveLength(10)
    expect(() => calculateDcf({ ...dcfInput, currentFcf: 0 })).toThrow(/自由现金流/)
    expect(() => calculateDcf({ ...dcfInput, terminalGrowth: 0.2 })).toThrow(/永续增速/)
    // 缺总股本时不能把总股权价值当成每股价值。
    const noShares = calculateDcf({
      currentFcf: 10,
      growthRates: growthRatesOf(0.15),
      terminalGrowth: 0.03,
      discountRate: 0.1,
      netDebt: 5,
    })
    expect(noShares.intrinsicValuePerShare).toBeNull()
    expect(noShares.sharesOutstanding).toBeNull()
    expect(noShares.equityValue).toBeGreaterThan(0)
    const scenariosWithoutShares = scenarioAnalysis({
      currentFcf: 10,
      growthRates: growthRatesOf(0.15),
      terminalGrowth: 0.03,
      discountRate: 0.1,
      baseGrowth: 0.15,
      currentPrice: 10,
    })
    expect(scenariosWithoutShares.neutral?.intrinsicValue).toBeNull()
    expect(scenariosWithoutShares.neutral?.safetyMargin).toBeNull()
  })

  it('assesses margin of safety against the moat tier', () => {
    const strong = assessOpportunity(100, 50, 'strong')
    expect(strong.safetyMargin).toBeCloseTo(0.5)
    expect(strong.qualifies).toBe(true)
    const weak = assessOpportunity(100, 95, 'weak')
    expect(weak.qualifies).toBe(false)
    expect(weak.note).toContain('等待更好价格')
  })

  it('runs three scenarios deterministically', () => {
    const scenarios = scenarioAnalysis({ ...dcfInput, baseGrowth: 0.15, currentPrice: 10 })
    expect(Object.keys(scenarios)).toEqual(['optimistic', 'neutral', 'pessimistic'])
    expect(scenarios.optimistic?.intrinsicValue).toBeGreaterThan(scenarios.pessimistic?.intrinsicValue ?? 0)
  })

  it('computes Graham number, NCAV and percentiles', () => {
    expect(grahamNumber(2, 10)).toBeCloseTo(Math.sqrt(450))
    expect(grahamNumber(-1, 10)).toBe(0)
    expect(ncav(100, 40)).toBe(60)
    expect(percentileOf([], 5)).toBe(50)
    expect(percentileOf([1, 2, 3, 4, 5], 5)).toBe(90)
  })

  it('combines valuation signals with state', () => {
    const result = valuationAnalysis({
      pe: 8, pb: 1, price: 20, eps: 2, bvps: 10, fcf: 5, growthRate: 0.1,
      peHistory: [20, 25, 30, 18, 22, 28], pbHistory: [3, 3.5, 4, 2.8, 3.2, 3.6],
    })
    expect(result.signal).toBe('低估')
    expect(result.grahamNumber).toBeGreaterThan(0)
    expect(result.marginOfSafety).not.toBe(0)
    expect(valuationAnalysis({}).state).toBe('无法判断')
    // 没有总股本时 DCF 每股价值不可计算，不能用总股权价值冒充。
    expect(valuationAnalysis({ pe: 8, pb: 1, fcf: 5, growthRate: 0.1 }).dcfValue).toBeNull()
    expect(valuationAnalysis({ pe: 8, pb: 1, fcf: 5, growthRate: 0.1, sharesOutstanding: 100 }).dcfValue).toBeGreaterThan(0)
    // 历史分位不是数组时按缺省处理，不能直接 .filter 崩掉。
    expect(valuationAnalysis({ pe: 8, pb: 1, peHistory: 'oops' as never }).pePercentile).toBe(50)
  })
})

describe('quality checks', () => {
  it('flags cash-flow divergence, receivables and inventory', () => {
    const result = redFlagCheck({
      revenueCurrent: 110, revenuePrior: 100,
      netIncomeCurrent: 30, netIncomePrior: 20,
      operatingCfCurrent: 5, operatingCfPrior: 10,
      receivablesCurrent: 160, receivablesPrior: 100,
      inventoryCurrent: 200, inventoryPrior: 100,
      cfoDeparture: true, auditorChange: true,
    })
    const signals = result.flags.map(flag => flag.signal)
    expect(signals).toContain('现金流衰退')
    expect(signals).toContain('应收账款异常增长')
    expect(signals).toContain('存货积压')
    expect(result.rating).toBe('高风险')
  })

  it('reports healthy books without flags', () => {
    const result = redFlagCheck({
      revenueCurrent: 100, revenuePrior: 100,
      netIncomeCurrent: 10, netIncomePrior: 10,
      operatingCfCurrent: 10, operatingCfPrior: 10,
      receivablesCurrent: 50, receivablesPrior: 50,
      inventoryCurrent: 50, inventoryPrior: 50,
    })
    expect(result.rating).toBe('健康')
    // 必填字段缺失时不能落到「健康」。
    expect(() => redFlagCheck({} as never)).toThrow(/缺少必填字段/)
  })

  it('scores a moat from sources, profitability and pricing power', () => {
    const wide = moatScore({ sources: ['intangible', 'switching', 'network'], roe: [0.25, 0.28, 0.3], grossMargin: [0.6, 0.62, 0.61], durationYears: 15 })
    expect(wide.width).toBe('宽')
    expect(wide.strength).toBe('strong')
    const none = moatScore({ sources: [], roe: [], grossMargin: [] })
    expect(none.width).toBe('无')
    expect(none.notes.length).toBeGreaterThan(0)
    // 大数组求极值不能因展开参数栈溢出；原型键也不能算作护城河来源。
    const large = moatScore({
      sources: ['cost', 'toString'],
      roe: [0.2],
      grossMargin: Array.from({ length: 150000 }, (_, index) => index % 2 === 0 ? 0.5 : 0.6),
    })
    expect(large.sources).toHaveLength(1)
    expect(Number.isFinite(large.total)).toBe(true)
  })
})

describe('signal fusion', () => {
  it('weights only provided dimensions', () => {
    const result = fuseDimensions({
      policy: { score: 20, signals: ['政策支持'] },
      capital: { score: 60, signals: ['主力净流入'] },
      news: { score: 40, signals: ['利好'] },
      forum: { score: -30, signals: ['⚠️ 情绪极端'] },
    })
    expect(result.availableSources).toBe(4)
    expect(result.missingSources).toEqual(['sentiment'])
    expect(result.totalScore).toBeGreaterThan(0)
    expect(result.signal).toBe('中性')
    expect(result.riskFlags.some(flag => flag.includes('论坛信息'))).toBe(true)
  })

  it('maps scores to signals and clamps extremes', () => {
    expect(signalOf(80)).toBe('强烈看多')
    expect(signalOf(-80)).toBe('强烈看空')
    expect(fuseDimensions({ capital: { score: 500 } }).totalScore).toBe(100)
    expect(fuseDimensions({}).totalScore).toBe(0)
  })
})

describe('valuation actions through the asset route', () => {
  it('dispatches dcf, analysis, quality and fusion actions', () => {
    const dcf = assetAction('valuation/dcf', { currentFcf: 10, baseGrowth: 0.15, sharesOutstanding: 10, currentPrice: 10 }) as { dcf: { intrinsicValuePerShare: number }; discountRate: { rate: number }; scenarios: unknown }
    expect(dcf.dcf.intrinsicValuePerShare).toBeGreaterThan(0)
    expect(dcf.discountRate.rate).toBeCloseTo(0.105)
    expect(dcf.scenarios).not.toBeNull()
    expect((assetAction('valuation/graham', { eps: 2, bvps: 10, netCurrentAssets: 100, totalLiabilities: 40 }) as { ncav: number }).ncav).toBe(60)
    expect((assetAction('valuation/analysis', { pe: 10, pb: 1 }) as { state: string }).state).toBe('正常')
    const flags = assetAction('quality/red-flags', { revenueCurrent: 1, revenuePrior: 1, netIncomeCurrent: 1, netIncomePrior: 1, operatingCfCurrent: 1, operatingCfPrior: 1, receivablesCurrent: 1, receivablesPrior: 1, inventoryCurrent: 1, inventoryPrior: 1 }) as { rating: string }
    expect(flags.rating).toBe('健康')
    expect((assetAction('quality/moat', { sources: ['cost'], roe: [0.15], grossMargin: [0.3] }) as { width: string }).width).toBeTruthy()
    expect((assetAction('signal/fuse', { dimensions: { capital: { score: 10 } } }) as { availableSources: number }).availableSources).toBe(1)
  })

  it('returns null per-share value without shares and rejects malformed bodies', () => {
    const dcf = assetAction('valuation/dcf', { currentFcf: 10, baseGrowth: 0.15, currentPrice: 10 }) as {
      dcf: { intrinsicValuePerShare: number | null; sharesOutstanding: number | null }
      opportunity: unknown
      scenarios: Record<string, { intrinsicValue: number | null }>
    }
    expect(dcf.dcf.intrinsicValuePerShare).toBeNull()
    expect(dcf.dcf.sharesOutstanding).toBeNull()
    expect(dcf.opportunity).toBeNull()
    expect(dcf.scenarios.neutral?.intrinsicValue).toBeNull()

    const withShares = assetAction('valuation/analysis', { pe: 8, pb: 1, fcf: 5, growthRate: 0.1, sharesOutstanding: 100 }) as { dcfValue: number | null }
    expect(withShares.dcfValue).toBeGreaterThan(0)

    expect(() => assetAction('valuation/analysis', { pe: 'abc' })).toThrow(/有限数值/)
    expect(() => assetAction('valuation/analysis', { peHistory: 'oops' })).toThrow(/必须是数值数组/)
    expect(() => assetAction('valuation/graham', { eps: 'abc' })).toThrow(/有限数值/)
    expect(() => assetAction('quality/red-flags', {})).toThrow(/缺少必填字段/)
  })
})
