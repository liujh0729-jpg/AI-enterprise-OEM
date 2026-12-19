/**
 * 持久化 schemaVersion、Beat 稳定身份与并发写保护的回归。
 *
 * 约束（架构 §4.1 / §4.2 / §5.4）：
 * - project.json / canvas.json / node-configs.json / settings.json 都带显式 `schemaVersion`；
 *   旧文档逐级迁移，未来版本拒绝读取而不是静默回空。
 * - Beat 有稳定 `beatId`：重排 / 删除 / 批量写回后不变，`index` 只表示顺序。
 * - 同一进程内同一项目的写入串行化，且 `revision` 落后的保存被拒绝（不覆盖他人修改）。
 * - 节点配置保留未知键，但版本 / 结构非法时明确报错。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { patchBeats, reorderBeats } from '../src/story/beat-context.ts'
import { loadSettings, loadSettingsReport, saveSettings, settingsFile } from '../src/settings.ts'
import {
  createProject,
  loadCanvas,
  loadConfigs,
  loadProject,
  projectDir,
  saveCanvas,
  saveConfigs,
  saveProject,
} from '../src/store.ts'
import {
  CANVAS_SCHEMA_VERSION,
  CONFIGS_SCHEMA_VERSION,
  PROJECT_SCHEMA_VERSION,
  defaultEpisodeStages,
} from '../src/types.ts'

const EPISODE_STAGES = { story: 'pending', script: 'pending', media: 'pending', compose: 'pending' } as const
const CREATED_AT = '2026-01-01T00:00:00.000Z'

let workspace = ''
let previousHome: string | undefined

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-store-schema-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = workspace
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(workspace, { recursive: true, force: true })
})

/** 旧文档里的 Beat：没有 beatId（schemaVersion 1 时代）。 */
function legacyBeat(index: number): Record<string, unknown> {
  return {
    index,
    title: `Beat ${index}`,
    scene: '街口',
    characters: [],
    action: '走过',
    dialogue: [],
    narration: '',
    imagePrompt: '',
    videoPrompt: '',
    durationSec: 5,
  }
}

/** 旧 project.json：`version: 2`、没有 schemaVersion、没有 beatId、没有 revision。 */
function legacyDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    id: 'legacy',
    title: '旧项目',
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    sourceFile: 'source.txt',
    sourceChars: 6,
    style: { aspectRatio: '9:16', targetEpisodes: 1, targetBeats: 3, genre: '悬疑', tone: '冷' },
    stages: { ingest: 'done', episodes: 'done', plan: 'pending', prompts: 'pending', media: 'pending', compose: 'pending', export: 'pending' },
    bible: null,
    chapters: [],
    characters: [],
    scenes: [],
    props: [],
    episodes: [{
      index: 1,
      title: '第一集',
      summary: '',
      hook: '',
      keyEvents: [],
      story: '',
      beats: [legacyBeat(1), legacyBeat(2)],
      stages: { ...EPISODE_STAGES },
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    }],
    ...overrides,
  }
}

async function writeLegacyProject(id: string, document: unknown): Promise<string> {
  const dir = projectDir(workspace, id)
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'project.json')
  await writeFile(file, JSON.stringify(document), 'utf8')
  return file
}

async function rawProject(id: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(projectDir(workspace, id), 'project.json'), 'utf8')) as Record<string, unknown>
}

/** 新项目 + 一集三个 Beat（带显式 beatId），返回 beatId 列表。 */
async function seedBeats(): Promise<string[]> {
  await createProject(workspace, {
    id: 'p1',
    title: '身份测试',
    source: '雨夜。',
    aspectRatio: '9:16',
    targetEpisodes: 1,
    targetBeats: 3,
  })
  const project = await loadProject(workspace, 'p1')
  project.episodes = [{
    index: 1,
    title: '第一集',
    summary: '',
    hook: '',
    keyEvents: [],
    story: '',
    beats: [1, 2, 3].map(index => ({ ...legacyBeat(index), beatId: `seed-${String(index)}` })) as never,
    stages: { ...defaultEpisodeStages() },
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  }]
  await saveProject(workspace, project)
  return (await loadProject(workspace, 'p1')).episodes[0]!.beats.map(beat => beat.beatId as string)
}

