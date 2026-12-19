import { describe, expect, it } from 'vitest'
import { frontierPoints, optimizePortfolio, projectWeights } from '../src/portfolio/optimizer.ts'
import { bootstrapConcentration, concentrationIndices } from '../src/portfolio/concentration.ts'
import { creditProfile, dpdBuckets, ecl, expertLgd, stageDistribution, transitionMatrix, vintageDistribution } from '../src/credit/analytics.ts'
import { binaryMetrics, populationStabilityIndex, scoreOf } from '../src/asset/math.ts'
import { buildScorecard, calculateWoe, scoreRecords } from '../src/scorecard/engine.ts'
import { absWaterfall } from '../src/scorecard/abs.ts'
import { confidenceWeightedMedian, rwaProfile } from '../src/rwa/analytics.ts'
import { CORPUS_DATASET_SPECS, corpusCanContribute, corpusCanSync, corpusDatasetOf } from '../src/corpus/constants.ts'

const covariance = [[0.04, 0.01], [0.01, 0.09]]
const returns = [0.1, 0.12]

describe('portfolio optimizer', () => {
  it('projects weights into the feasible box', () => {
    const weights = projectWeights([2, -1], [{ min: 0, max: 1 }, { min: 0, max: 1 }])
    expect(weights.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1)
    expect(weights.every(value => value >= 0 && value <= 1)).toBe(true)
    expect(() => projectWeights([1], [{ min: 0.5, max: 0.6 }])).toThrow(/infeasible/)
  })

  it('optimizes every method with finite weights', () => {
    for (const method of ['equal', 'inverseVolatility', 'minVariance', 'riskParity', 'hrp'] as const) {
      const result = optimizePortfolio({ weights: [0.5, 0.5], expectedReturns: returns, covariances: covariance, method })
      expect(result.weights.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1)
      expect(result.weights.every(value => Number.isFinite(value))).toBe(true)
    }
    const monte = optimizePortfolio({ weights: [0.5, 0.5], expectedReturns: returns, covariances: covariance, method: 'monteCarlo', monteCarloSamples: 50 })
    expect(monte.weights).toHaveLength(2)
    expect(() => optimizePortfolio({ weights: [], expectedReturns: [], covariances: [], method: 'equal' })).toThrow(/invalid/)
  })

  it('samples the efficient frontier', () => {
    const points = frontierPoints(returns, covariance, undefined, 4)
    expect(points.length).toBeGreaterThan(0)
    expect(points.every(point => point.notes[0] === '有效前沿采样点')).toBe(true)
  })

  it('returns one frontier point when only one is requested', () => {
    // 只有一个取样点时内插分母为 0，位置算成 NaN，frontier[NaN] 取不到点，结果会变空数组。
    expect(frontierPoints(returns, covariance, undefined, 1)).toHaveLength(1)
  })
})

describe('concentration indices', () => {
  it('computes indices and deterministic bootstrap', () => {
    const result = concentrationIndices([50, 30, 20], { topN: 3 })
    expect(result.effectiveNumber).toBeCloseTo(1 / result.hhi)
    expect(result.topN).toHaveLength(3)
    expect(concentrationIndices([0, 0]).hhi).toBe(0)
    expect(() => concentrationIndices([-1])).toThrow(RangeError)
    const first = bootstrapConcentration([10, 20, 30, 40], 50, 7)
    const second = bootstrapConcentration([10, 20, 30, 40], 50, 7)
    expect(first).toEqual(second)
    expect(first.hhi[0]).toBeLessThanOrEqual(first.hhi[1])
  })
})

describe('credit analytics', () => {
  const loans = [
    { loanId: 'a', balance: 100, dpd: 0, stage: '1', collateralValue: 80 },
    { loanId: 'b', balance: 50, dpd: 40, stage: '2', collateralValue: 0 },
    { loanId: 'c', balance: 30, dpd: 200, stage: '3' },
  ]

  it('profiles a snapshot without inventing inputs', () => {
    const profile = creditProfile(loans)
    expect(profile.totalBalance).toBe(180)
    expect(profile.nonPerformingBalance).toBe(30)
    expect(profile.securedBalance).toBe(100)
    expect(profile.warnings).toEqual([])
    expect(creditProfile([{ balance: 10, currency: 'CNY' }, { balance: 10, currency: 'USD' }]).warnings.some(warning => warning.includes('币种'))).toBe(true)
  })

  it('buckets DPD, stages and vintages', () => {
    expect(dpdBuckets(loans).find(bucket => bucket.bucket === 'DPD 31-60')?.count).toBe(1)
    expect(stageDistribution(loans).map(row => row.key)).toEqual(['1', '2', '3'])
    expect(vintageDistribution(loans)[0]?.source).toBe('unknown')
  })

  it('aligns two snapshots into a transition matrix', () => {
    const current = [{ loanId: 'a', balance: 90, dpd: 20, stage: '2' }, { loanId: 'b', balance: 40, dpd: 0, stage: '1' }]
    const state = transitionMatrix(loans.slice(0, 2), current)
    expect(state.matched).toBe(2)
    expect(state.states.length).toBeGreaterThan(0)
    expect(state.warnings).toEqual([])
    expect(transitionMatrix(loans.slice(0, 1), current).warnings.some(warning => warning.includes('未出现在上期'))).toBe(true)
  })

  it('computes expert LGD and ECL with validation', () => {
    expect(expertLgd(50, 100)).toBeCloseTo(0.5)
    expect(expertLgd(50, 0)).toBe(0)
    expect(() => expertLgd(Number.NaN, 1)).toThrow(RangeError)
    expect(ecl(0.1, 0.5, 1000)).toBeCloseTo(50)
    expect(() => ecl(2, 0.5, 1000)).toThrow(RangeError)
  })
})

