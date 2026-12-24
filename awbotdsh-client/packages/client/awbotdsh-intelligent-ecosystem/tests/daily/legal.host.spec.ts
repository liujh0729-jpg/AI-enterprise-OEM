import { describe, expect, it } from 'vitest'
import {
  detectCause,
  draftLawsuit,
  GENERAL_TEMPLATE,
  LAWSUIT_CAUSES,
  lawsuitTemplates,
  LEGAL_DISCLAIMER,
  templateFields,
} from '../../src/daily/office/legal.ts'

describe('lawsuit drafting', () => {
  it('lists a template per known cause plus the general one', () => {
    const templates = lawsuitTemplates()
    expect(templates[0]).toBe(GENERAL_TEMPLATE)
    expect(templates).toHaveLength(LAWSUIT_CAUSES.length + 1)
    expect(templateFields()).toEqual(expect.arrayContaining(['原告姓名', '诉讼请求', '事实和理由', '受理法院']))
  })

  it('detects the cause from keywords', () => {
    expect(detectCause('朋友借了我五万，有借条，到期不还款')).toBe('民间借贷纠纷')
    expect(detectCause('公司拖欠工资和加班费')).toBe('劳动合同纠纷')
    expect(detectCause('完全没有线索的一段话')).toBe('')
  })

  it('fills a template and lists missing elements', () => {
    const draft = draftLawsuit({
      cause: '民间借贷纠纷',
      details: {
        原告姓名: '张三', 性别: '男', 出生日期: '1990年1月1日', 民族: '汉族', 住址: '上海市某区',
        联系电话: '13800138000', 被告姓名: '李四', 被告信息: '男，住上海市某区',
        诉讼请求: '请求判令被告偿还借款 5 万元及利息。', 事实和理由: '2025年1月被告借款 5 万元，出具借条，至今未还。',
        证据: '借条一张、银行转账记录。', 受理法院: '上海市某区', 具状人: '张三', 日期: '2026年12月21日',
      },
    })
    expect(draft.cause).toBe('民间借贷纠纷')
    expect(draft.missing).toEqual([])
    expect(draft.text).toContain('原告：张三')
    expect(draft.text).toContain(LEGAL_DISCLAIMER)
    expect(draft.issues.map(issue => issue.kind)).not.toContain('要素缺失')
    expect(draft.issues.find(issue => issue.kind === '金额')?.severity).toBe('info')
  })

  it('keeps placeholders and reports missing elements as errors', () => {
    const draft = draftLawsuit({ description: '离婚，孩子抚养权，夫妻共同财产' })
    expect(draft.cause).toBe('离婚纠纷')
    expect(draft.missing).toContain('原告姓名')
    expect(draft.text).toContain('【原告姓名】')
    expect(draft.issues.find(issue => issue.kind === '要素缺失')?.severity).toBe('error')
    expect(draft.issues.find(issue => issue.kind === '占位符')).toBeTruthy()
    expect(draft.issues.find(issue => issue.kind === '证据')).toBeTruthy()
  })

  it('falls back to the general template for unknown causes', () => {
    const draft = draftLawsuit({ cause: '不存在的案由', details: { 原告姓名: '王五' } })
    expect(draft.templateId).toBe('general')
    expect(draft.cause).toBe('不存在的案由')
  })
})
