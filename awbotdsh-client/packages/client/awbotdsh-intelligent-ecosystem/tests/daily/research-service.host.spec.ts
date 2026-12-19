import { mkdir, mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ResearchService, generatedResearchOutline, parseResearchOutline } from '../../src/daily/research/service.ts'
import { paperMarkdown, paperTex } from '../../src/daily/research/archive.ts'
import { normalizeReview, reviewMaterial } from '../../src/daily/research/review.ts'
import { tailLog } from '../../src/daily/research/experiment.ts'
import type { CodeExecutor } from '../../src/daily/code/service.ts'
import type { TenderWeb } from '../../src/daily/tender-service.ts'
import type { LlmRunner } from '../../src/llm.ts'
import { removeTree } from '../helpers/cleanup.host.ts'

let dir = ''
let service: ResearchService
let llm: LlmRunner
let completeMock: Mock<LlmRunner['complete']>
let web: TenderWeb
let executor: FakeExecutor

class FakeExecutor implements CodeExecutor {
  starts: Array<{ command: string; cwd: string }> = []

  async start (input: { command: string; cwd: string; onData: (chunk: string) => void }) {
    this.starts.push({ command: input.command, cwd: input.cwd })
    input.onData('准确率: 0.93\n')
    return { kill: () => true, done: Promise.resolve({ exitCode: 0 }) }
  }
}

const OUTLINE = JSON.stringify({
  summary: '研究要点',
  sections: [
    { title: '引言', level: 1, weight: 3, targetChars: 2000 },
    { title: '方法', level: 1, weight: 5, targetChars: 3000 },
  ],
})

const REVIEW = JSON.stringify({
  score: 78,
  summary: '结构完整，需要补实验。',
  items: [
    { key: 'evidence', ok: true, note: '文献充分' },
    { key: 'reproducible', ok: false, note: '缺少数据说明' },
    { key: 'novelty', ok: true, note: '增量明确' },
    { key: 'correctness', ok: true, note: '数字自洽' },
    { key: 'writing', ok: false, note: '术语不统一' },
  ],
})

/** 按 system 提示词路由回复：大纲 / 审阅 / 实验脚本 / 章节正文各走各的，不依赖调用顺序。 */
function makeLlm (overrides: { outline?: string; review?: string; script?: string; section?: string } = {}): LlmRunner {
  completeMock = vi.fn<LlmRunner['complete']>(async (input) => {
    if (input.system.includes('论文规划')) return overrides.outline ?? OUTLINE
    if (input.system.includes('论文审稿人')) return overrides.review ?? REVIEW
    if (input.system.includes('科研实验工程师')) return overrides.script ?? 'import os\nprint("准确率: 0.93")\n'
    return overrides.section ?? '章节正文内容'
  })
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: completeMock,
    json: vi.fn(async () => JSON.parse('{}') as unknown),
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-research-'))
  llm = makeLlm()
  web = {
    search: vi.fn(async () => ({ sources: [{ url: 'https://example.com/paper', title: '网页论文', snippet: '网页摘要' }] })),
    fetch: vi.fn(),
  }
  executor = new FakeExecutor()
  service = new ResearchService({
    llm,
    web,
    knowledge: () => '知识标题\n知识正文',
    skill: async name => (name === 'paper-writer' ? '技能正文：严谨引用' : ''),
    executor,
    dataRoot: dir,
  }, join(dir, 'research-projects.json'))
  await service.init()
})

afterEach(async () => {
  await removeTree(dir)
})

