import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { TenderReviewService, parseReview, reviewMarkdown } from '../../src/daily/tender-review-service.ts'

let dir = ''
let service: TenderReviewService

function makeLlm(replies: string[]): LlmRunner {
  let index = 0
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: vi.fn(async () => {
      const reply = replies[index] ?? replies[replies.length - 1] ?? ''
      index += 1
      return reply
    }),
    json: vi.fn(async () => JSON.parse('{}') as unknown),
  }
}

const reviewReply = JSON.stringify({
  basics: { 项目名称: '智慧园区一期', 预算: '500 万元' },
  requirements: [
    { category: '资格条件', text: '须具备信息系统集成资质', level: '强制' },
    { category: '评分办法', text: '技术分 60 分', level: '重要' },
  ],
  scoring: '综合评分法，技术 60 商务 40',
  timeline: '投标截止 2026-12-30',
  findings: [
    { kind: '歧视性', severity: '提示', location: '资格条件', detail: '限定本地企业', suggestion: '删除地区限制' },
    { kind: '合规', severity: '致命', location: '保证金', detail: '保证金比例超过 2%', suggestion: '调整为不超过 2%' },
  ],
  conclusion: '存在实质性风险，需澄清',
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-tender-review-'))
  service = new TenderReviewService({ llm: makeLlm([reviewReply]) }, join(dir, 'tender-reviews.json'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('tender review service', () => {
  it('requires tender text to create a project', () => {
    expect(() => service.create({ tenderText: '   ' })).toThrow('招标文件原文')
  })

  it('parses and audits a tender, sorting findings by severity', async () => {
    const project = await service.create({ title: '一号招标', tenderText: '招标文件全文...' })
    const analyzed = await service.analyze(project.id)
    const review = analyzed.review
    if (!review) throw new Error('review missing')
    expect(review.basics['项目名称']).toBe('智慧园区一期')
    expect(review.requirements.map(item => item.category)).toEqual(['资格条件', '评分办法'])
    expect(review.findings.map(item => item.severity)).toEqual(['致命', '提示'])
    expect(analyzed.model).toBe('p/m')
  })

  it('lists projects with review counters', async () => {
    const project = await service.create({ tenderText: '招标文件' })
    await service.analyze(project.id)
    const [row] = service.list()
    expect(row?.hasReview).toBe(true)
    expect(row?.requirementCount).toBe(2)
    expect(row?.fatalCount).toBe(1)
  })

  it('keeps the previous review when the model reply is unparseable', async () => {
    const project = await service.create({ tenderText: '招标文件' })
    await service.analyze(project.id)
    const broken = new TenderReviewService({ llm: makeLlm(['不是 JSON']) }, join(dir, 'tender-reviews.json'))
    await broken.init()
    await expect(broken.analyze(project.id)).rejects.toThrow('可解析')
    expect(broken.get(project.id).review?.findings).toHaveLength(2)
  })

  it('exports a Markdown report and refuses before analysis', async () => {
    const project = await service.create({ title: '导出招标', tenderText: '招标文件' })
    expect(() => service.export(project.id, 'markdown')).toThrow('审查结果')
    await service.analyze(project.id)
    const report = service.export(project.id, 'markdown')
    expect(report.filename).toBe('导出招标-审查报告.md')
    expect(String(report.body)).toContain('智慧园区一期')
    expect(String(report.body)).toContain('保证金比例超过 2%')
    const word = service.export(project.id, 'word')
    expect(word.filename).toBe('导出招标-审查报告.docx')
    expect([...(word.body as Uint8Array).slice(0, 4)]).toEqual([0x50, 0x4B, 0x03, 0x04])
  })

  it('parses fenced JSON and ignores non-object replies', () => {
    expect(parseReview('```json\n{"conclusion":"ok","findings":[]}\n```')?.conclusion).toBe('ok')
    expect(parseReview('没有 JSON')).toBeNull()
  })

  it('renders a placeholder when there is no review', () => {
    expect(reviewMarkdown({ id: 1, title: 'T', tenderText: '', review: null, previousReview: null, model: '', createdAt: '', updatedAt: '' })).toContain('尚无审查结果')
  })
})

describe('tender review URL import', () => {
  function webWith(body: string, statusCode = 200) {
    return {
      fetch: async () => ({ statusCode, truncated: false, body: { kind: 'html' as const, content: body } }),
      search: async () => ({ sources: [] }),
    }
  }

  it('fetches a public page, strips HTML and creates a project with the source', async () => {
    const imported = new TenderReviewService({
      llm: makeLlm([reviewReply]),
      web: webWith('<html><body><p>招标公告正文</p><p>预算 500 万元</p></body></html>'),
    }, join(dir, 'import.json'))
    await imported.init()
    const project = await imported.importFromUrl({ url: 'https://example.com/notice/1' })
    expect(project.tenderText).toContain('招标公告正文')
    expect(project.tenderText).toContain('来源：https://example.com/notice/1')
    expect(project.tenderText).not.toContain('<p>')
  })

  it('rejects non-http URLs and error pages without creating a project', async () => {
    const rejected = new TenderReviewService({ llm: makeLlm(['']), web: webWith('x') }, join(dir, 'import2.json'))
    await rejected.init()
    await expect(rejected.importFromUrl({ url: 'ftp://example.com/a' })).rejects.toThrow('http')
    const broken = new TenderReviewService({ llm: makeLlm(['']), web: webWith('nope', 404) }, join(dir, 'import3.json'))
    await broken.init()
    await expect(broken.importFromUrl({ url: 'https://example.com/missing' })).rejects.toThrow('404')
    expect(broken.list()).toEqual([])
  })

  it('refuses to import without a web capability', async () => {
    await expect(service.importFromUrl({ url: 'https://example.com/a' })).rejects.toThrow('网页抓取')
  })
})
