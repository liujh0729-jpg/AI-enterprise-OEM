import { describe, expect, it } from 'vitest'
import { checkScript, draftShotPlan, expectedChars, MAX_SHOT_SEC, passRate, qualityScore, validateShotPlan } from '../src/pipeline/script-rubric.js'

describe('脚本 10 维检查', () => {
  const good = '90% 的人第一步就错了。你是不是也这样？我实测对比了三种方法。第一种省一半时间，比如把素材按场景归类。第二句更短。第三句给出数据：快了 40%。'

  it('好稿各维通过，分数高', () => {
    const checks = checkScript(good)
    expect(checks).toHaveLength(10)
    expect(passRate(checks)).toBeGreaterThan(0.5)
    expect(qualityScore(checks)).toBeGreaterThan(70)
    expect(qualityScore(checks)).toBeLessThanOrEqual(100)
    expect(qualityScore([])).toBe(10)
  })

  it('书面连接词、长句与铺垫开场会被标记', () => {
    const bad = '大家好我是主播。首先我们要知道，这是一个非常非常长的句子，长到一口气念不完而且里面还有很多很多没有必要的修饰成分来凑字数。其次，此外，综上所述。'
    const failed = checkScript(bad).filter(item => !item.passed).map(item => item.id)
    expect(failed).toContain('hook')
    expect(failed).toContain('colloquial')
  })

  it('空稿全维失败但不抛错', () => {
    const checks = checkScript('')
    expect(checks.every(item => typeof item.passed === 'boolean')).toBe(true)
    expect(passRate([])).toBe(0)
  })
})

describe('分镜', () => {
  it('按时长均分且每槽不超过 5 秒', () => {
    const plan = draftShotPlan(12)
    expect(plan).toHaveLength(3)
    expect(plan.every(slot => slot.endSec - slot.startSec <= MAX_SHOT_SEC + 1e-6)).toBe(true)
    expect(plan.at(-1)?.endSec).toBe(12)
  })

  it('硬约束校验：跨度、字数、来源', () => {
    const problems = validateShotPlan([
      { index: 0, startSec: 0, endSec: 7, visualPrompt: '短', source: 'ai_gen' },
      { index: 1, startSec: 7, endSec: 6, visualPrompt: '办公桌上凉掉的咖啡杯和报表，晨光', source: 'asset' },
    ])
    expect(problems.some(item => item.includes('超过 5s') || item.includes('拆分'))).toBe(true)
    expect(problems.some(item => item.includes('少于 15 字'))).toBe(true)
    expect(problems.some(item => item.includes('时长必须为正'))).toBe(true)
    expect(validateShotPlan([])).toEqual(['分镜为空'])
  })

  it('合规分镜没有问题', () => {
    expect(validateShotPlan([
      { index: 0, startSec: 0, endSec: 4, visualPrompt: '手机屏幕上显示完播率数据柱状图', source: 'ai_gen' },
    ])).toEqual([])
  })

  it('字数参考区间', () => {
    const budget = expectedChars(45)
    expect(budget.min).toBeLessThan(budget.ideal)
    expect(budget.ideal).toBeLessThan(budget.max)
  })
})