describe('scorecard metrics', () => {
  it('computes AUC, KS and PSI', () => {
    const metrics = binaryMetrics([1, 1, 0, 0], [0.9, 0.8, 0.2, 0.1], [0.9, 0.7, 0.3, 0.1])
    expect(metrics.auc).toBeCloseTo(1)
    expect(metrics.ks).toBeCloseTo(1)
    expect(metrics.psi).not.toBeNull()
    expect(populationStabilityIndex([], [1])).toBeNull()
  })

  it('converts probability to a monotone score', () => {
    expect(scoreOf(0.5, 600, 50, 20)).toBeGreaterThan(scoreOf(0.1, 600, 50, 20))
    expect(() => scoreOf(0.5, 600, 0, 20)).toThrow(RangeError)
  })
})

describe('scorecard engine', () => {
  const samples = Array.from({ length: 60 }, (_, index) => ({
    id: `L${index}`,
    income: index % 2 === 0 ? 10 + (index % 7) : 50 + (index % 5),
    region: index % 3 === 0 ? 'east' : 'west',
    defaulted: index % 2 === 0 && index % 3 === 0 ? 1 : index % 5 === 0 ? 1 : 0,
  }))

  it('builds an explainable model and scores records', () => {
    const model = buildScorecard(samples, ['income', 'region'], 'defaulted', { seed: 7 })
    expect(model.bins).toHaveLength(2)
    expect(model.coefficients).toHaveLength(2)
    expect(model.metrics.train.count).toBeGreaterThan(0)
    expect(model.rows.length).toBe(samples.length)
    const scored = scoreRecords(samples.slice(0, 3), model, ['income', 'region'])
    expect(scored[0]?.probability).toBeGreaterThanOrEqual(0)
    expect(calculateWoe(5, 5, 10, 10)).toBe(0)
  })

  it('warns on degenerate inputs', () => {
    const model = buildScorecard([{ x: 1, y: 0 }], ['x'], 'y')
    expect(model.warnings.length).toBeGreaterThan(0)
  })
})

describe('ABS waterfall', () => {
  it('runs a sequential-pay waterfall and checks cash', () => {
    const result = absWaterfall({
      poolBalance: 1000,
      poolRate: 0.06,
      periods: 12,
      amortization: 'amortizing',
      defaultRate: 0.02,
      prepaymentRate: 0.05,
      recoveryRate: 0.4,
      tranches: [
        { name: 'Senior', balance: 700, rate: 0.04, seniority: 1 },
        { name: 'Equity', balance: 300, rate: 0, seniority: 2 },
      ],
      ocTrigger: 1.2,
    })
    expect(result.periods).toHaveLength(12)
    expect(result.tranches.map(tranche => tranche.name)).toEqual(['Senior', 'Equity'])
    expect(result.pool.maxCashFlowError).toBeLessThan(1e-6)
    expect(() => absWaterfall({ poolBalance: -1, poolRate: 0, periods: 1, amortization: 'bullet', defaultRate: 0, prepaymentRate: 0, recoveryRate: 0, tranches: [] })).toThrow(RangeError)
  })
})

describe('corpus sharing policy', () => {
  it('keeps sensitive datasets local-only and allows public ones', () => {
    expect(corpusCanContribute('insight-content')).toBe(true)
    expect(corpusCanSync('insight-product')).toBe(true)
    expect(corpusCanContribute('insight-credit-loans')).toBe(false)
    expect(corpusCanSync('insight-prospect')).toBe(false)
    expect(corpusCanContribute('unknown-dataset')).toBe(false)
    expect(corpusDatasetOf('hotspot')?.sharing).toBe('open')
    expect(CORPUS_DATASET_SPECS.filter(spec => spec.sharing === 'local-only').length).toBeGreaterThan(0)
  })
})

describe('RWA analytics', () => {
  const assets = [{ assetId: 'A1', referencePrice: 100, maxLtv: 0.8 }]
  const valuations = [
    { assetId: 'A1', source: 's1', value: 100, confidence: 0.9, valuedAt: '2026-01-01', cycle: 'c1' },
    { assetId: 'A1', source: 's2', value: 110, confidence: 0.5, valuedAt: '2026-01-02', cycle: 'c1' },
  ]
  const quotes = [{ assetId: 'A1', price: 120, priceCap: 115, referencePrice: 100, maxDeviation: 0.1, timestamp: '2026-01-03', duration: 60 }]
  const settlements = [{ assetId: 'A1', price: 105, loanAmount: 90, collateralValue: 100 }]

  it('profiles multi-source valuations, quotes and settlements', () => {
    const profile = rwaProfile(assets, valuations, quotes, settlements, '2026-01-05')
    expect(profile.assetCount).toBe(1)
    expect(profile.multiSourceAssetCount).toBe(1)
    expect(profile.quotes.capTriggered).toBe(1)
    expect(profile.settlements.rows[0]?.ltv).toBeCloseTo(0.9)
    expect(profile.warnings.length).toBeGreaterThan(0)
    expect(confidenceWeightedMedian([100, 110], [0.9, 0.1])).toBe(100)
  })
})
