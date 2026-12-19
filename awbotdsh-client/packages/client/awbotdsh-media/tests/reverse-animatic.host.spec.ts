/** 动画分镜规划：亮度太近的相邻镜与读不完的文本卡在渲染前就被拒绝。 */
import { describe, expect, it } from 'vitest'
import { brightnessOf, cardWordsPerSecond, planAnimatic, toneExpression, animaticEdl } from '../src/reverse/animatic.ts'

const recipe = {
  premise: '同款节奏换主题',
  duration: 10,
  shots: [{ start: 0, end: 2 }, { start: 2, end: 5 }, { start: 5, end: 8 }, { start: 8, end: 10 }],
  rules: [],
  referenceSpans: {},
}

describe('planAnimatic', () => {
  it('plans one colour per shot with alternating brightness', () => {
    const plan = planAnimatic({ recipe })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.shots).toHaveLength(4)
    for (let index = 1; index < plan.shots.length; index += 1) {
      const previous = plan.shots[index - 1]!
      const current = plan.shots[index]!
      expect(Math.abs(previous.brightness - current.brightness)).toBeGreaterThanOrEqual(0.08)
    }
  })

  it('refuses a text card that reads faster than three words a second', () => {
    const plan = planAnimatic({ recipe, cards: [{ start: 0, end: 1, text: '这是一张非常非常长的文本卡片写了很多字根本读不完' }] })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.refusals[0]).toMatch(/超过 3 个词\/秒/)
  })

  it('refuses neighbouring shots whose brightness is too close, naming the pair', () => {
    const plan = planAnimatic({ recipe, colors: ['#808080', '#828282', '#ffffff', '#000000'] })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.refusals[0]).toMatch(/镜头 1 与 2 的亮度太接近/)
  })

  it('counts Chinese cards by character and Latin cards by word', () => {
    expect(cardWordsPerSecond({ start: 0, end: 2, text: '四个汉字' })).toBe(2)
    expect(cardWordsPerSecond({ start: 0, end: 2, text: 'four words here' })).toBe(1.5)
  })

  it('keeps planned silences silent in the tone expression and writes an EDL', () => {
    const plan = planAnimatic({ recipe, beats: [1, 3, 5], silences: [{ start: 4, end: 6 }] })
    if (!plan.ok) throw new Error('plan refused')
    expect(toneExpression(plan)).toContain('not(between(t\\,4.000\\,6.000))')
    expect(animaticEdl(plan).split('\n')[0]).toBe('0.000,2.000,Shot 1,#1e293b')
  })

  it('computes WCAG relative brightness', () => {
    expect(brightnessOf('#ffffff')).toBeCloseTo(1, 2)
    expect(brightnessOf('#000000')).toBe(0)
  })
})
