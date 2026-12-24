import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { WordService } from '../../src/daily/word-service.ts'
import { detectAiTone } from '../../src/daily/office/ai-tone.ts'
import type { WordDoc, WordParagraphBlock } from '../../src/daily/word-types.ts'

let dir = ''
let reply = ''
let completeMock: ReturnType<typeof vi.fn>

function makeLlm(): LlmRunner {
  completeMock = vi.fn(async () => reply)
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: completeMock as LlmRunner['complete'],
    json: vi.fn(async () => ({})),
  }
}

function paragraph(id: string, text: string): WordParagraphBlock {
  return { id, type: 'paragraph', style: 'normal', runs: [{ text }] }
}

function makeDoc(): WordDoc {
  return {
    id: 1, title: '测试', createdAt: '', updatedAt: '',
    page: { size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 },
    blocks: [
      paragraph('p1', '说白了，这不是技术问题，而是认知问题。'),
      paragraph('p2', '问题：我们需要一个更清晰的实施方案，提升效率、降低成本、优化体验。'),
      paragraph('p3', '对于早期团队来说，当用户打开页面时，采用这种方式就可以提升体验。'),
      paragraph('p4', '这意味着团队需要重新梳理流程——然后继续推进；这不是一个简单的任务。'),
      paragraph('p5', '系统像一位耐心的导师，帮助团队完成审核。'),
    ],
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ai-tone-'))
  reply = ''
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('AI tone detection', () => {
  it('classifies mechanical, suggestion, distribution, punctuation and human-review issues', () => {
    const report = detectAiTone(makeDoc())
    expect(report.counts.A).toBeGreaterThanOrEqual(4)
    expect(report.counts.B).toBeGreaterThan(0)
    expect(report.counts.F).toBeGreaterThanOrEqual(2)
    expect(report.counts.H).toBeGreaterThanOrEqual(1)
    expect(report.counts.X).toBeGreaterThanOrEqual(1)
    expect(report.score).toBeGreaterThan(20)
    expect(report.issues.some(issue => issue.code === 'A_PROMPT_COLON' && issue.blockId === 'p2')).toBe(true)
    expect(report.issues.some(issue => issue.code === 'A_CONTRAST_FRAME')).toBe(true)
    expect(report.issues.some(issue => issue.code === 'H_PERSONIFICATION')).toBe(true)
    expect(report.metrics.dashCount).toBeGreaterThanOrEqual(1)
  })

  it('covers the extended humanizer rules without over-flagging normal prose', () => {
    const doc: WordDoc = {
      ...makeDoc(),
      blocks: [
        paragraph('r1', '这叫什么？这叫责任的转嫁。'),
        paragraph('r2', '你以为孩子是在写作业，实际上他刷起了短视频。'),
        paragraph('r3', '值得注意的是，这个方案还可以。'),
        paragraph('r4', '不是英雄。不是圣人。只是普通人。'),
        paragraph('r5', '他极其冷静，极其克制，极其准确地完成了任务。'),
        paragraph('r6', '我给大家翻译成大白话，再扒一扒它的原理。'),
        paragraph('r7', '我们进行文件清理操作，并执行参数传递处理。'),
        paragraph('r8', '今天天气不错，我们去公园散步。'),
      ],
    }
    const report = detectAiTone(doc)
    const codes = (blockId: string): string[] => report.issues.filter(issue => issue.blockId === blockId).map(issue => issue.code)
    expect(codes('r1')).toContain('A_RHETORICAL_QUESTION')
    expect(codes('r2')).toContain('A_YOU_THINK')
    expect(codes('r3')).toContain('A_FAKE_MARKER')
    expect(codes('r4')).toContain('A_NNY')
    expect(codes('r5')).toContain('B_STACKED_ADVERB')
    expect(codes('r6')).toContain('B_FLIPPANT')
    expect(codes('r7')).toContain('B_NOMINALIZATION')
    expect(codes('r8')).toEqual([])
  })
})

describe('AI tone rewrite', () => {
  it('rewrites targeted blocks through the model, records history and re-detects', async () => {
    const llm = makeLlm()
    const service = new WordService({ llm, knowledge: () => '', skill: async () => '' }, join(dir, 'tone.json'))
    await service.init()
    const created = await service.create({ title: '改稿' })
    await service.replaceBlocks(created.id, { blocks: makeDoc().blocks })
    reply = JSON.stringify({
      blocks: [
        { blockId: 'p1', text: '技术问题背后是认知问题。' },
        { blockId: 'p2', text: '我们需要一个更清晰的实施方案，提升效率、降低成本并优化体验。' },
        { blockId: 'p3', text: '早期团队在用户打开页面时就能感受到体验提升。' },
        { blockId: 'p4', text: '团队需要重新梳理流程。' },
      ],
    })
    const result = await service.rewriteAiTone(created.id, { levels: ['A', 'B', 'F'] })
    expect(result.dryRun).toBe(false)
    expect(result.changes.length).toBeGreaterThanOrEqual(4)
    expect(result.doc.blocks.find(block => block.id === 'p1')?.type).toBe('paragraph')
    const p1 = result.doc.blocks.find(block => block.id === 'p1') as WordParagraphBlock
    expect(p1.runs.map(run => run.text).join('')).toBe('技术问题背后是认知问题。')
    expect(result.reportAfter.counts.A).toBeLessThan(result.reportBefore.counts.A)

    const undone = await service.undo(created.id)
    const restored = undone.blocks.find(block => block.id === 'p1') as WordParagraphBlock
    expect(restored.runs[0]?.text).toContain('说白了')
  })

  it('supports dryRun without writing to storage', async () => {
    const llm = makeLlm()
    const service = new WordService({ llm, knowledge: () => '', skill: async () => '' }, join(dir, 'tone-dry.json'))
    await service.init()
    const created = await service.create({ title: '预览' })
    await service.replaceBlocks(created.id, { blocks: [paragraph('p1', '说白了，这个功能很好用。')] })
    reply = JSON.stringify({ blocks: [{ blockId: 'p1', text: '这个功能很好用。' }] })
    const result = await service.rewriteAiTone(created.id, { dryRun: true, levels: ['A'] })
    expect(result.dryRun).toBe(true)
    expect(result.previewDoc?.blocks[0]).toMatchObject({ runs: [{ text: '这个功能很好用。' }] })
    const stored = service.get(created.id).blocks[0] as WordParagraphBlock
    expect(stored.runs[0]?.text).toContain('说白了')
  })
})
