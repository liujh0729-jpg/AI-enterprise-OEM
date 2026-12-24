import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { DailyService } from '../../src/daily/service.ts'

let dir = ''
let service: DailyService
let replies: string[]
let complete: ReturnType<typeof vi.fn>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cross-summary-'))
  replies = ['第一份摘要。', '第二份摘要。', '综合结论。']
  complete = vi.fn(async () => replies.shift() ?? '')
  const llm: LlmRunner = {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: complete as never,
    json: vi.fn(async () => ({})),
  }
  service = await DailyService.create({
    llm,
    web: { search: async () => ({ rows: [], warnings: [] }) } as never,
    knowledge: () => '',
    knowledgeProjects: () => [],
    skills: { list: async () => [], get: async () => undefined },
  })
  for (const title of ['甲方案', '乙方案', '无关文档']) {
    const doc = await service.word.create({ title })
    await service.word.importText(doc.id, { text: `${title}：现金流测算与回款周期。`, format: 'markdown' })
  }
})

afterEach(async () => {
  service.dispose()
  await rm(dir, { recursive: true, force: true })
})

describe('cross document summary', () => {
  it('summarises each matching document and an overall conclusion', async () => {
    const result = await service.crossDocumentSummary({ query: '现金流', maxDocs: 2 })
    expect(result.documents).toHaveLength(2)
    expect(result.documents.map(item => item.summary)).toEqual(['第一份摘要。', '第二份摘要。'])
    expect(result.overall).toBe('综合结论。')
    expect(result.matched).toBeGreaterThanOrEqual(2)
    expect(complete).toHaveBeenCalledTimes(3)
    // 每份文档单独总结，综合结论基于摘要。
    const overallPrompt = (complete.mock.calls[2] as unknown as string[])[0] as unknown as { user: string }
    expect(overallPrompt.user).toContain('第一份摘要。')
    expect(overallPrompt.user).toContain('第二份摘要。')
  })

  it('returns an empty summary when nothing matches', async () => {
    const result = await service.crossDocumentSummary({ query: '量子芯片良率' })
    expect(result.documents).toEqual([])
    expect(result.overall).toContain('没有找到')
    expect(complete).not.toHaveBeenCalled()
  })
})
