import { describe, expect, it } from 'vitest'
import { chunkText, detectSummaryFormat, planSummary } from '../../src/daily/office/summary.ts'

const long = [
  '# 年度经营分析',
  '2026 年公司收入 1.2 亿元，同比增长百分之二十。',
  '',
  '## 风险',
  '应收账款周转天数上升到 95 天，需要关注现金流。客户 A 欠款 300 万元。',
  '',
  '## 计划',
  '下季度必须压缩费用，目标下降百分之十。请财务部在 12 月 31 日前完成预算调整。',
  '',
  '## 补充说明',
  Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 条补充：本段用于把文本拉长，包含足够的词数以便走到通用分支。`).join(''),
].join('\n')

describe('summary planning', () => {
  it('auto-detects the format from content', () => {
    expect(detectSummaryFormat('很短的一段话。').format).toBe('tldr')
    expect(detectSummaryFormat('From: a@b.com\nSubject: 合同\n正文').format).toBe('email')
    expect(detectSummaryFormat('参会人员：张三\n[00:12] 发言人：开始讨论').format).toBe('meeting')
    expect(detectSummaryFormat('第1章 起步\n内容').format).toBe('chapter')
    expect(detectSummaryFormat(Array.from({ length: 8 }, () => '请于周五前提交材料，负责人：李四，务必完成复核。').join('')).format).toBe('action-items')
    expect(detectSummaryFormat(long).format).toBe('action-items')
    expect(detectSummaryFormat(long + '\n' + '补充说明。'.repeat(400)).format).toBe('executive')
  })

  it('honours an explicit format and length', () => {
    const plan = planSummary({ text: long, format: 'executive', length: 500, language: '英文', focus: '风险' })
    expect(plan.format).toBe('executive')
    expect(plan.detectedBy).toBe('用户指定')
    expect(plan.targetWords).toBe(500)
    expect(plan.prompt).toContain('英文')
    expect(plan.prompt).toContain('重点关注：风险')
    expect(plan.prompt).toContain('概览、关键发现、影响、建议')
    expect(plan.outline).toEqual(expect.arrayContaining(['年度经营分析', '风险', '计划']))
    expect(plan.stats.originalWords).toBeGreaterThan(50)
  })

  it('rejects empty input and clamps lengths', () => {
    expect(() => planSummary({ text: '   ' })).toThrow('请先粘贴或选择要摘要的内容')
    expect(planSummary({ text: long, format: 'bullets', length: 1 }).targetWords).toBe(20)
    expect(planSummary({ text: long, format: 'bullets', length: 99_999 }).targetWords).toBe(4000)
  })

  it('chunks long text on paragraph boundaries and reports chunking', () => {
    const many = Array.from({ length: 40 }, (_, index) => `第 ${index} 段：${'内容'.repeat(200)}`).join('\n\n')
    const chunks = chunkText(many, 3000)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every(chunk => chunk.text.length <= 3000)).toBe(true)
    const plan = planSummary({ text: many })
    expect(plan.chunked).toBe(true)
    expect(plan.prompt).toContain(`已分 ${plan.chunks.length} 块`)
  })

  it('splits an oversized single paragraph by sentences', () => {
    const huge = Array.from({ length: 200 }, (_, index) => `第 ${index} 句话的内容比较长一些。`).join('')
    const chunks = chunkText(huge, 500)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every(chunk => chunk.text.length <= 500)).toBe(true)
    expect(chunks.map(chunk => chunk.text).join('')).toContain('第 199 句')
  })
})
