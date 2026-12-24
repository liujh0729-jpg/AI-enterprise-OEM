import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { BidService, DEFAULT_SECTION_PROMPT, generatedOutline, parseOutline } from '../../src/daily/bid-service.ts'
import type { LlmRunner } from '../../src/llm.ts'

let dir = ''
let service: BidService
let llm: LlmRunner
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
    json: vi.fn(async () => JSON.parse('{}') as unknown),
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-bid-'))
  llm = makeLlm([
    '{"requirements":"需具备信息系统建设资质","sections":[{"title":"技术方案","level":1,"weight":5},{"title":"商务部分","level":1,"weight":3}]}',
    '技术方案正文内容',
    '商务部分正文内容',
  ])
  service = new BidService({
    llm,
    knowledge: () => '知识条目：类似项目业绩',
    skill: async name => (name === 'bid-writer' ? '技能正文：严格应答评分点' : ''),
  }, join(dir, 'bid-projects.json'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('bid service', () => {
  it('creates a project, reads the outline from the tender and allocates target chars by weight', async () => {
    const project = await service.create({ title: '一号标书', tenderText: '招标文件全文', targetMin: 40_000, targetMax: 60_000 })
    const outlined = await service.outline(project.id, {})
    expect(outlined.outlineSource).toBe('extracted')
    expect(outlined.requirements).toContain('资质')
    expect(outlined.sections.map(section => section.title)).toEqual(['技术方案', '商务部分'])
    expect(outlined.sections[0]?.targetChars).toBe(37_500)
    expect(outlined.sections[1]?.targetChars).toBe(22_500)
    expect(outlined.outlineConfirmed).toBe(false)
  })

  it('falls back to the generated outline when the tender yields no sections', async () => {
    service = new BidService({ llm: makeLlm(['{"requirements":"","sections":[]}']), knowledge: () => '', skill: async () => '' }, join(dir, 'bid-projects.json'))
    await service.init()
    const project = await service.create({ tenderText: '没有结构' })
    const outlined = await service.outline(project.id, {})
    expect(outlined.outlineSource).toBe('generated')
    expect(outlined.sections.length).toBe(generatedOutline().length)
  })

  it('requires confirmation before generating sections and injects bound skill and knowledge', async () => {
    const project = await service.create({ tenderText: '招标文件' })
    const outlined = await service.outline(project.id, {})
    const section = outlined.sections[0]
    if (!section) throw new Error('section missing')
    await expect(service.generateSection(project.id, section.id)).rejects.toThrow('确认大纲')

    await service.saveOutline(project.id, {
      sections: [{ ...section, skills: ['bid-writer'], knowledge: ['项目库'] }],
      confirm: true,
    })
    const generated = await service.generateSection(project.id, section.id)
    expect(generated.sections[0]?.status).toBe('done')
    expect(generated.sections[0]?.content).toBe('技术方案正文内容')
    const prompt = completeMock.mock.calls.at(-1)?.[0]
    expect(prompt?.system).toContain('技能正文：严格应答评分点')
    expect(prompt?.system).toContain('知识条目：类似项目业绩')
  })

  it('records a failed section without losing the project', async () => {
    const project = await service.create({ tenderText: '招标文件' })
    const outlined = await service.outline(project.id, {})
    const section = outlined.sections[0]
    if (!section) throw new Error('section missing')
    await service.saveOutline(project.id, { sections: outlined.sections, confirm: true })
    completeMock.mockRejectedValueOnce(new Error('模型超时'))
    await expect(service.generateSection(project.id, section.id)).rejects.toThrow('模型超时')
    const reloaded = service.get(project.id)
    expect(reloaded.sections[0]?.status).toBe('failed')
    expect(reloaded.sections[0]?.error).toContain('模型超时')
  })

  it('exports merged Markdown and a Word document', async () => {
    const project = await service.create({ title: '导出标书', tenderText: '招标文件' })
    const outlined = await service.outline(project.id, {})
    await service.saveOutline(project.id, { sections: outlined.sections, confirm: true })
    const section = service.get(project.id).sections[0]
    if (!section) throw new Error('section missing')
    await service.generateSection(project.id, section.id)
    const markdown = service.export(project.id, 'markdown')
    expect(markdown.filename).toBe('导出标书.md')
    expect(String(markdown.body)).toContain('技术方案正文内容')
    const word = service.export(project.id, 'word')
    expect(word.filename).toBe('导出标书.docx')
    const bytes = word.body as Uint8Array
    // ZIP 头 PK\x03\x04，并在字节流里能找到 document.xml
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4B, 0x03, 0x04])
    expect(Buffer.from(bytes).includes('word/document.xml')).toBe(true)
  })

  it('keeps generated content when the outline is edited', async () => {
    const project = await service.create({ tenderText: '招标文件' })
    const outlined = await service.outline(project.id, {})
    const section = outlined.sections[0]
    if (!section) throw new Error('section missing')
    await service.saveOutline(project.id, { sections: outlined.sections, confirm: true })
    await service.generateSection(project.id, section.id)
    const current = service.get(project.id)
    const edited = await service.saveOutline(project.id, {
      sections: current.sections.map(item => ({ ...item, title: item.title + '（修订）' })),
    })
    expect(edited.sections[0]?.title).toContain('（修订）')
    expect(edited.sections[0]?.content).toBe('技术方案正文内容')
    expect(edited.sections[0]?.prompt).toBe(DEFAULT_SECTION_PROMPT)
  })

  it('reviews a generated bid and persists the result on the project', async () => {
    service = new BidService({
      llm: makeLlm([
        '{"requirements":"","sections":[{"title":"技术方案","level":1,"weight":5}]}',
        '技术方案正文内容',
        '{"score":82,"dimensions":[{"name":"合规性","score":80,"note":"基本响应"}],"issues":[{"kind":"合规","severity":"致命","location":"资格证明","detail":"缺少资质证明","suggestion":"补充"}],"conclusion":"先补资质"}',
      ]),
      knowledge: () => '',
      skill: async () => '',
    }, join(dir, 'bid-projects.json'))
    await service.init()
    const project = await service.create({ title: '待审查', tenderText: '招标文件' })
    const outlined = await service.outline(project.id, {})
    await service.saveOutline(project.id, { sections: outlined.sections, confirm: true })
    const section = service.get(project.id).sections[0]
    if (!section) throw new Error('section missing')
    await service.generateSection(project.id, section.id)
    const reviewed = await service.review(project.id)
    expect(reviewed.review?.score).toBe(82)
    expect(reviewed.review?.issues[0]?.severity).toBe('致命')
    const report = service.exportReview(project.id, 'markdown')
    expect(String(report.body)).toContain('缺少资质证明')
  })

  it('refuses to review a bid with no generated content', async () => {
    const project = await service.create({ tenderText: '招标文件' })
    await expect(service.review(project.id)).rejects.toThrow('无法审查')
  })

  it('parses outline replies with fences and defaults weights', () => {
    expect(parseOutline('```json\n{"sections":[{"title":"A"},{"title":""}]}\n```')).toEqual({
      requirements: '',
      sections: [{ title: 'A', level: 1, weight: 1 }],
    })
  })

  it('refuses to clear the database when the file is unreadable', async () => {
    const blocked = join(dir, 'blocked')
    await mkdir(blocked)
    const broken = new BidService({ llm, knowledge: () => '', skill: async () => '' }, blocked)
    await expect(broken.init()).rejects.toThrow()
  })

  it('drops empty review objects when loading the project database', async () => {
    const file = join(dir, 'empty-review.json')
    await writeFile(file, JSON.stringify({ version: 1, nextId: 2, projects: [{ id: 1, review: {} }] }))
    const loaded = new BidService({ llm, knowledge: () => '', skill: async () => '' }, file)
    await loaded.init()
    expect(loaded.get(1).review).toBeNull()
  })

  it('sanitizes export filenames for control characters, trailing dots and Windows reserved names', async () => {
    const control = await service.create({ title: '报告\u0001.', tenderText: '招标文件' })
    expect(service.export(control.id, 'markdown').filename).toBe('报告_.md')
    const reserved = await service.create({ title: 'CON', tenderText: '招标文件' })
    expect(service.export(reserved.id, 'markdown').filename).toBe('_CON.md')
  })
})
