/** 配方回验：参考片先验，失败即停；look 规则永远不算通过；三帧内的切点只列“待看”。 */
import { describe, expect, it } from 'vitest'
import { checkRule, checkClaims, verifyRecipe, type MeasuredFacts } from '../src/reverse/verify.ts'
import type { RecipeRule } from '../src/reverse/contract.ts'

const facts: MeasuredFacts = {
  shotCount: 4,
  shotStarts: [0, 2, 4, 6],
  averageShotSec: 2,
  duration: 8,
  beats: [2.02, 4.5, 6.01],
}

const rule = (id: string, kind: RecipeRule['kind'], text: string): RecipeRule => ({ id, kind, rule: text, check: 'measured' })

describe('checkRule', () => {
  it('passes a count rule that the span satisfies', () => {
    expect(checkRule(rule('C1', 'count', '至少 2 次切点'), facts, [{ start: 0, end: 5 }])).toMatchObject({ verdict: 'pass' })
  })

  it('fails a count rule that the span does not satisfy', () => {
    expect(checkRule(rule('C2', 'count', '至少 9 次切点'), facts, [{ start: 0, end: 5 }])).toMatchObject({ verdict: 'fail' })
  })

  it('never reports a look rule as a pass', () => {
    expect(checkRule(rule('C3', 'look', '看眼神是否跟随'), facts).verdict).toBe('look')
  })

  it('reports sync from beats landing on cuts', () => {
    const result = checkRule(rule('C4', 'sync', '切点卡拍'), facts)
    expect(result.verdict).toBe('pass')
    expect(result.detail).toMatch(/2\/3/)
  })

  it('answers look when there is nothing to measure', () => {
    const { beats: _beats, ...withoutBeats } = facts
    expect(checkRule(rule('C5', 'sync', '切点卡拍'), withoutBeats).verdict).toBe('look')
  })
})

describe('verifyRecipe', () => {
  const recipe = { rules: [rule('R1', 'count', '至少 4 个镜头'), rule('R2', 'look', '镜头内是否有遮挡')], referenceSpans: {} }

  it('stops with a recipe error when the reference itself fails a rule', () => {
    const report = verifyRecipe(recipe, { ...facts, shotCount: 1 })
    expect(report.ok).toBe(false)
    expect(report.recipeError).toMatch(/参考片不满足配方规则/)
  })

  it('passes when the reference satisfies every measurable rule (look listed separately)', () => {
    const report = verifyRecipe({ ...recipe, rules: [rule('R1', 'count', '至少 4 个镜头')] }, facts)
    expect(report.ok).toBe(true)
    expect(report.results.map(result => result.onReference)).toContain('pass')
  })
})

describe('checkClaims', () => {
  const recipe = { duration: 8, shots: [{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 4, end: 6 }, { start: 6, end: 8 }] }

  it('passes matching cuts, count, average and duration', () => {
    const results = checkClaims(recipe, facts)
    expect(results.filter(result => result.onAnimatic === 'fail')).toEqual([])
  })

  it('marks near-simultaneous planned cuts as to-look instead of passing them', () => {
    const rapid = { duration: 8, shots: [{ start: 0, end: 1 }, { start: 1, end: 1.05 }, { start: 1.05, end: 8 }] }
    const results = checkClaims(rapid, facts)
    expect(results.find(result => result.rule === 'claim:detector-limit')?.onAnimatic).toBe('look')
  })

  it('fails the count claim when the measured shot count differs', () => {
    const results = checkClaims(recipe, { ...facts, shotCount: 9 })
    expect(results.find(result => result.rule === 'claim:shot-count')?.onAnimatic).toBe('fail')
  })
})