describe('旧项目迁移', () => {
  it('补齐 schemaVersion 与 beatId 并立即回写到磁盘', async () => {
    await writeLegacyProject('legacy', legacyDocument())
    const project = await loadProject(workspace, 'legacy')

    expect(project.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
    const ids = project.episodes[0]!.beats.map(beat => beat.beatId)
    expect(ids.every(id => typeof id === 'string' && id.length > 0)).toBe(true)
    expect(new Set(ids).size).toBe(2)

    const raw = await rawProject('legacy')
    expect(raw.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
    expect(raw.revision).toBe(1)
    expect((raw.episodes as Array<{ beats: Array<{ beatId: string }> }>)[0]!.beats.map(beat => beat.beatId)).toEqual(ids)

    // 再读一次不影响已生成的 beatId（迁移幂等）。
    expect((await loadProject(workspace, 'legacy')).episodes[0]!.beats.map(beat => beat.beatId)).toEqual(ids)
  })

  it('没有 version 字段但结构完整的更早期文档也能升级', async () => {
    const document = legacyDocument()
    delete document.version
    await writeLegacyProject('early', document)
    const project = await loadProject(workspace, 'early')
    expect(project.version).toBe(2)
    expect(project.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
  })

  it('缺省数组与阶段补默认值，beat.index 按位置补齐', async () => {
    const document = legacyDocument({
      stages: '坏值',
      chapters: '坏值',
      prompts: ['坏值'],
      characters: '坏值',
      scenes: null,
      props: 3,
      whiteModels: [{ id: 'ok', file: 'white-model/a.mp4', name: 'ok', createdAt: CREATED_AT }, { id: 'no-file' }, null],
      episodes: [{
        ...(legacyDocument().episodes as Array<Record<string, unknown>>)[0],
        stages: '坏值',
        beats: [{ ...legacyBeat(0), index: 0 }, { ...legacyBeat(2), index: 'x' }],
      }, {
        index: 2,
        title: '第二集',
        summary: '',
        hook: '',
        keyEvents: [],
        story: '',
        stages: { ...EPISODE_STAGES },
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
      }],
    })
    await writeLegacyProject('partial', document)
    const project = await loadProject(workspace, 'partial')

    expect(project.stages).toMatchObject({ ingest: 'pending', export: 'pending' })
    expect(project.chapters).toEqual([])
    expect(project.prompts).toEqual({})
    expect(project.characters).toEqual([])
    expect(project.scenes).toEqual([])
    expect(project.props).toEqual([])
    expect(project.whiteModels?.map(entry => entry.id)).toEqual(['ok'])
    expect(project.episodes[0]!.stages).toEqual({ ...defaultEpisodeStages() })
    expect(project.episodes[0]!.beats.map(beat => beat.index)).toEqual([1, 2])
    expect(project.episodes[1]!.beats).toEqual([])
  })

  it('重复或空串的 beatId 重新分配，项目内保持唯一', async () => {
    const episode = (legacyDocument().episodes as Array<Record<string, unknown>>)[0]!
    await writeLegacyProject('dup', legacyDocument({
      episodes: [{
        ...episode,
        beats: [
          { ...legacyBeat(1), beatId: 'dup' },
          { ...legacyBeat(2), beatId: 'dup' },
          { ...legacyBeat(3), beatId: '   ' },
        ],
      }],
    }))
    const ids = (await loadProject(workspace, 'dup')).episodes[0]!.beats.map(beat => beat.beatId)
    expect(ids[0]).toBe('dup')
    expect(new Set(ids).size).toBe(3)
    expect(ids.filter(id => typeof id === 'string' && id.trim().length > 0)).toHaveLength(3)
  })

  it('无法迁移时给出可操作错误', async () => {
    await writeLegacyProject('future', legacyDocument({ schemaVersion: PROJECT_SCHEMA_VERSION + 1 }))
    await expect(loadProject(workspace, 'future')).rejects.toThrow(/高于当前插件支持/)

    await writeLegacyProject('bad-version', legacyDocument({ schemaVersion: 'x' }))
    await expect(loadProject(workspace, 'bad-version')).rejects.toThrow(/schemaVersion 非法/)

    await writeLegacyProject('unknown', legacyDocument({ version: 9 }))
    await expect(loadProject(workspace, 'unknown')).rejects.toThrow(/缺少可识别的 schemaVersion 或 version/)

    await writeLegacyProject('no-episodes', legacyDocument({ episodes: undefined }))
    await expect(loadProject(workspace, 'no-episodes')).rejects.toThrow(/缺少 episodes 数组/)

    await writeLegacyProject('bad-episode', legacyDocument({ episodes: ['坏值'] }))
    await expect(loadProject(workspace, 'bad-episode')).rejects.toThrow(/episodes\[0\] 不是对象/)

    await writeLegacyProject('array-doc', [])
    await expect(loadProject(workspace, 'array-doc')).rejects.toThrow(/顶层必须是 JSON 对象/)

    const dir = projectDir(workspace, 'broken')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'project.json'), '{ 坏 JSON', 'utf8')
    await expect(loadProject(workspace, 'broken')).rejects.toThrow(/无法读取/)

    await expect(loadProject(workspace, 'missing')).rejects.toThrow(/不存在/)
  })
})

describe('Beat 稳定身份', () => {
  it('重排只改 index，beatId 跟随 Beat 移动', async () => {
    const ids = await seedBeats()
    const result = await reorderBeats(workspace, 'p1', { episode: 1, order: [3, 1, 2] })

    expect(result.episode.beats.map(beat => beat.index)).toEqual([1, 2, 3])
    expect(result.episode.beats.map(beat => beat.title)).toEqual(['Beat 3', 'Beat 1', 'Beat 2'])
    expect(result.episode.beats.map(beat => beat.beatId)).toEqual([ids[2], ids[0], ids[1]])

    const reloaded = await loadProject(workspace, 'p1')
    expect(reloaded.episodes[0]!.beats.map(beat => beat.beatId)).toEqual([ids[2], ids[0], ids[1]])
  })

  it('删除 Beat 后其余 beatId 不变', async () => {
    const ids = await seedBeats()
    const result = await reorderBeats(workspace, 'p1', { episode: 1, order: [1, 3], removed: [2] })
    expect(result.removed).toEqual([2])
    expect(result.episode.beats.map(beat => beat.index)).toEqual([1, 2])
    expect(result.episode.beats.map(beat => beat.beatId)).toEqual([ids[0], ids[2]])
  })

  it('批量写回不改 beatId，摘要里带 beatId', async () => {
    const ids = await seedBeats()
    const result = await patchBeats(workspace, 'p1', {
      patches: [
        { episode: 1, beat: 1, fields: { title: '改标题' } },
        { episode: 1, beat: 3, fields: { narration: '改旁白' } },
      ],
    })
    expect(result.episodes[0]!.beats.map(beat => beat.beatId)).toEqual(ids)
    const reloaded = await loadProject(workspace, 'p1')
    expect(reloaded.episodes[0]!.beats.map(beat => beat.beatId)).toEqual(ids)
    expect(reloaded.episodes[0]!.beats[0]!.title).toBe('改标题')
  })

  it('读模型（上下文 / 摘要）都回填 beatId', async () => {
    const ids = await seedBeats()
    const { beatContextOf } = await import('../src/story/beat-context.ts')
    const context = beatContextOf(await loadProject(workspace, 'p1'), 1, 2)
    expect(context.beatId).toBe(ids[1])
    expect(context.beat).toBe(2)
  })
})

describe('并发写保护', () => {
  it('基于过期快照的保存被拒绝，磁盘保留先写者的内容', async () => {
    await createProject(workspace, {
      id: 'p1', title: '并发', source: '雨夜。', aspectRatio: '9:16', targetEpisodes: 1, targetBeats: 3,
    })
    const first = await loadProject(workspace, 'p1')
    const second = await loadProject(workspace, 'p1')

    first.title = '先写'
    await saveProject(workspace, first)

    second.title = '后写'
    await expect(saveProject(workspace, second)).rejects.toThrow(/已被其他操作更新.*重新加载项目/)
    expect((await loadProject(workspace, 'p1')).title).toBe('先写')
  })

  it('每次成功保存递增 revision，并写进 project.json', async () => {
    await createProject(workspace, {
      id: 'p1', title: '版本', source: '雨夜。', aspectRatio: '9:16', targetEpisodes: 1, targetBeats: 3,
    })
    const project = await loadProject(workspace, 'p1')
    expect(project.revision).toBe(1)
    await saveProject(workspace, project)
    expect(project.revision).toBe(2)
    expect((await rawProject('p1')).revision).toBe(2)
  })
})

describe('canvas.json 的 schemaVersion', () => {
  it('旧裸表可读，保存后写成带版本的信封', async () => {
    const dir = projectDir(workspace, 'p1')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'canvas.json'), JSON.stringify({ note: { x: 10, y: -4 } }), 'utf8')
    expect(await loadCanvas(workspace, 'p1')).toEqual({ note: { x: 10, y: -4 } })

    const saved = await saveCanvas(workspace, 'p1', { note: { x: 10.4, y: -4.6 } })
    expect(saved).toEqual({ note: { x: 10, y: -5 } })
    const raw = JSON.parse(await readFile(join(dir, 'canvas.json'), 'utf8')) as Record<string, unknown>
    expect(raw.schemaVersion).toBe(CANVAS_SCHEMA_VERSION)
    expect(raw.positions).toEqual({ note: { x: 10, y: -5 } })
    expect(await loadCanvas(workspace, 'p1')).toEqual({ note: { x: 10, y: -5 } })
  })

  it('文件缺失回空画布；版本 / 结构非法时明确报错', async () => {
    expect(await loadCanvas(workspace, 'p1')).toEqual({})
    const dir = projectDir(workspace, 'p1')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'canvas.json')

    await writeFile(file, JSON.stringify({ schemaVersion: CANVAS_SCHEMA_VERSION + 1 }), 'utf8')
    await expect(loadCanvas(workspace, 'p1')).rejects.toThrow(/高于当前插件支持/)

    await writeFile(file, JSON.stringify({ schemaVersion: 0 }), 'utf8')
    await expect(loadCanvas(workspace, 'p1')).rejects.toThrow(/schemaVersion 非法/)

    await writeFile(file, JSON.stringify({ schemaVersion: CANVAS_SCHEMA_VERSION, positions: [] }), 'utf8')
    await expect(loadCanvas(workspace, 'p1')).rejects.toThrow(/positions 必须是对象/)

    await writeFile(file, '[]', 'utf8')
    await expect(loadCanvas(workspace, 'p1')).rejects.toThrow(/顶层必须是 JSON 对象/)

    await writeFile(file, '{ 坏 JSON', 'utf8')
    await expect(loadCanvas(workspace, 'p1')).rejects.toThrow(/canvas\.json 无法读取.*重新保存画布/)
  })
})

