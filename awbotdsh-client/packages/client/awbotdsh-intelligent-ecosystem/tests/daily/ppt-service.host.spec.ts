import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { PptService } from '../../src/daily/ppt-service.ts'

let dir = ''
let llm: LlmRunner
let service: PptService
/** complete 的 mock 句柄：直接引用它，避免在断言里取未绑定的 LlmRunner 方法。 */
let completeMock: Mock<LlmRunner['complete']>

function makeLlm(replies: string[]): LlmRunner {
  let index = 0
  completeMock = vi.fn<LlmRunner['complete']>(async () => {
    const reply = replies[index] ?? replies[replies.length - 1] ?? ''
    index += 1
    return reply
  })
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: completeMock,
    json: vi.fn(async () => ({})),
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-ppt-'))
  llm = makeLlm([
    '{"title":"季度经营汇报","audience":"管理层","slides":[{"title":"封面","intent":"主题","kind":"cover"},{"title":"核心指标","intent":"三项指标","kind":"content"}]}',
    '{"title":"核心指标","bullets":["营收 1200 万，同比 +18%","毛利 32%","回款周期 45 天"]}',
  ])
  service = new PptService({
    llm,
    knowledge: () => '知识：上季度营收 1016 万',
    skill: async name => (name === 'deck-writer' ? '技能：数字先行，结论在前' : ''),
  }, join(dir, 'ppt-projects.json'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('ppt service v2', () => {
  it('creates a blank deck with one cover slide', async () => {
    const deck = await service.create({ title: '季度汇报', styleId: 'editorial' })
    expect(deck.title).toBe('季度汇报')
    expect(deck.slides).toHaveLength(1)
    expect(deck.slides[0]?.kind).toBe('cover')
    expect(service.list()[0]).toMatchObject({ id: deck.id, slideCount: 1 })
  })

  it('edits slide elements directly without the model', async () => {
    const deck = await service.create({ title: '手改' })
    const slideId = deck.slides[0]?.id ?? ''
    // 增量补丁：新增一个文本框。
    const addElements = [{ id: 'e1', type: 'text', x: 40, y: 40, w: 300, h: 60, rotation: 0, z: 9, text: '标题',
      style: { fontFamily: 'inherit', fontSize: 28, bold: true, italic: false, underline: false, align: 'left', color: '#111111' } }]
    const saved = await service.updateSlide(deck.id, slideId, { addElements })
    // 新元素写入，封面原有元素保留。
    expect(saved.slides[0]?.elements.some((element: any) => element.id === 'e1' && element.text === '标题')).toBe(true)
    expect(saved.slides[0]?.elements.length).toBeGreaterThanOrEqual(deck.slides[0]?.elements.length ?? 0)
  })

  it('applies an AI instruction with a dry run and records a revision', async () => {
    const deck = await service.create({ title: 'AI 改稿' })
    const slideId = deck.slides[0]?.id ?? ''
    const aiReply = JSON.stringify({
      operations: [{ op: 'addText', slideId, text: 'AI 补充的结论', x: 60, y: 300, w: 400, h: 60 }],
    })
    completeMock.mockImplementationOnce(async () => aiReply)
    const preview = await service.applyInstruction(deck.id, { slideId, instruction: '加一条结论', dryRun: true })
    expect(preview.dryRun).toBe(true)
    expect(service.get(deck.id).slides[0]?.elements).toHaveLength(deck.slides[0]?.elements.length ?? 0)
    completeMock.mockImplementationOnce(async () => aiReply)
    const applied = await service.applyInstruction(deck.id, { slideId, instruction: '加一条结论' })
    expect(applied.dryRun).toBe(false)
    expect(applied.deck.slides[0]?.elements.some((element: any) => element.text === 'AI 补充的结论')).toBe(true)
    expect(service.revisions(deck.id)).toHaveLength(1)
    await service.undo(deck.id)
    expect(service.revisions(deck.id)).toHaveLength(0)
  })

  it('rejects off-whitelist AI operations without writing', async () => {
    const deck = await service.create({ title: '拒绝' })
    completeMock.mockImplementationOnce(async () => JSON.stringify({ operations: [{ op: 'deleteDeck' }] }))
    await expect(service.applyInstruction(deck.id, { instruction: '删掉' })).rejects.toThrow()
    expect(service.get(deck.id).slides).toHaveLength(1)
  })

  it('exports PPTX bytes and Markdown', async () => {
    const deck = await service.create({ title: '导出' })
    const pptx = service.export(deck.id, 'pptx')
    expect(pptx.body).toBeInstanceOf(Uint8Array)
    expect((pptx.body as Uint8Array).length).toBeGreaterThan(100)
    const markdown = service.export(deck.id, 'markdown')
    expect(String(markdown.body)).toContain('导出')
  })

  it('keeps undo/redo bounded and clears redo on a new edit', async () => {
    const deck = await service.create({ title: '历史' })
    const slideId = deck.slides[0]?.id ?? ''
    await service.updateSlide(deck.id, slideId, { speakerNotes: '备注一' })
    await service.undo(deck.id)
    await service.updateSlide(deck.id, slideId, { speakerNotes: '新分支' })
    expect(service.history(deck.id).redo).toBe(0)
  })

  it('marks only the top-of-stack AI revision as revertable after a manual edit', async () => {
    const deck = await service.create({ title: '回退标记' })
    const slideId = deck.slides[0]?.id ?? ''
    const aiReply = JSON.stringify({
      operations: [{ op: 'addText', slideId, text: 'AI 补充', x: 60, y: 300, w: 400, h: 60 }],
    })
    completeMock.mockImplementationOnce(async () => aiReply)
    await service.applyInstruction(deck.id, { slideId, instruction: '加一条结论' })
    expect(service.revisions(deck.id).map(item => item.canRevert)).toEqual([true])
    await service.updateSlide(deck.id, slideId, { speakerNotes: '手动备注' })
    expect(service.revisions(deck.id).map(item => item.canRevert)).toEqual([false])
    await expect(service.undoAi(deck.id)).rejects.toThrow('最近一步不是 AI 修改')
    await service.undo(deck.id)
    expect(service.revisions(deck.id).map(item => item.canRevert)).toEqual([true])
  })
})
