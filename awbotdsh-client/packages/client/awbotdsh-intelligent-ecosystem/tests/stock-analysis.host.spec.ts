import { describe, expect, it } from 'vitest'
import { boardOf, limitPrices, priceLimitOf, sellableDate } from '../src/asset/cn-stock.ts'
import { aggregateBars, boardSummary, financeSummary, fundFlowSummary, klineSummary, stockCorrelation } from '../src/asset/stock-analysis.ts'
import { extraIndicators } from '../src/asset/indicators-extra.ts'
import { assetAction } from '../src/asset-analysis/routes.ts'

const day = (date: string, close: number, extra: Record<string, unknown> = {}) => ({ date, open: close, high: close + 1, low: close - 1, close, volume: 100, ...extra })

const bars = [
  day('2026-01-02', 10),
  day('2026-01-05', 11),
  day('2026-01-06', 10.5),
  day('2026-01-09', 12),
  day('2026-02-02', 13),
]

describe('cn-stock rules', () => {
  it('maps codes to boards', () => {
    expect(boardOf('600519')).toBe('main')
    expect(boardOf('000001')).toBe('main')
    expect(boardOf('300750')).toBe('gem')
    expect(boardOf('688981')).toBe('star')
    expect(boardOf('830799')).toBe('bse')
    expect(boardOf('abc')).toBeNull()
  })

  it('derives price limits per board and ST', () => {
    expect(priceLimitOf('600519')?.limit).toBe(0.1)
    expect(priceLimitOf('300750')?.limit).toBe(0.2)
    expect(priceLimitOf('600519', 'ST 某某')?.limit).toBe(0.05)
    expect(limitPrices(10, '300750')).toEqual({ upper: 12, lower: 8, limit: 0.2 })
    expect(limitPrices(0, '600519')).toBeNull()
  })

  it('states T+1 sellable date', () => {
    expect(sellableDate('2026-01-05T10:00:00Z')).toBe('2026-01-06')
    expect(sellableDate('not-a-date')).toBe('')
  })
})

describe('stock analysis', () => {
  it('aggregates weekly and monthly bars', () => {
    // 按 UTC 周一归组：01-02 一周，01-05/01-06/01-09 同一交易周，02-02 一周。
    const weekly = aggregateBars(bars, 'weekly')
    expect(weekly).toHaveLength(3)
    expect(weekly[0]?.open).toBe(10)
    expect(weekly[1]?.close).toBe(12)
    expect(weekly[1]?.high).toBe(13)
    const monthly = aggregateBars(bars, 'monthly')
    expect(monthly.map(bar => bar.date.slice(0, 7))).toEqual(['2026-01', '2026-02'])
  })

  it('summarizes a kline with board and limit days', () => {
    const summary = klineSummary(bars, '600519')
    expect(summary?.count).toBe(5)
    expect(summary?.boardLabel).toBe('主板')
    // 10 → 11 与 10.5 → 12 都触及主板 10% 涨停价（10.5 的涨停价 11.55）。
    expect(summary?.limitUpDays).toBe(2)
    expect(klineSummary([], '600519')).toBeNull()
    // 大数组求极值不能因展开参数栈溢出。
    const many = Array.from({ length: 150000 }, (_, index) => ({ ...day('2026-01-02', 10 + (index % 7)), high: 10 + (index % 7) + 1, low: 10 + (index % 7) - 1 }))
    const big = klineSummary(many, '600519')
    expect(big?.maxHigh).toBe(17)
    expect(big?.minLow).toBe(9)
  })

  it('aggregates fund flow and consecutive inflow', () => {
    const summary = fundFlowSummary([
      { date: '2026-01-02', main: 10, superLarge: 5, large: 5, medium: -2, small: -8 },
      { date: '2026-01-05', main: 20, superLarge: 10, large: 10, medium: -5, small: -15 },
    ])
    expect(summary?.consecutiveInflow).toBe(2)
    expect(summary?.totals.main).toBe(30)
    expect(fundFlowSummary([])).toBeNull()
  })

  it('derives finance ratios and growth', () => {
    const result = financeSummary([
      { reportDate: '2025-12-31', revenue: 100, netProfit: 10, equity: 50, assets: 200, liabilities: 120 },
      { reportDate: '2026-03-31', revenue: 120, netProfit: 18, equity: 55, assets: 210, liabilities: 130 },
    ])
    expect(result.latest?.netMargin).toBeCloseTo(0.15)
    expect(result.latest?.debtRatio).toBeCloseTo(130 / 210)
    expect(result.revenueGrowth).toBeCloseTo(20)
    expect(result.profitGrowth).toBeCloseTo(80)
  })

  it('summarizes boards and correlations', () => {
    const boards = boardSummary([{ board: '银行', changePct: 1, amount: 10 }, { board: '银行', changePct: 3, amount: 20 }, { board: '半导体', changePct: -1, amount: 5 }])
    expect(boards[0]?.board).toBe('银行')
    expect(boards[0]?.avgChangePct).toBe(2)
    const correlation = stockCorrelation({ '000001': [1, 2, 3], '600519': [2, 4, 6] })
    expect(correlation.codes).toEqual(['000001', '600519'])
    expect(correlation.matrix[0]?.[1]).toBeCloseTo(1)
  })
})

describe('extra indicators', () => {
  const long = Array.from({ length: 40 }, (_, index) => day(`2026-${index < 31 ? '01' : '02'}-${String((index % 28) + 1).padStart(2, '0')}`, 100 + Math.sin(index) * 5 + index * 0.3))

  it('computes KDJ, BOLL, ATR, ADX, CCI, %R and ROC on a full series', () => {
    const result = extraIndicators(long)
    expect(result?.kdj.k).not.toBeNull()
    expect(result?.boll.middle).not.toBeNull()
    expect(result?.atr14).toBeGreaterThan(0)
    expect(result?.adx14).not.toBeNull()
    expect(result?.cci14).not.toBeNull()
    expect(result?.williamsR14).toBeLessThanOrEqual(0)
    expect(result?.roc12).not.toBeNull()
  })

  it('returns null for empty input', () => {
    expect(extraIndicators([])).toBeNull()
  })
})

describe('stock actions through the asset route', () => {
  it('dispatches the new stock actions', () => {
    const kline = assetAction('stock/kline', { bars, period: 'weekly', code: '600519' }) as { period: string; bars: unknown[]; summary: { boardLabel: string } }
    expect(kline.period).toBe('weekly')
    expect(kline.bars).toHaveLength(3)
    expect(kline.summary.boardLabel).toBe('主板')
    const rules = assetAction('stock/trade-rules', { code: '300750', previousClose: 10 }) as { rule: { limit: number }; limits: { upper: number } }
    expect(rules.rule.limit).toBe(0.2)
    expect(rules.limits.upper).toBe(12)
    expect(assetAction('stock/trade-rules', { code: '300750' })).toMatchObject({ limits: null })
    const indicators = assetAction('stock/indicators', { bars }) as { core: unknown; extra: unknown }
    expect(indicators.core).toBeTruthy()
    expect(indicators.extra).toBeTruthy()
    expect(assetAction('stock/fund-flow', { rows: [] })).toEqual({ summary: null })
    expect((assetAction('stock/boards', { rows: [{ board: 'A', changePct: 1 }] }) as { boards: unknown[] }).boards).toHaveLength(1)
    expect((assetAction('stock/correlation', { series: { a: [1, 2, 3] } }) as { codes: string[] }).codes).toEqual(['a'])
  })
})
