/**
 * 编程原则（ub-mode + UX/IxD）：
 * - ub-mode 三阶段原则与 UX/IxD 三层规范都有内容，来源原文完整可用；
 * - 技能名、系统提示段落名与对外载荷一致；
 * - 面板接口 code/principles 返回同一份文本，面板复制任务时可以附带。
 */
import { describe, expect, it } from 'vitest'
import {
  UB_MODE_PRINCIPLES,
  UB_MODE_SECTION_NAME,
  UB_MODE_SKILL_CONTENT,
  UB_MODE_SKILL_NAME,
  UX_IXD_PRINCIPLES,
  UX_IXD_SECTION_NAME,
  UX_IXD_SKILL_CONTENT,
  UX_IXD_SKILL_NAME,
  codingPrinciples,
  ubModePrinciples,
  uxIxdPrinciples,
} from '../src/daily/code/coding-principles.ts'
import { buildRepairPrompt } from '../src/daily/code/self-heal.ts'

describe('编程原则：ub-mode', () => {
  it('covers the three phases and the anti-spaghetti rules', () => {
    expect(UB_MODE_PRINCIPLES).toContain('First Make it Work')
    expect(UB_MODE_PRINCIPLES).toContain('Then Make it Right')
    expect(UB_MODE_PRINCIPLES).toContain('Follow Practice')
    expect(UB_MODE_PRINCIPLES).toContain('一个决策只存在一处')
    expect(UB_MODE_PRINCIPLES).toContain('Test Behavior, Not Implementation')
    expect(UB_MODE_PRINCIPLES).toContain('减少屎山代码')
  })

  it('keeps the original SKILL.md text and notes companion tools are external', () => {
    expect(ubModePrinciples()).toBe(UB_MODE_SKILL_CONTENT)
    expect(UB_MODE_SKILL_CONTENT).toContain('# ub-mode')
    expect(UB_MODE_SKILL_CONTENT).toContain('Laziness Protocol')
    expect(UB_MODE_SKILL_CONTENT).toContain('Companion tools are external')
    expect(UB_MODE_SKILL_CONTENT).not.toContain('${')
  })

  it('uses stable skill and system-prompt section names', () => {
    expect(UB_MODE_SKILL_NAME).toBe('ub-mode')
    expect(UB_MODE_SECTION_NAME).toBe('ub-mode')
  })
})

describe('编程原则：UX/IxD 设计规范', () => {
  it('covers the principle, interaction and specification layers plus the red lines', () => {
    expect(UX_IXD_PRINCIPLES).toContain('原则层（P）')
    expect(UX_IXD_PRINCIPLES).toContain('交互层（I）')
    expect(UX_IXD_PRINCIPLES).toContain('规范层（S）')
    expect(UX_IXD_PRINCIPLES).toContain('P1 以用户为中心')
    expect(UX_IXD_PRINCIPLES).toContain('I3 反馈四级')
    expect(UX_IXD_PRINCIPLES).toContain('S1 设计令牌')
    expect(UX_IXD_PRINCIPLES).toContain('常见判废红线')
    expect(UX_IXD_PRINCIPLES).toContain('S6 AI 与异步能力专项')
  })

  it('keeps the original spec text including the token JSON block', () => {
    expect(uxIxdPrinciples()).toBe(UX_IXD_SKILL_CONTENT)
    expect(UX_IXD_SKILL_CONTENT).toContain('# UX & IxD 设计规范')
    expect(UX_IXD_SKILL_CONTENT).toContain('```json')
    expect(UX_IXD_SKILL_CONTENT).toContain('"brand": { "primary": "#2563EB"')
    expect(UX_IXD_SKILL_CONTENT).toContain('### S6 AI 与异步能力专项')
  })

  it('uses stable skill and system-prompt section names', () => {
    expect(UX_IXD_SKILL_NAME).toBe('ux-ixd-design')
    expect(UX_IXD_SECTION_NAME).toBe('ux-ixd-design')
  })
})

describe('codingPrinciples 载荷', () => {
  it('returns the same texts and skill names used by the system prompt and the panel route', () => {
    const payload = codingPrinciples()
    expect(payload.ubMode).toBe(UB_MODE_PRINCIPLES)
    expect(payload.uxIxd).toBe(UX_IXD_PRINCIPLES)
    expect(payload.ubModeSkill).toBe(UB_MODE_SKILL_NAME)
    expect(payload.uxIxdSkill).toBe(UX_IXD_SKILL_NAME)
  })

  it('is appended to the self-heal repair prompt', () => {
    const prompt = buildRepairPrompt({ module: '模型设置', content: '连接失败' }, '诊断摘要', [])
    expect(prompt).toContain('First Make it Work')
    expect(prompt).toContain('P1 以用户为中心')
    expect(prompt).toContain('只允许修改')
  })
})