describe('research service', () => {
  it('creates a project with its workspace and lists summaries', async () => {
    const project = await service.create({ title: '图神经网络研究', field: '机器学习', goal: '提升节点分类', kind: 'ai' })
    expect(project.workspace).toBe(join(dir, 'research', String(project.id)))
    expect(project.kind).toBe('ai')
    for (const name of ['experiments', 'artifacts', 'result']) {
      expect((await stat(join(project.workspace, name))).isDirectory()).toBe(true)
    }
    const rows = service.list()
    expect(rows[0]?.sectionCount).toBe(0)
    expect(rows[0]?.experimentCount).toBe(0)
    await expect(service.create({ title: '', goal: 'x' })).rejects.toThrow('标题')
    await expect(service.create({ title: 'x', goal: '' })).rejects.toThrow('研究目标')
  })

  it('collects literature from knowledge and web, dedupes, and writes it back', async () => {
    const project = await service.create({ title: '项目', goal: '目标' })
    const updated = await service.literature(project.id, { query: '神经网络', limit: 5 })
    expect(updated.literature.map(row => row.source)).toEqual(['knowledge', 'web'])
    expect(updated.literature[1]?.url).toBe('https://example.com/paper')
    // 第二次检索同样结果：全部按链接/标题去重
    const again = await service.literature(project.id, { query: '神经网络', limit: 5 })
    expect(again.literature).toHaveLength(2)
    const ids = again.literature.map(row => row.id)
    const picked = await service.literaturePick(project.id, ids, true)
    expect(picked.literature.every(row => row.picked)).toBe(true)
    const cleared = await service.literaturePick(project.id, ids, false)
    expect(cleared.literature.some(row => row.picked)).toBe(false)
  })

  it('keeps knowledge results when web search fails', async () => {
    web = { search: vi.fn(async () => { throw new Error('断网') }), fetch: vi.fn() }
    service = new ResearchService({ llm, web, knowledge: () => '离线标题\n离线正文', skill: async () => '', dataRoot: dir }, join(dir, 'offline.json'))
    await service.init()
    const project = await service.create({ title: '离线项目', goal: '目标' })
    const updated = await service.literature(project.id, {})
    expect(updated.literature).toHaveLength(1)
    expect(updated.literature[0]?.source).toBe('knowledge')
  })

  it('generates an outline, requires confirmation, and generates sections with bound skill and knowledge', async () => {
    const project = await service.create({ title: '项目', goal: '目标', seedText: '种子材料' })
    const outlined = await service.outline(project.id, {})
    expect(outlined.sections.map(section => section.title)).toEqual(['引言', '方法'])
    expect(outlined.outlineConfirmed).toBe(false)
    // 已有大纲且未强制：直接返回，不再调用模型
    const callsBefore = completeMock.mock.calls.length
    await service.outline(project.id, {})
    expect(completeMock.mock.calls.length).toBe(callsBefore)

    const section = outlined.sections[0]
    if (!section) throw new Error('section missing')
    await expect(service.generateSection(project.id, section.id)).rejects.toThrow('确认大纲')
    await service.saveOutline(project.id, {
      sections: [{ ...section, skills: ['paper-writer'], knowledge: ['项目库'] }],
      confirm: true,
    })
    const generated = await service.generateSection(project.id, section.id)
    expect(generated.sections[0]?.status).toBe('done')
    expect(generated.sections[0]?.content).toBe('章节正文内容')
    expect(generated.model).toBe('p/m')
    const prompt = completeMock.mock.calls.at(-1)?.[0]
    expect(prompt?.system).toContain('技能正文：严谨引用')
    expect(prompt?.system).toContain('知识标题')
  })

  it('falls back to the standard outline and records failed sections', async () => {
    llm = makeLlm({ outline: '{"sections":[]}' })
    service = new ResearchService({ llm, web, knowledge: () => '', skill: async () => '', dataRoot: dir }, join(dir, 'fallback.json'))
    await service.init()
    const project = await service.create({ title: '项目', goal: '目标' })
    const outlined = await service.outline(project.id, {})
    expect(outlined.sections.length).toBe(generatedResearchOutline().length)
    await service.saveOutline(project.id, { confirm: true })
    const section = service.get(project.id).sections[0]
    if (!section) throw new Error('section missing')
    completeMock.mockRejectedValueOnce(new Error('模型超时'))
    await expect(service.generateSection(project.id, section.id)).rejects.toThrow('模型超时')
    expect(service.get(project.id).sections[0]?.status).toBe('failed')
    expect(service.get(project.id).sections[0]?.error).toContain('模型超时')
  })

  it('plans and runs an experiment through the executor', async () => {
    const project = await service.create({ title: '项目', goal: '目标' })
    const run = await service.planExperiment(project.id, { title: '分类实验', plan: '用随机森林对比基线' })
    expect(run.status).toBe('pending')
    expect(run.command).toBe('python main.py')
    expect(run.script).toContain('print')
    const main = await readFile(join(project.workspace, 'experiments', run.id, 'main.py'), 'utf8')
    expect(main).toContain('print')
    const finished = await service.runExperiment(project.id, run.id)
    expect(finished.status).toBe('done')
    expect(finished.exitCode).toBe(0)
    expect(finished.log).toContain('准确率')
    expect(executor.starts[0]?.cwd).toBe(join(project.workspace, 'experiments', run.id))
    await expect(service.runExperiment(project.id, 'missing')).rejects.toThrow('实验不存在')
  })

  it('refuses to run experiments without an executor', async () => {
    service = new ResearchService({ llm, web, knowledge: () => '', skill: async () => '', dataRoot: dir }, join(dir, 'no-exec.json'))
    await service.init()
    const project = await service.create({ title: '项目', goal: '目标' })
    await expect(service.runExperiment(project.id, 'any')).rejects.toThrow('终端能力')
  })

  it('reviews the project and exports markdown, tex and word', async () => {
    const project = await service.create({ title: '导出项目', goal: '目标' })
    const outlined = await service.outline(project.id, {})
    await service.saveOutline(project.id, { sections: outlined.sections, confirm: true })
    const section = service.get(project.id).sections[0]
    if (!section) throw new Error('section missing')
    await service.generateSection(project.id, section.id)
    const report = await service.review(project.id)
    expect(report.score).toBe(78)
    expect(report.items.map(item => item.key)).toEqual(['evidence', 'reproducible', 'novelty', 'correctness', 'writing'])
    expect(service.get(project.id).review?.score).toBe(78)

    const markdown = service.export(project.id, 'markdown')
    expect(markdown.filename).toBe('导出项目.md')
    expect(String(markdown.body)).toContain('章节正文内容')
    const tex = service.export(project.id, 'tex')
    expect(tex.filename).toBe('导出项目.tex')
    expect(String(tex.body)).toContain('\\documentclass')
    const word = service.export(project.id, 'word')
    const bytes = word.body as Uint8Array
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4B, 0x03, 0x04])
  })

  it('archives the Hyra result layout', async () => {
    const project = await service.create({ title: '归档项目', goal: '目标' })
    const outlined = await service.outline(project.id, {})
    await service.saveOutline(project.id, { sections: outlined.sections, confirm: true })
    const run = await service.planExperiment(project.id, { title: '实验', plan: '方案' })
    const archived = await service.archive(project.id)
    expect(archived.path).toBe(join(project.workspace, 'result'))
    for (const name of ['README.md', 'solution.json', 'manuscript.tex', 'paper.md']) {
      const content = await readFile(join(archived.path, name), 'utf8')
      expect(content.length).toBeGreaterThan(0)
    }
    expect(await readFile(join(archived.path, 'code', `${run.id}.py`), 'utf8')).toContain('print')
    expect((await stat(join(archived.path, 'artifacts'))).isDirectory()).toBe(true)
  })

  it('updates and removes projects', async () => {
    const project = await service.create({ title: '旧标题', goal: '目标' })
    const updated = await service.update(project.id, { title: '新标题', goal: '新目标', kind: 'engineering' })
    expect(updated.title).toBe('新标题')
    expect(updated.kind).toBe('engineering')
    await service.remove(project.id)
    expect(service.list()).toHaveLength(0)
    expect(() => service.get(project.id)).toThrow('不存在')
  })

  it('parses outline replies with fences and normalizes review reports', () => {
    expect(parseResearchOutline('```json\n{"summary":"s","sections":[{"title":"A"},{"title":""}]}\n```')).toEqual({
      summary: 's',
      sections: [{ title: 'A', level: 1, weight: 1, targetChars: 0 }],
    })
    const report = normalizeReview({ score: 140, summary: 'ok', items: [{ key: 'evidence', ok: true, note: 'n' }, { key: 'unknown', ok: true }] })
    expect(report.score).toBe(100)
    expect(report.items).toHaveLength(5)
    expect(report.items[0]).toEqual({ key: 'evidence', ok: true, note: 'n' })
    expect(report.items[1]?.note).toContain('未返回')
  })

  it('builds review material and paper text without leaking empty fields', () => {
    const project = {
      id: 1, title: 'T', field: 'F', goal: 'G', seedText: '', kind: 'science' as const,
      workspace: dir, model: '', literature: [], experiments: [], outlineConfirmed: false,
      review: null, createdAt: '', updatedAt: '',
      sections: [{ id: 's', title: '引言', level: 1, weight: 1, targetChars: 0, prompt: '', skills: [], knowledge: [], content: '', status: 'pending' as const, error: '', updatedAt: '' }],
    }
    const material = reviewMaterial(project)
    expect(material).toContain('大纲：')
    expect(material).not.toContain('种子材料')
    expect(paperMarkdown(project)).toContain('引言')
    expect(paperTex(project)).toContain('\\title{T}')
  })

  it('truncates long experiment logs', () => {
    const long = 'x'.repeat(25_000)
    const trimmed = tailLog(long)
    expect(trimmed.length).toBeLessThan(21_000)
    expect(trimmed).toContain('已截断前 5000 字')
  })

  it('refuses to clear the database when the file is unreadable', async () => {
    const blocked = join(dir, 'blocked')
    await mkdir(blocked)
    const broken = new ResearchService({ llm, web, knowledge: () => '', skill: async () => '', dataRoot: dir }, blocked)
    await expect(broken.init()).rejects.toThrow()
  })
})
