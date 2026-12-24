import { describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { bidMarkdown, bidReviewMarkdown, exportBidReview, parseBidReview } from '../../src/daily/bid-review-service.ts'
import { awardOverview, inferProfile, matchTenderRow, matchTenderRows } from '../../src/daily/tender-service.ts'
import { diffReviews } from '../../src/daily/tender-review-service.ts'
import type { BidProject, TenderReview, TenderRow } from '../../src/daily/types.ts'

function llmReturning(reply: string): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: vi.fn(async () => reply),
    json: vi.fn(async () => JSON.parse('{}') as unknown),
  }
}

const project: BidProject = {
  id: 1,
  title: '智慧园区投标',
  tenderText: '招标文件要求具备资质 A，技术分 60',
  requirements: '资质 A；技术分 60',
  targetMin: 0,
  targetMax: 0,
  outlineSource: 'extracted',
  outlineConfirmed: true,
  sections: [
    { id: 's1', title: '技术方案', level: 1, weight: 5, targetChars: 0, prompt: '', skills: [], knowledge: [], content: '我们的技术方案正文', status: 'done', error: '', updatedAt: '' },
    { id: 's2', title: '商务部分', level: 1, weight: 3, targetChars: 0, prompt: '', skills: [], knowledge: [], content: '', status: 'pending', error: '', updatedAt: '' },
  ],
  review: null,
  model: '',
  createdAt: '',
  updatedAt: '',
}

const bidReviewReply = JSON.stringify({
  score: 78,
  dimensions: [{ name: '合规性', score: 80, note: '基本响应' }],
  issues: [
    { kind: '核对', severity: '提示', location: '目录', detail: '目录页码待更新', suggestion: '重新生成目录' },
    { kind: '合规', severity: '致命', location: '资格证明', detail: '缺少资质 A 证明', suggestion: '补充证明材料' },
  ],
  conclusion: '先补资质证明',
})

describe('bid review service', () => {
  it('builds a full markdown of the bid with ungenerated sections marked', () => {
    const markdown = bidMarkdown(project)
    expect(markdown).toContain('我们的技术方案正文')
    expect(markdown).toContain('（本章尚未生成）')
  })

  it('parses the review reply and sorts issues by severity', () => {
    const parsed = parseBidReview(bidReviewReply)
    if (!parsed) throw new Error('parse failed')
    expect(parsed.score).toBe(78)
    expect(parsed.issues.map(item => item.severity)).toEqual(['致命', '提示'])
    expect(parsed.dimensions[0]?.name).toBe('合规性')
  })

  it('clamps scores and rejects non-JSON replies', () => {
    expect(parseBidReview('{"score": 250}')?.score).toBe(100)
    expect(parseBidReview('无 JSON')).toBeNull()
  })

  it('renders the review report', () => {
    const reviewed: BidProject = { ...project, review: { ...(parseBidReview(bidReviewReply) ?? { score: 0, dimensions: [], issues: [], conclusion: '' }), createdAt: 'now' } }
    const markdown = bidReviewMarkdown(reviewed)
    expect(markdown).toContain('综合得分：78 / 100')
    expect(markdown).toContain('缺少资质 A 证明')
  })

  it('never fabricates a review without a model reply', () => {
    expect(parseBidReview('')).toBeNull()
    expect(llmReturning('').complete).toBeDefined()
  })

  it('sanitizes review export filenames for reserved device names', () => {
    const reviewed: BidProject = { ...project, title: 'AUX', review: { ...(parseBidReview(bidReviewReply) ?? { score: 0, dimensions: [], issues: [], conclusion: '' }), createdAt: 'now' } }
    expect(exportBidReview(reviewed, 'markdown').filename).toBe('_AUX-质量审查报告.md')
  })
})

const row: TenderRow = {
  projectName: '智慧交通平台建设',
  purchaser: '某局',
  agency: '',
  region: '江苏南京',
  category: '信息系统',
  budget: 300,
  announceAt: '2026-12-01',
  deadline: '2026-12-20',
  sourceName: '中国政府采购网',
  sourceUrl: 'https://example.com/1',
  summary: '智慧交通 软件运维',
  contact: '',
}

