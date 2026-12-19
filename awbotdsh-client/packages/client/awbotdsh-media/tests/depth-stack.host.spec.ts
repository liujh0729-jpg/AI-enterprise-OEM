import { describe, expect, it } from 'vitest'
import { planDepthStack, titleFontPx } from '../src/pipeline/depth-stack.ts'

describe('深度分层文字叠放', () => {
  const base = { source: { name: 'a.png', relative: 'a.png' }, title: '爆款标题' }

  it('默认把文字放在人物身后并给出位置', () => {
    const plan = planDepthStack({ ...base, position: 'top' })
    expect(plan.overlayPrompt).toContain('「爆款标题」')
    expect(plan.overlayPrompt).toContain('画面上部')
    expect(plan.overlayPrompt).toContain('人物从文字前穿出')
    expect(plan.cutoutPrompt).toContain('透明背景')
  })

  it('前置模式文字覆盖人物', () => {
    expect(planDepthStack({ ...base, placement: 'frontOfSubject' }).overlayPrompt).toContain('压在人物前面')
  })

  it('颜色被带入提示词', () => {
    expect(planDepthStack({ ...base, color: '荧光黄' }).overlayPrompt).toContain('文字颜色：荧光黄')
  })

  it('空标题明确报错', () => {
    expect(() => planDepthStack({ ...base, title: '  ' })).toThrow(/标题/u)
  })

  it('字号按画布高度计算并被夹在合理范围', () => {
    expect(titleFontPx(1920)).toBe(422)
    expect(titleFontPx(0)).toBe(422)
    expect(titleFontPx(1000, 0.9)).toBe(500)
  })
})
