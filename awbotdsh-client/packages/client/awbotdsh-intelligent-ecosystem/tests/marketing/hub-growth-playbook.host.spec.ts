import { describe, expect, it } from 'vitest'
import {
  computeBant, computeFunnel, computeRoi, createGrowthPlaybookModule, decideAb, fillHook,
  HOOKS, HOOK_STYLES, SCRIPT_TYPES, TOPIC_FORMULAS,
} from '../../src/awb-marketing/hub/hub-growth-playbook.ts'

describe('growth funnel', () => {
  it('computes per-stage rates and flags the weakest stage', () => {
    const result = computeFunnel({ impression: 10000, click: 500, engage: 200, follow: 20, inquiry: 15, deal: 3 })
    const inquiry = result.rows.find(row => row.key === 'inquiry')
    expect(inquiry?.rate).toBeCloseTo(0.75)
    expect(inquiry?.verdict).toBe('above')
    // 关注 20/200 = 10% 在基准内；私信 15/20 = 75% 高于基准；最弱是点击 500/10000 = 5%？在基准内。
    expect(result.rows.find(row => row.key === 'click')?.verdict).toBe('in')
    expect(result.weakest).toBeNull()
    expect(result.overallRate).toBeCloseTo(0.0003)
  })

  it('names the stage that falls furthest below its benchmark', () => {
    const result = computeFunnel({ impression: 10000, click: 100, engage: 10, follow: 5, inquiry: 4, deal: 1 })
    expect(result.rows.find(row => row.key === 'click')?.verdict).toBe('below')
    expect(result.weakest?.key).toBe('click')
    expect(result.advice).toContain('最弱环节')
  })

  it('handles zero counts without NaN', () => {
    const result = computeFunnel({})
    expect(result.rows.every(row => Number.isFinite(row.rate))).toBe(true)
    expect(result.weakest).toBeNull()
  })
})

describe('growth libraries', () => {
  it('has at least 100 hooks across 7 styles with full groups', () => {
    expect(HOOKS.length).toBeGreaterThanOrEqual(100)
    expect(HOOK_STYLES).toHaveLength(7)
    for (const style of HOOK_STYLES) expect(HOOKS.filter(hook => hook.style === style).length).toBeGreaterThan(0)
  })

  it('keeps 9 topic formulas and 6 script types with ordered beats', () => {
    expect(TOPIC_FORMULAS).toHaveLength(9)
    expect(SCRIPT_TYPES).toHaveLength(6)
    expect(SCRIPT_TYPES.find(item => item.key === '口播')?.beats[0]).toContain('钩子')
  })

  it('fills hook variables with defaults', () => {
    expect(fillHook({ style: '悬念', text: '为什么同样做{行业}', bestFor: '' }, {})).toBe('为什么同样做行业')
    expect(fillHook({ style: '悬念', text: '做{主题}的{行业}', bestFor: '' }, { topic: '短视频', industry: '装修' })).toBe('做短视频的装修')
  })
})

describe('A/B decision', () => {
  it('is inconclusive with too little sample', () => {
    const result = decideAb({ a: { views: 100, conversions: 10 }, b: { views: 100, conversions: 1 }, minSample: 500 })
    expect(result.decision).toBe('inconclusive')
  })

  it('keeps the clearly better variant once the sample is enough', () => {
    const result = decideAb({ a: { views: 5000, conversions: 500 }, b: { views: 5000, conversions: 100 }, minSample: 500 })
    expect(result.decision).toBe('keep-A')
    expect(result.reason).toContain('保留 A')
  })

  it('keeps B when B converts better', () => {
    expect(decideAb({ a: { views: 8000, conversions: 80 }, b: { views: 8000, conversions: 400 }, minSample: 500 }).decision).toBe('keep-B')
  })

  it('is inconclusive when rates are close', () => {
    expect(decideAb({ a: { views: 8000, conversions: 800 }, b: { views: 8000, conversions: 810 }, minSample: 500 }).decision).toBe('inconclusive')
  })
})

describe('calculators', () => {
  it('computes ROI and handles zero spend', () => {
    expect(computeRoi(1000, 1500)).toMatchObject({ profit: 500, roi: 0.5 })
    expect(computeRoi(0, 300)).toMatchObject({ profit: 300, roi: null })
    expect(computeRoi(0, 0).roi).toBeNull()
    expect(computeRoi(1000, 500).advice).toContain('亏损')
  })

  it('scores BANT into grades', () => {
    expect(computeBant({ budget: true, authority: true, need: true, timeline: true })).toEqual({ score: 100, grade: 'HOT', missing: [] })
    expect(computeBant({ budget: true, need: true })).toEqual({ score: 50, grade: 'WARM', missing: ['决策权', '时间线'] })
    expect(computeBant({})).toMatchObject({ score: 0, grade: 'COLD' })
    expect(computeBant({ budget: 30 }).score).toBe(25)
  })
})

describe('growth playbook module', () => {
  it('serves meta and runs calculators', () => {
    const module = createGrowthPlaybookModule()
    const meta = module.read?.({} as never, 'growth-playbook/meta', new URLSearchParams()) as { hooks: number, byStyle: unknown[] }
    expect(meta.hooks).toBe(HOOKS.length)
    expect(meta.byStyle).toHaveLength(7)
    const funnel = module.write?.({} as never, 'growth-playbook/funnel', { counts: { impression: 100, click: 10 } }) as { rows: unknown[] }
    expect(funnel.rows).toHaveLength(6)
    expect(module.write?.({} as never, 'growth-playbook/roi', { spend: 100, revenue: 200 })).toMatchObject({ roi: 1 })
    expect(() => module.write?.({} as never, 'unknown', {})).toThrow('接口不存在')
  })
})
