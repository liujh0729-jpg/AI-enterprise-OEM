import { describe, expect, it } from 'vitest'
import {
  CN_FONT_SIZES,
  DEFAULT_SENSITIVE_RULES,
  GONGWEN_TYPES,
  layoutGongwen,
  previewSensitive,
} from '../../src/daily/office/gongwen.ts'

describe('gongwen layout', () => {
  it('classifies title, main recipient, body, signature and date', () => {
    const layout = layoutGongwen([
      '关于进一步加强智慧园区建设的通知',
      '各有关单位：',
      '为推进园区建设，现将有关事项通知如下。',
      '一、总体要求',
      '（一）坚持统筹规划。',
      '1. 完善基础设施。',
      '附件：建设任务清单',
      '（此件公开发布）',
      '智慧园区管理委员会',
      '2026年12月21日',
    ])
    expect(layout.standard).toBe('GB/T 9704-2012')
    expect(layout.docType).toBe('通知')
    expect(layout.page).toMatchObject({ marginTop: 37, marginLeft: 28 })
    const roles = layout.paragraphs.map(paragraph => paragraph.role)
    expect(roles[0]).toBe('title')
    expect(roles[1]).toBe('mainSend')
    expect(roles).toContain('attachment')
    expect(roles).toContain('annotation')
    expect(roles).toContain('signature')
    expect(roles[roles.length - 1]).toBe('date')
    expect(layout.counts.body).toBeGreaterThanOrEqual(4)
  })

  it('applies the font hierarchy to numbered sections', () => {
    const layout = layoutGongwen(['标题通知', '正文。', '一、一级', '（一）二级', '1. 三级'])
    const byText = new Map(layout.paragraphs.map(paragraph => [paragraph.text, paragraph]))
    expect(byText.get('一、一级')).toMatchObject({ font: '黑体', bold: true, size: '三号' })
    expect(byText.get('（一）二级')).toMatchObject({ font: '楷体_GB2312', bold: false })
    expect(byText.get('1. 三级')).toMatchObject({ font: '仿宋_GB2312', bold: true })
    expect(byText.get('正文。')?.firstLineIndent).toBe(2)
  })

  it('skips blank paragraphs by default and keeps them on request', () => {
    expect(layoutGongwen(['标题', '', '正文']).paragraphs).toHaveLength(2)
    expect(layoutGongwen(['标题', '', '正文'], { includeBlank: true }).paragraphs.map(paragraph => paragraph.role)).toEqual(['title', 'blank', 'body'])
  })

  it('knows the standard document types and font sizes', () => {
    expect(GONGWEN_TYPES).toContain('纪要')
    expect(CN_FONT_SIZES['三号']).toBe(16)
    expect(CN_FONT_SIZES['二号']).toBe(22)
  })
})

describe('sensitive preview', () => {
  const text = '联系人张三，手机号 13800138000，身份证 110101199001011234，邮箱 a.b@example.com。'

  it('finds phone, id card and email with masked samples', () => {
    const preview = previewSensitive(text)
    expect(preview.byRule).toMatchObject({ phone: 1, id_card: 1, email: 1 })
    expect(preview.matches.find(match => match.rule === 'phone')?.sample).toBe('13*******00')
    expect(preview.masked).toContain('███████████')
    expect(preview.masked).not.toContain('13800138000')
    expect(preview.masked).toContain('联系人张三')
  })

  it('keeps the longest match when rules overlap', () => {
    const preview = previewSensitive('卡号 6222020200112233445', [
      { name: 'short', label: '短', pattern: /\d{6}/g, severity: 'medium' },
      { name: 'long', label: '长', pattern: /\d{10,}/g, severity: 'high' },
    ])
    expect(preview.matches).toHaveLength(1)
    expect(preview.matches[0]?.rule).toBe('long')
  })

  it('supports custom rules, empty text and a match cap', () => {
    expect(previewSensitive('', DEFAULT_SENSITIVE_RULES)).toMatchObject({ total: 0, masked: '' })
    expect(previewSensitive('工号 A001 与 A002', [{ name: 'emp', label: '工号', pattern: /A\d{3}/g, severity: 'medium' }]).total).toBe(2)
    const many = previewSensitive('1 2 3 4', [{ name: 'n', label: '数字', pattern: /\d/g, severity: 'medium' }], { maxMatches: 2 })
    expect(many.total).toBe(4)
    expect(many.matches).toHaveLength(2)
  })
})