describe('tender matching', () => {
  it('scores business, region and budget hits with reasons', () => {
    const matched = matchTenderRow(row, { business: '智慧交通 软件运维', region: '江苏', minBudget: 100, maxBudget: 500 })
    expect(matched.fitScore).toBe(100)
    expect(matched.reasons.join('；')).toContain('业务匹配')
    expect(matched.reasons.join('；')).toContain('地区匹配')
  })

  it('normalizes to provided dimensions only and flags gaps', () => {
    const matched = matchTenderRow({ ...row, budget: null, deadline: '' }, { business: '医疗设备' })
    expect(matched.fitScore).toBe(0)
    expect(matched.toVerify).toContain('公告未给出预算，需进入详情核对')
    expect(matched.toVerify).toContain('未识别投标截止时间，需核对公告原文')
  })

  it('ranks rows by descending fit score', () => {
    const rows = matchTenderRows([{ ...row, projectName: '无关项目', summary: '', category: '' }, row], { business: '智慧交通' })
    expect(rows[0]?.projectName).toBe('智慧交通平台建设')
  })
})

describe('company profile inference', () => {
  it('infers business, region and budget range from records', () => {
    const result = inferProfile('某科技', [
      { projectName: '智慧交通平台', category: '信息系统', region: '江苏', amount: 200 },
      { projectName: '智慧交通运维', category: '信息系统', region: '江苏', amount: 400 },
      { projectName: '数据中台', category: '信息系统', region: '江苏', amount: 300 },
    ])
    expect(result.profile.business).toContain('信息系统')
    expect(result.profile.region).toBe('江苏')
    expect(result.profile.minBudget).toBe(150)
    expect(result.profile.maxBudget).toBe(600)
    expect(result.evidence.length).toBeGreaterThan(0)
    expect(result.caveats).toEqual([])
  })

  it('reports caveats instead of guessing when records are thin', () => {
    const result = inferProfile('某科技', [{ projectName: '单条记录' }])
    expect(result.caveats).toContain('记录少于 3 条，画像仅供参考，建议补充更多中标记录')
    expect(result.caveats).toContain('没有金额数据，未推断金额区间')
    expect(result.profile.minBudget).toBeUndefined()
  })
})

describe('company award overview', () => {
  it('filters by company name and summarizes distributions', () => {
    const overview = awardOverview('智慧', [
      row,
      { ...row, projectName: '智慧校园', region: '浙江', budget: 800, announceAt: '2025-06-01', category: '教育' },
      { ...row, projectName: '无关项目', purchaser: '其他单位', summary: '', budget: 50 },
    ])
    expect(overview.total).toBe(2)
    expect(overview.totalAmount).toBe(1100)
    expect(overview.byYear).toEqual({ '2026': 1, '2025': 1 })
    expect(overview.byRegion.map(item => item.name).sort()).toEqual(['江苏南京', '浙江'])
    expect(overview.byAmount.map(item => item.band)).toContain('100~500 万')
    expect(overview.topProjects[0]?.projectName).toBe('智慧校园')
  })
})

describe('tender review diff', () => {
  function review (requirements: string[], findings: string[], scoring = 'S'): TenderReview {
    return {
      basics: {},
      requirements: requirements.map(text => ({ category: '资格', text, level: '强制' as const })),
      scoring,
      timeline: 'T',
      findings: findings.map(detail => ({ kind: '合规', severity: '严重' as const, location: '', detail, suggestion: '' })),
      conclusion: '',
      createdAt: '',
      updatedAt: '',
    }
  }

  it('lists added and removed requirements and findings', () => {
    const diff = diffReviews(review(['A', 'B'], ['X'], 'S1'), review(['B', 'C'], ['Y'], 'S2'))
    expect(diff.requirements).toEqual({ added: ['C'], removed: ['A'] })
    expect(diff.findings).toEqual({ added: ['合规｜Y'], removed: ['合规｜X'] })
    expect(diff.scoringChanged).toBe(true)
    expect(diff.timelineChanged).toBe(false)
  })

  it('treats a first review as all-added', () => {
    const diff = diffReviews(null, review(['A'], []))
    expect(diff.requirements.added).toEqual(['A'])
  })
})
