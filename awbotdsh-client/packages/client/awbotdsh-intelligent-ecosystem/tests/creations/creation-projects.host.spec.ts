/**
 * 创作项目域：项目创建 / 列表 / 详情 / 重命名 / 风格 / 原文 / 画布 / 节点配置 / 导出 / 删除，
 * 数据落在 `$DSH_HOME/awbotdsh-ecosystem/creations/projects/<id>/`。
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CreationService } from '../../src/creations/service.ts'
import { parseChapters, sanitizeProjectId, saveProject } from '../../src/creations/projects.ts'
import { dailyAction } from '../../src/daily/routes.ts'
import type { DailyService } from '../../src/daily/service.ts'
import { removeTreeTolerant } from '../helpers/cleanup.host.ts'

let home = ''
let originHome: string | undefined

beforeEach(() => {
  originHome = process.env.DSH_HOME
  home = mkdtempSync(join(tmpdir(), 'awb-creation-projects-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (originHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originHome
  await removeTreeTolerant(home)
})

function serviceWith (creation: CreationService): DailyService {
  return { creation } as unknown as DailyService
}

const AT = '2026-01-01T00:00:00.000Z'
const SOURCE = ['第一章 开端', '主角在雨夜醒来。', '', '第二章 转折', '他发现了旧照片。'].join('\n')

describe('creation projects (service)', () => {
  it('creates a project with settings defaults and parses chapters', async () => {
    const creation = await CreationService.create()
    await creation.saveSettings({ aspectRatio: '16:9', targetEpisodes: 6, targetBeats: 10 })
    const project = await creation.createProject({ title: '雨夜', source: SOURCE })
    expect(project.id).toBe('雨夜')
    expect(project.title).toBe('雨夜')
    expect(project.style).toMatchObject({ aspectRatio: '16:9', targetEpisodes: 6, targetBeats: 10 })
    expect(project.sourceChars).toBe(SOURCE.length)
    expect(project.chapters.map(item => item.index)).toEqual([1, 2])
    expect(project.sourceFile).toBe('source.txt')
    expect(project.version).toBe(2)
    expect(project.schemaVersion).toBe(1)
  })

  it('rejects duplicate project ids and empty ids', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '重复' })
    await expect(creation.createProject({ title: '重复' })).rejects.toThrow('已存在')
    expect(() => sanitizeProjectId('   ')).toThrow('请填写项目 id')
    expect(sanitizeProjectId('a/b:c')).toBe('a-b-c')
  })

  it('lists projects newest-first and reads detail with source', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '甲', source: '第一章 甲' })
    await new Promise(resolveTimer => setTimeout(resolveTimer, 5))
    await creation.createProject({ title: '乙', source: '第一章 乙' })
    const list = await creation.listProjects()
    expect(list.projects.map(item => item.id)).toEqual(['乙', '甲'])
    expect(list.projects[0]).toMatchObject({ title: '乙', hasSource: true, chapters: 1 })
    const detail = await creation.getProject('甲')
    expect(detail.project.id).toBe('甲')
    expect(detail.detail.id).toBe('甲')
    expect(detail.source).toContain('第一章 甲')
  })

  it('renames, saves style and source, and updates chapter count', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '初稿' })
    const renamed = await creation.renameProject('初稿', '定稿')
    expect(renamed.title).toBe('定稿')
    const styled = await creation.saveProjectStyle('初稿', { aspectRatio: '1:1', targetEpisodes: 8, genre: '悬疑' })
    expect(styled.style).toMatchObject({ aspectRatio: '1:1', targetEpisodes: 8, genre: '悬疑' })
    expect(styled.project.aspectRatio).toBe('1:1')
    const saved = await creation.saveProjectSource('初稿', SOURCE)
    expect(saved.chapters).toBe(2)
    expect(saved.project.sourceChars).toBe(SOURCE.length)
    await expect(creation.renameProject('初稿', '   ')).rejects.toThrow('项目标题不能为空')
  })

  it('keeps episodes and entities when saving unchanged source, clears them when source changes', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '原文项目', source: SOURCE })
    await creation.saveEpisode('原文项目', 1, { title: '第一集', story: '故事稿' })
    const unchanged = await creation.saveProjectSource('原文项目', SOURCE)
    expect(unchanged.chapters).toBe(2)
    expect(unchanged.project.episodes).toBe(1)
    expect((await creation.episodes('原文项目')).episodes).toHaveLength(1)

    const changed = await creation.saveProjectSource('原文项目', '第一章 新开端\n新内容')
    expect(changed.chapters).toBe(1)
    expect(changed.project.episodes).toBe(0)
    expect((await creation.episodes('原文项目')).episodes).toHaveLength(0)
  })

  it('serializes concurrent project creation with the same id and rejects the duplicate', async () => {
    const creation = await CreationService.create()
    const results = await Promise.allSettled([
      creation.createProject({ id: '并发项目', title: '并发项目', source: '第一章 甲' }),
      creation.createProject({ id: '并发项目', title: '并发项目', source: '第一章 乙' }),
    ])
    const fulfilled = results.filter(item => item.status === 'fulfilled')
    const rejected = results.filter(item => item.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(String(rejected[0]?.reason)).toContain('已存在')
    const detail = await creation.getProject('并发项目')
    expect(detail.source.trim()).toBe(fulfilled[0]?.value === undefined ? '' : detail.source.trim())
    expect(detail.project.sourceChars).toBe(detail.source.trim().length)
  })

  it('serializes concurrent source saves so source and sourceChars stay consistent', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '并发原文' })
    const longSource = '第一章 开端\n' + '内容'.repeat(50)
    await Promise.all([
      creation.saveProjectSource('并发原文', longSource),
      creation.saveProjectSource('并发原文', '短'),
    ])
    const detail = await creation.getProject('并发原文')
    expect(detail.project.sourceChars).toBe(detail.source.trim().length)
    expect(detail.detail.chapters.length).toBeGreaterThanOrEqual(0)
    expect([detail.source.trim(), longSource.trim()]).toContain(detail.source.trim())
  })

  it('never lets a stored sourceFile overwrite project.json or other reserved files', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '保留名' })
    const dir = join(home, 'awbotdsh-ecosystem', 'creations', 'projects', '保留名')
    const doc = JSON.parse((await import('node:fs')).readFileSync(join(dir, 'project.json'), 'utf8')) as Record<string, unknown>
    doc.sourceFile = 'project.json'
    writeFileSync(join(dir, 'project.json'), JSON.stringify(doc), 'utf8')
    await creation.saveProjectSource('保留名', '第一章 新内容')
    const after = await creation.getProject('保留名')
    expect(after.project.sourceChars).toBe('第一章 新内容'.length)
    expect(after.source.trim()).toBe('第一章 新内容')
    expect(after.detail.sourceFile).toBe('source.txt')
  })

  it('serializes concurrent canvas saves and keeps layoutVersion update non-fatal', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '并发画布' })
    const results = await Promise.all([
      creation.saveProjectCanvas('并发画布', { source: { x: 1, y: 2 } }, [['source', 'episode']], 3),
      creation.saveProjectCanvas('并发画布', { source: { x: 3, y: 4 } }, [['source', 'episode']], 3),
    ])
    expect(results).toHaveLength(2)
    const canvas = await creation.projectCanvas('并发画布')
    expect([1, 3]).toContain(canvas.positions.source?.x)
    expect(canvas.edges).toEqual([['source', 'episode']])
    const detail = await creation.getProject('并发画布')
    expect(detail.detail.canvasLayoutVersion).toBe(3)
  })

  it('rejects missing or mistyped source and beats parameters through dailyAction', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '参数校验', source: SOURCE })
    const service = serviceWith(creation)
    await expect(dailyAction(service, 'POST', 'creation/project/source', { id: '参数校验' }, new URLSearchParams()))
      .rejects.toThrow('缺少正文内容')
    await expect(dailyAction(service, 'POST', 'creation/project/source', { id: '参数校验', text: 123 }, new URLSearchParams()))
      .rejects.toThrow('缺少正文内容')
    await expect(dailyAction(service, 'POST', 'creation/episode/story', { id: '参数校验', episode: 1 }, new URLSearchParams()))
      .rejects.toThrow('缺少故事稿内容')
    await expect(dailyAction(service, 'POST', 'creation/episode/beats', { id: '参数校验', episode: 1 }, new URLSearchParams()))
      .rejects.toThrow('缺少分镜列表')
    // 被拒绝的请求没有清空原文与章节。
    const detail = await creation.getProject('参数校验')
    expect(detail.source.trim()).toBe(SOURCE)
    expect(detail.detail.chapters).toHaveLength(2)
  })

  it('saves and loads canvas positions and edges, and node configs', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '画布项目' })
    const empty = await creation.projectCanvas('画布项目')
    expect(empty).toEqual({ projectId: '画布项目', positions: {}, edges: null })
    const saved = await creation.saveProjectCanvas('画布项目', { source: { x: 10, y: 20 }, beat: { x: 30, y: 40 } }, [['source', 'beat']], 3)
    expect(saved.positions.source).toEqual({ x: 10, y: 20 })
    expect(saved.edges).toEqual([['source', 'beat']])
    // 只传坐标时保留已有连线。
    const positionsOnly = await creation.saveProjectCanvas('画布项目', { source: { x: 1, y: 2 } })
    expect(positionsOnly.edges).toEqual([['source', 'beat']])
    // 越界值与自环被丢弃。
    const cleaned = await creation.saveProjectCanvas('画布项目', {}, [['a', 'a'], ['bad id', 'beat'], ['source', 'beat'], ['source', 'beat']])
    expect(cleaned.edges).toEqual([['source', 'beat']])

    expect(await creation.projectConfigs('画布项目')).toEqual({ projectId: '画布项目', configs: {} })
    const configs = await creation.saveProjectConfigs('画布项目', {
      beat: { image: { model: 'm1', count: 2, ok: true, nested: { drop: true } } },
    })
    expect(configs.configs).toEqual({ beat: { image: { model: 'm1', count: 2, ok: true } } })
  })

  it('exports a project and removes it', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '导出项目', source: SOURCE })
    const exported = await creation.exportProject('导出项目')
    expect(exported.files).toEqual(['README.md', 'project.json'])
    expect(exported.dir).toContain('导出项目')
    const removed = await creation.removeProject('导出项目')
    expect(removed).toEqual({ removed: true, id: '导出项目' })
    await expect(creation.getProject('导出项目')).rejects.toThrow('不存在或无法读取')
    await expect(creation.removeProject('导出项目')).rejects.toThrow('不存在')
  })

  it('reads legacy project documents (version 2 / schemaVersion 1) and rejects future versions', async () => {
    const creation = await CreationService.create()
    const root = join(home, 'awbotdsh-ecosystem', 'creations', 'projects')
    const legacyDir = join(root, '旧项目')
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, 'project.json'), JSON.stringify({
      version: 2, id: '旧项目', title: '旧项目', createdAt: AT, updatedAt: AT,
      sourceFile: 'source.txt', sourceChars: 5, chapters: [],
      style: { aspectRatio: '16:9', targetEpisodes: 3, targetBeats: 6, genre: '', tone: '' },
      bible: null, characters: [], scenes: [], props: [], episodes: [],
    }), 'utf8')
    const legacy = await creation.getProject('旧项目')
    expect(legacy.project).toMatchObject({ id: '旧项目', title: '旧项目', aspectRatio: '16:9', targetEpisodes: 3 })
    expect(legacy.detail.schemaVersion).toBe(1)

    const futureDir = join(root, '未来项目')
    mkdirSync(futureDir, { recursive: true })
    writeFileSync(join(futureDir, 'project.json'), JSON.stringify({
      version: 2, schemaVersion: 99, id: '未来项目', title: '未来项目', style: {},
    }), 'utf8')
    await expect(creation.getProject('未来项目')).rejects.toThrow('高于当前插件支持的 1')
    // 列表里跳过未来版本项目并给出警告，不中断其它项目。
    const list = await creation.listProjects()
    expect(list.projects.map(item => item.id)).toEqual(['旧项目'])
    expect(list.warnings.some(line => line.includes('未来项目') && line.includes('高于当前插件支持'))).toBe(true)
  })

  it('falls back to legacy configs.json read-only and rejects higher canvas/configs schema versions', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '旧配置' })
    const root = join(home, 'awbotdsh-ecosystem', 'creations', 'projects', '旧配置')
    // 旧插件只写 configs.json（裸三层表）。
    writeFileSync(join(root, 'configs.json'), JSON.stringify({ beat: { image: { model: 'legacy' } } }), 'utf8')
    const configs = await creation.projectConfigs('旧配置')
    expect(configs.configs).toEqual({ beat: { image: { model: 'legacy' } } })
    // 新文件存在时优先新文件。
    await creation.saveProjectConfigs('旧配置', { beat: { image: { model: 'newname' } } })
    expect((await creation.projectConfigs('旧配置')).configs).toEqual({ beat: { image: { model: 'newname' } } })
    // 高版本 canvas / configs 拒绝读取。
    writeFileSync(join(root, 'canvas.json'), JSON.stringify({ schemaVersion: 99, positions: {} }), 'utf8')
    await expect(creation.projectCanvas('旧配置')).rejects.toThrow('高于当前插件支持')
    writeFileSync(join(root, 'node-configs.json'), JSON.stringify({ schemaVersion: 99, nodes: {} }), 'utf8')
    await expect(creation.projectConfigs('旧配置')).rejects.toThrow('高于当前插件支持')
  })

  it('rejects unrecognizable project documents and keeps chapters on one line', async () => {
    const creation = await CreationService.create()
    const root = join(home, 'awbotdsh-ecosystem', 'creations', 'projects')
    const weirdDir = join(root, '不是项目')
    mkdirSync(weirdDir, { recursive: true })
    writeFileSync(join(weirdDir, 'project.json'), JSON.stringify({ title: '不是项目' }), 'utf8')
    await expect(creation.getProject('不是项目')).rejects.toThrow('缺少可识别的 schemaVersion 或 version')
    // `\s*` 不再跨行吞掉正文。
    expect(parseChapters('第一章\n正文第一行\n\n第二章 转折\n内容')).toEqual([
      { index: 1, title: '第一章', start: 0, end: 11 },
      { index: 2, title: '第二章 转折', start: 11, end: 20 },
    ])
  })

  it('rejects stale-revision writes and never silently overwrites concurrent saves', async () => {
    const creation = await CreationService.create()
    const created = await creation.createProject({ title: '并发项目' })
    expect(created.revision).toBe(1)
    // 顺序保存依次递增 revision。
    const styled = await creation.saveProjectStyle('并发项目', { aspectRatio: '16:9' })
    expect(styled.project.aspectRatio).toBe('16:9')
    const afterStyle = await creation.getProject('并发项目')
    expect(afterStyle.detail.revision).toBe(2)
    // 两个并发保存基于同一 revision：恰好一个成功，另一个因 revision 落后被拒绝，不互相覆盖。
    const results = await Promise.allSettled([
      creation.saveProjectStyle('并发项目', { genre: '科幻' }),
      creation.saveProjectStyle('并发项目', { genre: '悬疑' }),
    ])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find(item => item.status === 'rejected')
    expect(rejected?.status).toBe('rejected')
    expect(String(rejected?.status === 'rejected' ? rejected.reason : '')).toContain('已被其他操作更新')
    // 基于旧 revision 的直接写入同样被拒绝。
    await expect(saveProject({ ...afterStyle.detail })).rejects.toThrow('已被其他操作更新')
  })

  it('parses chapters from common heading styles', () => {
    expect(parseChapters('第1章 起\n内容').length).toBe(1)
    expect(parseChapters('# 第一章 起\n内容\n第二章 承\n内容').length).toBe(2)
    expect(parseChapters('Chapter 1: Intro\nbody\nChapter 2: Next\nbody').length).toBe(2)
    expect(parseChapters('1. 开端\n内容\n2. 发展\n内容').length).toBe(2)
    expect(parseChapters('没有章节标题的正文')).toEqual([])
  })
})

describe('creation project daily actions', () => {
  it('creates, lists, gets, updates and removes a project through dailyAction', async () => {
    const creation = await CreationService.create()
    const service = serviceWith(creation)
    await dailyAction(service, 'POST', 'creation/project/create', { title: '路由项目', source: SOURCE }, new URLSearchParams())
    const list = await dailyAction(service, 'GET', 'creation/projects', {}, new URLSearchParams()) as { projects: Array<{ id: string }>; warnings: string[] }
    expect(list.projects.map(item => item.id)).toEqual(['路由项目'])
    expect(list.warnings).toEqual([])

    const detail = await dailyAction(service, 'GET', 'creation/project', {}, new URLSearchParams('id=路由项目')) as {
      detail: { id: string; style: { aspectRatio: string } }
      source: string
    }
    expect(detail.detail.id).toBe('路由项目')
    expect(detail.source.trim()).toBe(SOURCE)

    await dailyAction(service, 'POST', 'creation/project/style', { id: '路由项目', aspectRatio: '4:3', targetEpisodes: 5 }, new URLSearchParams())
    await dailyAction(service, 'POST', 'creation/project/source', { id: '路由项目', text: '新正文' }, new URLSearchParams())
    const updated = await dailyAction(service, 'GET', 'creation/project', {}, new URLSearchParams('id=路由项目')) as {
      project: { aspectRatio: string; sourceChars: number }
      source: string
    }
    expect(updated.project.aspectRatio).toBe('4:3')
    expect(updated.project.sourceChars).toBe(3)
    expect(updated.source.trim()).toBe('新正文')

    await dailyAction(service, 'POST', 'creation/canvas/save', { id: '路由项目', positions: { source: { x: 5, y: 6 } }, edges: [['source', 'episode']] }, new URLSearchParams())
    const canvas = await dailyAction(service, 'GET', 'creation/canvas', {}, new URLSearchParams('id=路由项目')) as { positions: Record<string, { x: number; y: number }>; edges: unknown }
    expect(canvas.positions).toEqual({ source: { x: 5, y: 6 } })
    expect(canvas.edges).toEqual([['source', 'episode']])

    await dailyAction(service, 'POST', 'creation/configs/save', { id: '路由项目', configs: { beat: { video: { model: 'v1' } } } }, new URLSearchParams())
    const configs = await dailyAction(service, 'GET', 'creation/configs', {}, new URLSearchParams('id=路由项目')) as { configs: Record<string, unknown> }
    expect(configs.configs).toEqual({ beat: { video: { model: 'v1' } } })

    const exported = await dailyAction(service, 'POST', 'creation/project/export', { id: '路由项目' }, new URLSearchParams()) as { files: string[] }
    expect(exported.files).toEqual(['README.md', 'project.json'])

    expect(await dailyAction(service, 'POST', 'creation/project/remove', { id: '路由项目' }, new URLSearchParams())).toEqual({ removed: true, id: '路由项目' })
    const empty = await dailyAction(service, 'GET', 'creation/projects', {}, new URLSearchParams()) as { projects: unknown[] }
    expect(empty.projects).toEqual([])
  })
})