describe('node-configs.json 的 schemaVersion', () => {
  it('旧裸表（旧文件名）可读并迁移，保存写成新文件信封；未知节点 / kind / 字段键原样保留', async () => {
    const dir = projectDir(workspace, 'p1')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'configs.json'), JSON.stringify({ video: { video: { prompt: '旧值' } } }), 'utf8')
    expect(await loadConfigs(workspace, 'p1')).toEqual({ video: { video: { prompt: '旧值' } } })
    expect(await readFile(join(dir, 'configs.json.bak'), 'utf8')).toBe(JSON.stringify({ video: { video: { prompt: '旧值' } } }))

    const payload = { 'custom-node': { 'custom-kind': { whatever: '保留', n: 2, on: true, junk: { a: 1 } } } }
    const saved = await saveConfigs(workspace, 'p1', payload)
    expect(saved).toEqual({ 'custom-node': { 'custom-kind': { whatever: '保留', n: 2, on: true } } })

    const raw = JSON.parse(await readFile(join(dir, 'node-configs.json'), 'utf8')) as Record<string, unknown>
    expect(raw.schemaVersion).toBe(CONFIGS_SCHEMA_VERSION)
    expect(raw.nodes).toEqual(saved)
    expect(await loadConfigs(workspace, 'p1')).toEqual(saved)
  })

  it('文件缺失回空配置；版本 / 结构非法时明确报错', async () => {
    expect(await loadConfigs(workspace, 'p1')).toEqual({})
    const dir = projectDir(workspace, 'p1')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'node-configs.json')

    await writeFile(file, JSON.stringify({ schemaVersion: CONFIGS_SCHEMA_VERSION + 1 }), 'utf8')
    await expect(loadConfigs(workspace, 'p1')).rejects.toThrow(/高于当前插件支持/)

    await writeFile(file, JSON.stringify({ schemaVersion: 'x' }), 'utf8')
    await expect(loadConfigs(workspace, 'p1')).rejects.toThrow(/schemaVersion 非法/)

    await writeFile(file, JSON.stringify({ schemaVersion: CONFIGS_SCHEMA_VERSION }), 'utf8')
    await expect(loadConfigs(workspace, 'p1')).rejects.toThrow(/缺少 nodes 对象/)

    await writeFile(file, '"坏值"', 'utf8')
    await expect(loadConfigs(workspace, 'p1')).rejects.toThrow(/顶层必须是 JSON 对象/)

    await writeFile(file, '{ 坏 JSON', 'utf8')
    await expect(loadConfigs(workspace, 'p1')).rejects.toThrow(/node-configs\.json 无法读取.*重新保存节点配置/)
  })
})

