import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { DEFAULT_SLIDE_PROMPT, PptService, parsePptOutline, parseSlideContent } from '../../src/daily/ppt-service.ts'
import { PPT_STYLES } from '../../src/daily/ppt-styles.ts'
import { buildPptx } from '../../src/daily/pptx.ts'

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

describe('ppt service', () => {
  it('creates a project and parses the outline from the model reply', async () => {
    const project = await service.create({ title: '季度汇报', sourceText: '营收增长，毛利稳定', styleId: 'editorial', pageTarget: 8 })
    expect(project.styleId).toBe('editorial')
    const outlined = await service.outline(project.id, {})
    expect(outlined.title).toBe('季度经营汇报')
    expect(outlined.audience).toBe('管理层')
    expect(outlined.slides.map(slide => slide.kind)).toEqual(['cover', 'content'])
    expect(outlined.slides[0]?.prompt).toBe(DEFAULT_SLIDE_PROMPT)
    expect(outlined.outlineConfirmed).toBe(false)
  })

  it('falls back to a cover slide when the model returns no outline', async () => {
    service = new PptService({ llm: makeLlm(['不是 JSON']), knowledge: () => '', skill: async () => '' }, join(dir, 'ppt.json'))
    await service.init()
    const project = await service.create({ title: '兜底', sourceText: '素材' })
    const outlined = await service.outline(project.id, {})
    expect(outlined.slides).toHaveLength(1)
    expect(outlined.slides[0]?.kind).toBe('cover')
  })

  it('requires confirmation and injects bound skill and knowledge on generation', async () => {
    const project = await service.create({ sourceText: '素材' })
    const outlined = await service.outline(project.id, {})
    const slide = outlined.slides[1]
    if (!slide) throw new Error('slide missing')
    await expect(service.generateSlide(project.id, slide.id)).rejects.toThrow('确认大纲')

    await service.saveOutline(project.id, {
      slides: outlined.slides.map(item => (item.id === slide.id ? { ...item, skills: ['deck-writer'], knowledge: ['经营库'] } : item)),
      confirm: true,
    })
    const generated = await service.generateSlide(project.id, slide.id)
    expect(generated.slides[1]?.status).toBe('done')
    expect(generated.slides[1]?.content?.bullets).toHaveLength(3)
    const call = completeMock.mock.calls.at(-1)?.[0]
    expect(call?.system).toContain('技能：数字先行')
    expect(call?.system).toContain('知识：上季度营收 1016 万')
  })

  it('records a failed slide without losing the project', async () => {
    const project = await service.create({ sourceText: '素材' })
    const outlined = await service.outline(project.id, {})
    await service.saveOutline(project.id, { slides: outlined.slides, confirm: true })
    const slide = outlined.slides[1]
    if (!slide) throw new Error('slide missing')
    completeMock.mockRejectedValueOnce(new Error('模型超时'))
    await expect(service.generateSlide(project.id, slide.id)).rejects.toThrow('模型超时')
    expect(service.get(project.id).slides[1]?.status).toBe('failed')
  })

  it('exports PPTX bytes and Markdown', async () => {
    const project = await service.create({ title: '导出演示', sourceText: '素材' })
    const outlined = await service.outline(project.id, {})
    await service.saveOutline(project.id, { slides: outlined.slides, confirm: true })
    const slide = service.get(project.id).slides[1]
    if (!slide) throw new Error('slide missing')
    await service.generateSlide(project.id, slide.id)
    const pptx = service.export(project.id, 'pptx')
    // 大纲采纳模型给出的演示标题
    expect(pptx.filename).toBe('季度经营汇报.pptx')
    expect([...(pptx.body as Uint8Array).slice(0, 4)]).toEqual([0x50, 0x4B, 0x03, 0x04])
    const md = service.export(project.id, 'markdown')
    expect(String(md.body)).toContain('营收 1200 万')
  })

  it('keeps generated content when the outline is edited', async () => {
    const project = await service.create({ sourceText: '素材' })
    const outlined = await service.outline(project.id, {})
    await service.saveOutline(project.id, { slides: outlined.slides, confirm: true })
    const slide = outlined.slides[1]
    if (!slide) throw new Error('slide missing')
    await service.generateSlide(project.id, slide.id)
    const current = service.get(project.id)
    const edited = await service.saveOutline(project.id, { slides: current.slides.map(item => ({ ...item, title: item.title + '（改）' })) })
    expect(edited.slides[1]?.title).toContain('（改）')
    expect(edited.slides[1]?.content?.bullets).toHaveLength(3)
  })

  it('builds a valid PPTX package for every style', () => {
    for (const style of PPT_STYLES) {
      const bytes = buildPptx([{ kind: 'cover', title: 'A' }, { kind: 'content', title: 'B', bullets: ['x'] }], style)
      const text = Buffer.from(bytes).toString('latin1')
      expect(text).toContain('ppt/presentation.xml')
      expect(text).toContain('ppt/slides/slide2.xml')
    }
  })

  it('parses slide content tolerantly', () => {
    expect(parseSlideContent('```json\n{"title":"T","bullets":["a","",3],"left":{"heading":"L","bullets":["l1"]}}\n```')).toEqual({
      title: 'T',
      bullets: ['a'],
      left: { heading: 'L', bullets: ['l1'] },
    })
    expect(parseOutlineLike('无 JSON')).toEqual({ title: '', audience: '', slides: [] })
  })
})

function parseOutlineLike(reply: string) {
  return parsePptOutline(reply)
}
