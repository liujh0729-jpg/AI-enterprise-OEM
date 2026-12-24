import { describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { TenderService, normalizeTenderRows, parseJsonArray, tenderRowData } from '../../src/daily/tender-service.ts'
import type { TenderSource } from '../../src/daily/types.ts'

const source: TenderSource = { key: 'ccgp', name: '中国政府采购网', url: 'https://www.ccgp.gov.cn/', host: 'ccgp.gov.cn', note: '', builtin: true }

function llmReturning(reply: string): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: vi.fn(async () => reply),
    json: vi.fn(async () => JSON.parse(reply) as unknown),
  }
}

describe('tender row normalization', () => {
  it('maps model fields, converts money to ten-thousand units and dates to ISO days', () => {
    const rows = normalizeTenderRows([
      { projectName: '智慧园区建设', purchaser: '某局', budget: '120万元', announceAt: '2026年12月1日', deadline: '2026-12-20', url: 'https://example.com/1' },
      { title: '无采购人项目', amount: 3500000 },
      { purchaser: '缺项目名' },
    ], source)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ projectName: '智慧园区建设', budget: 120, announceAt: '2026-12-01', deadline: '2026-12-20', sourceName: '中国政府采购网' })
    // 3,500,000 元 = 350 万元
    expect(rows[1]?.budget).toBe(350)
  })

  it('accepts { items } wrappers and drops non-array input', () => {
    expect(normalizeTenderRows({ items: [{ projectName: 'A' }] }, source)).toHaveLength(1)
    expect(normalizeTenderRows('nope', source)).toEqual([])
  })

  it('maps a tender row to table keys shared by local and cloud landing', () => {
    const data = tenderRowData({
      projectName: 'A', purchaser: 'B', agency: '', region: '江苏', category: '', budget: null,
      announceAt: '', deadline: '', sourceName: 's', sourceUrl: 'u', summary: '', contact: '',
    })
    expect(data.project_name).toBe('A')
    expect(data.region).toBe('江苏')
    expect(data.budget).toBeNull()
  })

  it('parses JSON arrays from fenced or noisy replies', () => {
    expect(parseJsonArray('```json\n[{"a":1}]\n```')).toEqual([{ a: 1 }])
    expect(parseJsonArray('前言 [1,2] 后记')).toEqual([1, 2])
    expect(parseJsonArray('没有 JSON')).toEqual([])
  })
})

describe('tender search', () => {
  it('searches each source, extracts rows and dedupes across sources', async () => {
    const web = {
      search: vi.fn(async () => ({ sources: [{ url: 'https://ccgp.gov.cn/notice/1', title: '公告' }] })),
      fetch: vi.fn(async () => ({ statusCode: 200, truncated: false, body: { kind: 'html' as const, content: '<p>招标公告正文</p>' } })),
    }
    const service = new TenderService({ web, llm: llmReturning('[{"projectName":"重复项目","purchaser":"甲"}]') })
    const result = await service.search({ keyword: '智慧', sources: [source, { ...source, key: 'ggzy', name: '全国公共资源交易平台' }] })
    expect(result.rows).toHaveLength(1)
    expect(result.sources.map(stat => stat.rows)).toEqual([1, 0])
    expect(result.rows[0]?.sourceUrl).toBe('https://ccgp.gov.cn/notice/1')
    expect(web.fetch).toHaveBeenCalledTimes(2)
  })

  it('requires a keyword and at least one source', async () => {
    const service = new TenderService({ web: { search: vi.fn(), fetch: vi.fn() }, llm: llmReturning('[]') })
    await expect(service.search({ keyword: '', sources: [source] })).rejects.toThrow('关键词')
    await expect(service.search({ keyword: 'x', sources: [] })).rejects.toThrow('数据源')
  })

  it('records source failures without failing the whole query', async () => {
    const web = {
      search: vi.fn(async () => { throw new Error('搜索不可用') }),
      fetch: vi.fn(),
    }
    const service = new TenderService({ web, llm: llmReturning('[]') })
    const result = await service.search({ keyword: 'x', sources: [source] })
    expect(result.rows).toEqual([])
    expect(result.sources[0]?.error).toBe('搜索不可用')
  })
})