describe('settings.json 的 schemaVersion', () => {
  it('旧文件（无版本字段）可读，保存后写入 schemaVersion', async () => {
    const file = settingsFile()
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, JSON.stringify({ workspaceDir: join(workspace, 'projects'), aspectRatio: '16:9' }), 'utf8')

    const loaded = await loadSettings()
    expect(loaded.aspectRatio).toBe('16:9')
    expect(loaded.workspaceDir).toBe(join(workspace, 'projects'))

    await saveSettings(loaded)
    const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    expect(raw.schemaVersion).toBe(1)
    expect(raw.aspectRatio).toBe('16:9')
    expect(await loadSettings()).toMatchObject({ aspectRatio: '16:9' })
  })

  it('版本高于当前或非法时照常读取并提示，结构损坏才报错', async () => {
    const file = settingsFile()
    await mkdir(join(file, '..'), { recursive: true })

    await writeFile(file, JSON.stringify({ schemaVersion: 99 }), 'utf8')
    const newer = await loadSettingsReport()
    expect(newer.warnings.some(line => line.includes('比当前插件支持的'))).toBe(true)

    await writeFile(file, JSON.stringify({ schemaVersion: 0 }), 'utf8')
    const invalid = await loadSettingsReport()
    expect(invalid.warnings.some(line => line.includes('schemaVersion 非法'))).toBe(true)

    await writeFile(file, '[]', 'utf8')
    await expect(loadSettings()).rejects.toThrow(/顶层必须是 JSON 对象/)
  })
})
