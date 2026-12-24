import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { DailyService } from '../../src/daily/service.ts'

let dir = ''
let service: DailyService
let complete: ReturnType<typeof vi.fn>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'article-gen-'))
  complete = vi.fn(async () => '```markdown\n# 利率下行改变银行盈利结构\n\n开篇抓手。\n\n## 净息差收窄是结构性的\n\n正文一。\n\n## 中间业务成为新支点\n\n正文二。\n```')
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
})

afterEach(async () => {
  service.dispose()
  await rm(dir, { recursive: true, force: true })
})

describe('article generation', () => {
  it('writes the model reply into a new Word document as markdown blocks', async () => {
    const result = await service.generateArticle('利率下行对银行的影响', '净息差')
    expect(complete).toHaveBeenCalledOnce()
    const prompt = (complete.mock.calls[0] as string[])[0] as unknown as { user: string }
    expect(prompt.user).toContain('利率下行对银行的影响')
    expect(prompt.user).toContain('净息差')
    expect(result.doc.title).toBe('利率下行对银行的影响')
    expect(result.words).toBeGreaterThan(10)
    const texts = result.doc.blocks.filter(block => block.type === 'paragraph').map(block => (block.type === 'paragraph' ? block.runs.map(run => run.text).join('') : ''))
    expect(texts.some(text => text.includes('利率下行改变银行盈利结构'))).toBe(true)
    // 代码围栏被剥掉，不会作为正文写入。
    expect(texts.some(text => text.includes('```'))).toBe(false)
  })

  it('rejects an empty topic without calling the model', async () => {
    await expect(service.generateArticle('   ')).rejects.toThrow('选题')
    expect(complete).not.toHaveBeenCalled()
  })
})
