import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { DailyService } from '../../src/daily/service.ts'

let dir = ''
let service: DailyService

function makeLlm(): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: vi.fn(async () => ''),
    json: vi.fn(async () => ({})),
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gongwen-apply-'))
  service = await DailyService.create({
    llm: makeLlm(),
    web: {
      fetch: async () => ({ statusCode: 200, body: { kind: 'html' as const, content: '' }, truncated: false }),
      search: async () => ({ sources: [] }),
    },
    knowledge: () => '',
    knowledgeProjects: () => [],
    skills: { list: async () => [], get: async () => undefined },
  })
})

afterEach(async () => {
  service.dispose()
  await rm(dir, { recursive: true, force: true })
})

describe('gongwen apply', () => {
  it('writes the GB/T 9704 formatting back into the Word document', async () => {
    const doc = await service.word.create({ title: '关于做好年度工作的通知' })
    const text = [
      '关于做好年度工作的通知',
      '各部门：',
      '一、总体要求',
      '请各单位认真组织落实。',
      '二、工作安排',
      '（一）时间安排',
      '第一阶段于三月完成。',
      '某某市人民政府办公室',
      '2026年3月1日',
    ].join('\n')
    await service.word.importText(doc.id, { text, format: 'markdown' })
    const result = await service.applyGongwen(doc.id)
    expect(result.layout.docType).toBe('通知')
    const paragraphs = result.doc.blocks.filter(block => block.type === 'paragraph')
    const title = paragraphs[0]
    expect(title?.type === 'paragraph' ? title.runs[0]?.fontFamily : '').toBe('方正小标宋简体')
    expect(title?.type === 'paragraph' ? title.align : '').toBe('center')
    const body = paragraphs[3]
    expect(body?.type === 'paragraph' ? body.runs[0]?.fontSize : 0).toBe(16)
    expect(body?.type === 'paragraph' ? body.firstLineIndent : 0).toBe(32)
    const signature = paragraphs.find(block => block.type === 'paragraph' && block.runs.some(run => run.text.includes('办公室')))
    expect(signature?.type === 'paragraph' ? signature.align : '').toBe('right')
    const date = paragraphs.find(block => block.type === 'paragraph' && block.runs.some(run => run.text.includes('2026年')))
    expect(date?.type === 'paragraph' ? date.align : '').toBe('right')
    expect(result.doc.page.marginLeft).toBe(79)
    expect(result.doc.page.marginTop).toBe(105)
  })
})
