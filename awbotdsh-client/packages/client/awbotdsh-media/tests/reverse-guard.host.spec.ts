/** 提示词硬性检查：抽象表演、包装层、首帧重复、换主体不成立，都是可执行的规则。 */
import { describe, expect, it } from 'vitest'
import { adaptationAllowed, checkPrompt } from '../src/reverse/guard-helpers.ts'

describe('checkPrompt', () => {
  it('flags abstract acting words and suggests visible micro-expression', () => {
    const findings = checkPrompt('一个女孩开心地看着镜头', { kind: 'video' })
    expect(findings.map(item => item.rule)).toContain('abstract-acting')
    expect(findings[0]?.fix).toMatch(/微表情/)
  })

  it('flags packaging (subtitles, stickers) mixed into the generation prompt', () => {
    const findings = checkPrompt('产品缓慢旋转，底部叠加字幕，右上角贴纸', { kind: 'video' })
    expect(findings.map(item => item.rule)).toContain('packaging-in-prompt')
  })

  it('flags repeated static detail only when a first frame is already supplied', () => {
    const text = '背景是白色工作室，穿着深色西装，人物向前一步'
    expect(checkPrompt(text, { kind: 'video', hasFirstFrame: true }).map(item => item.rule)).toContain('repeated-static-detail')
    expect(checkPrompt(text, { kind: 'video' }).map(item => item.rule)).not.toContain('repeated-static-detail')
  })

  it('flags a subject swap with no rewritten action and accepts one that has it', () => {
    const missing = checkPrompt('展示产品', { kind: 'video', adaptations: [{ at: 7.5, source: '拉开马甲', now: '' }] })
    expect(missing.map(item => item.rule)).toContain('adaptation-conflict')
    const fixed = checkPrompt('展示产品', { kind: 'video', adaptations: [{ at: 7.5, source: '拉开马甲', now: '轻捏胸口面料向外微提' }] })
    expect(fixed.map(item => item.rule)).not.toContain('adaptation-conflict')
  })

  it('reports an empty prompt as such', () => {
    expect(checkPrompt('   ', { kind: 'image' })).toEqual([expect.objectContaining({ rule: 'empty' })])
  })
})

describe('adaptationAllowed', () => {
  it('lists exactly the checks that failed', () => {
    expect(adaptationAllowed({ hasPart: true, stateAllows: true, materialFits: true })).toEqual({ allowed: true, failed: [] })
    const result = adaptationAllowed({ hasPart: false, stateAllows: true, materialFits: false })
    expect(result.allowed).toBe(false)
    expect(result.failed).toEqual(['新主体没有这个部件', '材质/重量不匹配'])
  })
})
