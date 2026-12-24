import { describe, expect, it } from 'vitest'
import { articlePrompt, judgeSubtitle, judgeTitle, reviewArticle } from '../../src/daily/office/article.ts'

const good = {
  title: '提价未传导至利润：经销商库存周期拉长了三个季度',
  body: [
    '公司公告显示，12 个月内第三次调整业绩指引，而可比公司同期平均调整 0.8 次。',
    '',
    '## 经销商库存消化周期约 90 天，提价传导被推迟',
    '提价传导到利润通常需要 3-6 个月，因为经销商库存消化周期约 90 天（据公司年报口径）。',
    '第一季度营收增速 20%，若全年维持同节奏，全年增速接近 20% 但二季度有补库存效应，高基数下大概率回落。',
    '',
    '## 经营性现金流连续三年为负，资本开支仍未收缩',
    '过去三年经营性现金流累计净流出 47 亿元，同期资本开支维持每年 15 亿元以上（据 2025 年报）。',
    '股价下跌的直接触发因素是业绩低于预期（公司公告已确认），市场对战略调整的担忧可能是放大因素。',
  ].join('\n'),
}

describe('article review', () => {
  it('accepts a well-formed financial article', () => {
    const report = reviewArticle(good)
    expect(report.titleOk).toBe(true)
    expect(report.subtitleCount).toBe(2)
    expect(report.issues.filter(issue => issue.severity === 'error')).toEqual([])
    expect(report.score).toBeGreaterThanOrEqual(90)
    expect(report.paragraphs).toBeGreaterThan(0)
  })

  it('rejects hype, question and advice titles', () => {
    expect(judgeTitle('重磅！行业迎来深刻变革').ok).toBe(false)
    expect(judgeTitle('白酒行业怎么了？').ok).toBe(false)
    expect(judgeTitle('强烈推荐买入某公司').ok).toBe(false)
    expect(judgeTitle('营业收入增速回落，现金流却转正').ok).toBe(true)
  })

  it('flags topic-label subtitles', () => {
    expect(judgeSubtitle('市场分析').ok).toBe(false)
    expect(judgeSubtitle('超额从哪来？').ok).toBe(false)
    expect(judgeSubtitle('库存周期拉长导致提价传导推迟').ok).toBe(true)
  })

  it('reports overlong paragraphs, empty phrases and compliance risks', () => {
    const body = '## 一\n' + '这是一个很长的段落，内容反复出现。'.repeat(20) + '\n\n众所周知，建议买入。'
    const report = reviewArticle({ title: '某公司分析', body })
    const kinds = report.issues.map(issue => issue.kind)
    expect(kinds).toContain('段落')
    expect(kinds).toContain('AI 味')
    expect(kinds).toContain('合规')
    expect(report.issues.find(issue => issue.kind === '合规')?.severity).toBe('error')
  })

  it('enforces the 4000-word ceiling and requests data evidence', () => {
    const body = '## 一\n' + '数据很多。'.repeat(1500) + '\n\n## 二\n没有数字。'
    const report = reviewArticle({ title: '标题有判断：增速回落', body })
    expect(report.words).toBeGreaterThan(4000)
    expect(report.issues.map(issue => issue.kind)).toContain('字数')
  })

  it('builds a writer prompt with structure and discipline rules', () => {
    const prompt = articlePrompt('消费降级', '从数据看真相')
    expect(prompt).toContain('消费降级')
    expect(prompt).toContain('从数据看真相')
    expect(prompt).toContain('不超过 4000 字')
    expect(prompt).toContain('恰好 2 个 `## 小标题`')
    expect(prompt).toContain('因果要给机制')
  })
})
