/** 配方 recipe.json：规则只写关系、id 唯一、每条规则都有参考片区间。 */
import { describe, expect, it } from 'vitest'
import { buildRecipe, hasClockTime, parseRecipe, validateRule } from '../src/reverse/recipe.ts'

const rule = {
  id: 'R1',
  kind: 'count' as const,
  rule: '开始时先闪出至少八个旧版本，然后保持新画面不再切。',
  check: '测量：爆发段至少 8 次变化，保持段 0 次。',
}

const valid = {
  premise: '一个软件发布片，沿用参考片的“先快后停”节奏。',
  duration: 30,
  shots: [
    { start: 0, end: 1 },
    { start: 1, end: 3 },
    { start: 3, end: 30 },
  ],
  rules: [rule],
  referenceSpans: { R1: [{ start: 32.5, end: 35.0 }] },
  carry: [
    { choice: 'C5', rule: '先快速闪出多个旧版本，再停在新画面上。', make: '八张同机位静帧，每张三帧。', check: '测量变化次数。', free: '主题与数量上限。' },
  ],
}

describe('hasClockTime', () => {
  it('rejects a clock time', () => {
    expect(hasClockTime('cut to a chip at 0:32')).toBe(true)
    expect(hasClockTime('hold from 1:05:30')).toBe(true)
    expect(() => parseRecipe({ ...valid, rules: [{ ...rule, rule: '在 0:32 处切到芯片' }] })).toThrow(/0:32|时钟时间/)
  })

  it('accepts a duration stated in words', () => {
    expect(hasClockTime('flash eight versions in about a second')).toBe(false)
    expect(hasClockTime('hold 1.5 s or more')).toBe(false)
    const parsed = parseRecipe({ ...valid, rules: [{ ...rule, rule: '在约一秒内闪出八个版本，然后保持不动。' }] })
    expect(parsed.rules[0]?.rule).toContain('约一秒')
  })
})

describe('parseRecipe', () => {
  it('rejects a duplicate rule id', () => {
    expect(() => parseRecipe({
      ...valid,
      rules: [rule, { ...rule, rule: '另一条关系' }],
      referenceSpans: { R1: [{ start: 1, end: 2 }] },
    })).toThrow(/R1.*重复/)
  })

  it('rejects a rule without reference spans', () => {
    expect(() => parseRecipe({ ...valid, referenceSpans: {} })).toThrow(/R1.*referenceSpans/)
    expect(() => parseRecipe({ ...valid, referenceSpans: { R2: [{ start: 1, end: 2 }] } })).toThrow(/R1/)
  })

  it('round-trips a valid recipe', () => {
    const parsed = parseRecipe(valid)
    expect(parsed.premise).toBe(valid.premise)
    expect(parsed.duration).toBe(30)
    expect(parsed.shots).toEqual(valid.shots)
    expect(parsed.rules).toEqual([rule])
    expect(parsed.referenceSpans).toEqual(valid.referenceSpans)
    expect(parsed.carry).toEqual(valid.carry)
    expect(parseRecipe(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed)
  })

  it('names the offending rule and every problem in one readable error', () => {
    expect(() => parseRecipe({ ...valid, rules: [{ ...rule, check: '' }] })).toThrow(/rules\[0\]（R1）.*check/)
    expect(() => parseRecipe({ ...valid, duration: 0 })).toThrow(/duration/)
    expect(() => parseRecipe({ ...valid, shots: [{ start: 3, end: 2 }] })).toThrow(/shots\[0\]/)
  })
})

describe('validateRule', () => {
  it('accepts a well-formed rule', () => {
    expect(validateRule(rule)).toEqual([])
  })

  it('rejects a bad kind, an empty check and a clock time', () => {
    expect(validateRule({ ...rule, kind: 'guess' }).join(' ')).toMatch(/kind 必须是/)
    expect(validateRule({ ...rule, check: '  ' }).join(' ')).toMatch(/check 不能为空/)
    expect(validateRule({ ...rule, rule: 'in the first 0:05 hold' }).join(' ')).toMatch(/时钟时间/)
  })
})

describe('buildRecipe', () => {
  it('builds the same plan as parseRecipe', () => {
    expect(buildRecipe(valid)).toEqual(parseRecipe(valid))
  })

  it('defaults missing reference spans to an empty map and still rejects the rule', () => {
    const withoutSpans: Record<string, unknown> = { ...valid }
    delete withoutSpans['referenceSpans']
    expect(() => buildRecipe(withoutSpans as never)).toThrow(/R1/)
  })
})
