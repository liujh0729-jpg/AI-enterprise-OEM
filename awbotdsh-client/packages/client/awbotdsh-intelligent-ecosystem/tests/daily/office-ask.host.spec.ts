import { describe, expect, it, vi } from 'vitest'
import { askOfficeDocuments, parseAskReply } from '../../src/daily/office/ask.ts'
import type { LlmRunner } from '../../src/llm.ts'
import type { OfficeSearchHit } from '../../src/daily/office/search.ts'

function makeLlm (reply: string): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: vi.fn(async () => reply),
    json: vi.fn(async () => ({})),
  }
}

const hits: OfficeSearchHit[] = [{
  kind: 'word', id: 1, title: '年度报告', location: '第 2 块', snippet: '…营业收入同比增长百分之二十…',
  text: '本年度营业收入同比增长百分之二十，毛利率提升。', score: 12, updatedAt: '2026-01-01T00:00:00.000Z',
}, {
  kind: 'excel', id: 2, title: '销售台账', location: '销售 第 2 行', snippet: '工业路由器 | 120',
  text: '工业路由器 | 120', score: 8, updatedAt: '2026-01-02T00:00:00.000Z',
}]

describe('office ask', () => {
  it('answers with only validated citations and exposes evidence sources', async () => {
    const llm = makeLlm('```json\n{"answer":"营业收入同比增长百分之二十。","citations":[1,9]}\n```')
    const result = await askOfficeDocuments(llm, '营业收入增长多少？', hits, 5)
    expect(result.answer).toBe('营业收入同比增长百分之二十。')
    expect(result.citations).toEqual([{ ref: 1, kind: 'word', id: 1, title: '年度报告', location: '第 2 块' }])
    expect(result.sources[0]).toMatchObject({ ref: 1, excerpt: '本年度营业收入同比增长百分之二十，毛利率提升。' })
    expect(result.matched).toBe(5)
    const prompt = vi.mocked(llm.complete).mock.calls[0]?.[0]
    expect(prompt?.user).toContain('[1] word#1')
    expect(prompt?.user).toContain('问题：营业收入增长多少？')
  })

  it('short-circuits without calling the model when nothing matched', async () => {
    const llm = makeLlm('{"answer":"x"}')
    const result = await askOfficeDocuments(llm, '不存在的主题', [], 0)
    expect(result.answer).toContain('没有找到')
    expect(llm.complete).not.toHaveBeenCalled()
  })

  it('rejects empty questions and malformed replies', async () => {
    await expect(askOfficeDocuments(makeLlm('{}'), '  ', hits, 2)).rejects.toThrow('question 不能为空')
    expect(() => parseAskReply('没有 JSON')).toThrow('模型没有返回 JSON 回答')
    expect(() => parseAskReply('{"answer":""}')).toThrow('模型回答为空')
  })
})
