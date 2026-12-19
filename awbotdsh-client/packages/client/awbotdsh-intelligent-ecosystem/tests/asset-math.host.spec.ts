import { describe, expect, it } from 'vitest'
import {
  concentration,
  correlationMatrix,
  performanceMetrics,
  priceSeriesMetrics,
  returnsFromPrices,
  riskContributions,
  technicalIndicators,
  weightedQuantile,
} from '../src/asset/math.ts'
import { normalizeImportRows, ruleMapping, safeMapping, assetImportKinds } from '../src/asset/import-parser.ts'

describe('asset math', () => {
  it('computes returns from prices skipping bad points', () => {
    const returns = returnsFromPrices([100, 110, 0, 121])
    expect(returns).toHaveLength(1)
    expect(returns[0]).toBeCloseTo(0.1)
  })

  it('computes weighted quantiles', () => {
    expect(weightedQuantile([1, 2, 3], [1, 1, 1], 0.5)).toBe(2)
    expect(weightedQuantile([], [], 0.5)).toBeNull()
    expect(weightedQuantile([1], [0], 0.5)).toBeNull()
  })

  it('computes performance metrics', () => {
    const metrics = performanceMetrics([0.01, -0.02, 0.03, 0.005])
    expect(metrics.annualReturn).not.toBeNull()
    expect(metrics.maxDrawdown).not.toBeNull()
    expect(metrics.winRate).toBeCloseTo(0.75)
    expect(performanceMetrics([Number.NaN]).annualReturn).toBeNull()
  })

  it('computes price series drawdown window', () => {
    const metrics = priceSeriesMetrics([10, 12, 9, 11])
    expect(metrics.maxDrawdownEnd).toBe(2)
    expect(priceSeriesMetrics([]).maxDrawdownStart).toBeNull()
  })

  it('computes technical indicators', () => {
    const prices = Array.from({ length: 40 }, (_, index) => 100 + index)
    const indicators = technicalIndicators(prices)
    expect(indicators.sma20[19]).not.toBeNull()
    expect(indicators.rsi14[14]).not.toBeNull()
    expect(indicators.momentum20[20]).not.toBeNull()
    const bad = technicalIndicators([100, -1, 100])
    expect(bad.sma20.every(value => value === null)).toBe(true)
  })

  it('computes correlations and rejects degenerate series', () => {
    const matrix = correlationMatrix([[1, 2, 3], [2, 4, 6], [1, 1, 1]])
    expect(matrix[0]?.[0]).toBe(1)
    expect(matrix[0]?.[1]).toBeCloseTo(1)
    expect(Number.isNaN(matrix[0]?.[2] ?? 0)).toBe(true)
  })

  it('computes concentration indices', () => {
    const result = concentration([50, 30, 20])
    expect(result.hhi).toBeCloseTo(0.38)
    expect(result.cr5).toBeCloseTo(1)
    expect(concentration([-1]).hhi).toBeNull()
  })

  it('computes risk contributions that sum to one', () => {
    const contributions = riskContributions([0.5, 0.5], [[0.04, 0.01], [0.01, 0.09]])
    const total = contributions.reduce((sum, value) => sum + value, 0)
    expect(total).toBeCloseTo(1)
    expect(riskContributions([0], []).every(value => Number.isNaN(value))).toBe(true)
  })

  it('splits risk by each asset Euler contribution, not by weight squared', () => {
    // Σw = [0.0175, 0.07]，方差 0.056875；贡献应为 w_i(Σw)_i/σ² = [1/13, 12/13]。
    const contributions = riskContributions([0.25, 0.75], [[0.04, 0.01], [0.01, 0.09]])
    expect(contributions[0]).toBeCloseTo(1 / 13, 12)
    expect(contributions[1]).toBeCloseTo(12 / 13, 12)
  })
})

describe('asset import parser', () => {
  it('lists the supported import kinds', () => {
    expect(assetImportKinds()).toEqual(['quotes', 'valuations', 'news', 'credit-loans'])
  })

  it('maps headers by alias and keeps only known fields', () => {
    const mapping = ruleMapping('quotes', ['代码', '日期', '收盘价', '无关列'])
    expect(mapping).toEqual({ 代码: 'symbol', 日期: 'tradeDate', 收盘价: 'close' })
    expect(safeMapping('quotes', { 代码: 'symbol', 日期: 'nope', 其他: 1 })).toEqual({ 代码: 'symbol' })
  })

  it('normalizes rows, reports issues and hashes news content', () => {
    const columns = ['代码', '日期', '收盘价', '成交量']
    const mapping = ruleMapping('quotes', columns)
    const result = normalizeImportRows('quotes', columns, [
      { 代码: '600000', 日期: '2026年1月2日', 收盘价: '10.5', 成交量: '1,200' },
      { 代码: '', 日期: '2026-01-02', 收盘价: '9' },
    ], mapping)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]?.tradeDate).toBe('2026-01-02')
    expect(result.rows[0]?.volume).toBe(1200)
    expect(result.issues.some(issue => issue.severity === 'error')).toBe(true)
    expect(result.summary).toEqual({ total: 2, valid: 1, invalid: 1 })

    const newsColumns = ['标题', '发布时间']
    const news = normalizeImportRows('news', newsColumns, [{ 标题: '公告', 发布时间: '2026-01-02' }], ruleMapping('news', newsColumns))
    expect(String(news.rows[0]?.contentHash)).toHaveLength(64)
  })
})
