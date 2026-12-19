/**
 * 持久化 schemaVersion 与旧格式迁移的表驱动契约覆盖
 * （ARCHITECTURE.md §4.1 / §5.4、docs/CONTRACT.md §5）。
 *
 * 每个 JSON 文档都带显式 `schemaVersion`；旧格式按文档类型迁移；
 * 高于当前版本或字段非法时必须明确报错，禁止静默回空后覆盖数据。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_VERSION } from '../src/contract/project.ts'
import { loadSettings, loadSettingsReport, saveSettings, settingsFile } from '../src/settings.ts'
import {
  LEGACY_NODE_CONFIGS_BACKUP,
  LEGACY_NODE_CONFIGS_FILE,
  NODE_CONFIGS_FILE,
  exists,
  loadCanvas,
  loadConfigs,
  loadProject,
  projectDir,
  saveCanvas,
  saveConfigs,
} from '../src/store.ts'
import {
  CANVAS_SCHEMA_VERSION,
  CONFIGS_SCHEMA_VERSION,
  PROJECT_SCHEMA_VERSION,
  SETTINGS_SCHEMA_VERSION,
} from '../src/types.ts'

const CREATED_AT = '2026-01-01T00:00:00.000Z'
const EPISODE_STAGES = { story: 'pending', script: 'pending', media: 'pending', compose: 'pending' }

let workspace = ''
let previousHome: string | undefined

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-contract-storage-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = workspace
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(workspace, { recursive: true, force: true })
})

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value), 'utf8')
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
}

function projectFile(id: string): string {
  return join(projectDir(workspace, id), 'project.json')
}

/** 旧 project.json：`version: 2`、无 schemaVersion、Beat 无 beatId、无 revision。 */
function legacyProject(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const beat = (index: number): Record<string, unknown> => ({
    index,
    title: `Beat ${String(index)}`,
    scene: '街口',
    characters: [],
    action: '走过',
    dialogue: [],
    narration: '',
    imagePrompt: '',
    videoPrompt: '',
    durationSec: 5,
  })
  return {
    version: 2,
    id: 'legacy',
    title: '旧项目',
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    sourceFile: 'source.txt',
    sourceChars: 3,
    style: { aspectRatio: '9:16', targetEpisodes: 1, targetBeats: 2, genre: '悬疑', tone: '冷' },
    stages: { ingest: 'done', episodes: 'done' },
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
      beats: [beat(1), beat(2)],
      stages: { ...EPISODE_STAGES },
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    }],
    ...overrides,
  }
}

describe('schemaVersion 常量', () => {
  it.each([
    ['project.json', PROJECT_SCHEMA_VERSION],
    ['canvas.json', CANVAS_SCHEMA_VERSION],
    ['node-configs.json', CONFIGS_SCHEMA_VERSION],
    ['settings.json', SETTINGS_SCHEMA_VERSION],
  ])('%s 的当前版本为正整数', (_name, version) => {
    expect(Number.isSafeInteger(version)).toBe(true)
    expect(version).toBeGreaterThanOrEqual(1)
  })

  it('契约与存储共用同一个项目版本号', () => {
    expect(SCHEMA_VERSION).toBe(PROJECT_SCHEMA_VERSION)
  })
})

interface MigrationCase {
  readonly case: string
  readonly seed: () => Promise<void>
  readonly migrate: () => Promise<void>
  readonly assert: () => Promise<void>
}

const MIGRATIONS: readonly MigrationCase[] = [
  {
    case: 'project.json：version:2 补齐 schemaVersion、beatId 与 revision',
    async seed() {
      await writeJson(projectFile('legacy'), legacyProject())
    },
    async migrate() {
      const project = await loadProject(workspace, 'legacy')
      expect(project.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
      expect(project.version).toBe(2)
      const ids = project.episodes[0]!.beats.map(beat => beat.beatId)
      expect(ids.every(id => typeof id === 'string' && id.length > 0)).toBe(true)
      expect(new Set(ids).size).toBe(2)
    },
    async assert() {
      const raw = await readJson(projectFile('legacy'))
      expect(raw.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
      expect(raw.revision).toBe(1)
      const first = await loadProject(workspace, 'legacy')
      const second = await loadProject(workspace, 'legacy')
      expect(second.episodes[0]!.beats.map(beat => beat.beatId))
        .toEqual(first.episodes[0]!.beats.map(beat => beat.beatId))
    },
  },
  {
    case: 'project.json：无 version 但 episodes 完整的最早期文档',
    async seed() {
      const document = legacyProject({ id: 'early' })
      delete document.version
      await writeJson(projectFile('early'), document)
    },
    async migrate() {
      const project = await loadProject(workspace, 'early')
      expect(project.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
      expect(project.version).toBe(2)
    },
    async assert() {
      expect((await readJson(projectFile('early'))).schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
    },
  },
  {
    case: 'canvas.json：裸 {node:{x,y}} 表按 schemaVersion 0 读取',
    async seed() {
      await writeJson(join(projectDir(workspace, 'canvas'), 'canvas.json'), { note: { x: 10, y: -4 } })
    },
    async migrate() {
      expect(await loadCanvas(workspace, 'canvas')).toEqual({ note: { x: 10, y: -4 } })
    },
    async assert() {
      await saveCanvas(workspace, 'canvas', { note: { x: 10.4, y: -4.6 } })
      const raw = await readJson(join(projectDir(workspace, 'canvas'), 'canvas.json'))
      expect(raw).toEqual({ schemaVersion: CANVAS_SCHEMA_VERSION, positions: { note: { x: 10, y: -5 } } })
      expect(await loadCanvas(workspace, 'canvas')).toEqual({ note: { x: 10, y: -5 } })
    },
  },
  {
    case: 'node-configs.json：旧名 configs.json 迁移为带版本的新文件',
    async seed() {
      const dir = projectDir(workspace, 'configs')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, LEGACY_NODE_CONFIGS_FILE), JSON.stringify({ video: { video: { prompt: '旧值' } } }), 'utf8')
    },
    async migrate() {
      expect(await loadConfigs(workspace, 'configs')).toEqual({ video: { video: { prompt: '旧值' } } })
    },
    async assert() {
      const dir = projectDir(workspace, 'configs')
      expect(await readJson(join(dir, NODE_CONFIGS_FILE))).toEqual({
        schemaVersion: CONFIGS_SCHEMA_VERSION,
        nodes: { video: { video: { prompt: '旧值' } } },
      })
      expect(await exists(join(dir, LEGACY_NODE_CONFIGS_FILE))).toBe(false)
      expect(await readFile(join(dir, LEGACY_NODE_CONFIGS_BACKUP), 'utf8'))
        .toBe(JSON.stringify({ video: { video: { prompt: '旧值' } } }))
      expect(await loadConfigs(workspace, 'configs')).toEqual({ video: { video: { prompt: '旧值' } } })
    },
  },
  {
    case: 'node-configs.json：新文件名里的无版本裸表',
    async seed() {
      await writeJson(join(projectDir(workspace, 'bare'), NODE_CONFIGS_FILE), {
        'custom-node': { 'custom-kind': { whatever: '保留', n: 2, on: true } },
      })
    },
    async migrate() {
      expect(await loadConfigs(workspace, 'bare')).toEqual({
        'custom-node': { 'custom-kind': { whatever: '保留', n: 2, on: true } },
      })
    },
    async assert() {
      await saveConfigs(workspace, 'bare', { 'custom-node': { 'custom-kind': { whatever: '保留' } } })
      const raw = await readJson(join(projectDir(workspace, 'bare'), NODE_CONFIGS_FILE))
      expect(raw).toEqual({
        schemaVersion: CONFIGS_SCHEMA_VERSION,
        nodes: { 'custom-node': { 'custom-kind': { whatever: '保留' } } },
      })
    },
  },
  {
    case: 'settings.json：无版本字段的裸对象',
    async seed() {
      await writeJson(settingsFile(), { workspaceDir: join(workspace, 'projects'), aspectRatio: '16:9' })
    },
    async migrate() {
      const loaded = await loadSettings()
      expect(loaded.aspectRatio).toBe('16:9')
      expect(loaded.workspaceDir).toBe(join(workspace, 'projects'))
    },
    async assert() {
      await saveSettings(await loadSettings())
      const raw = await readJson(settingsFile())
      expect(raw.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION)
      expect(raw.aspectRatio).toBe('16:9')
    },
  },
]

describe('旧格式迁移样例', () => {
  it.each(MIGRATIONS)('$case', async (testCase) => {
    await testCase.seed()
    await testCase.migrate()
    await testCase.assert()
  })
})

type DocumentCase = {
  readonly case: string
  readonly current: number
  readonly write: (value: unknown) => Promise<void>
  readonly read: () => Promise<unknown>
}

const DOCUMENTS: readonly DocumentCase[] = [
  {
    case: 'project.json',
    current: PROJECT_SCHEMA_VERSION,
    write: value => writeJson(projectFile('doc'), value),
    read: () => loadProject(workspace, 'doc'),
  },
  {
    case: 'canvas.json',
    current: CANVAS_SCHEMA_VERSION,
    write: value => writeJson(join(projectDir(workspace, 'doc'), 'canvas.json'), value),
    read: () => loadCanvas(workspace, 'doc'),
  },
  {
    case: 'node-configs.json',
    current: CONFIGS_SCHEMA_VERSION,
    write: value => writeJson(join(projectDir(workspace, 'doc'), NODE_CONFIGS_FILE), value),
    read: () => loadConfigs(workspace, 'doc'),
  },
]

describe('版本校验拒绝而非静默降级', () => {
  it.each(DOCUMENTS)('$case：高于当前版本', async (document) => {
    await document.write({ schemaVersion: document.current + 1 })
    await expect(document.read()).rejects.toThrow(/高于当前插件支持/)
  })

  it.each(DOCUMENTS)('$case：版本非法', async (document) => {
    for (const value of ['x', 0, -1, 1.5]) {
      await document.write({ schemaVersion: value })
      await expect(document.read(), String(value)).rejects.toThrow(/schemaVersion 非法/)
    }
  })

  // 设置文件例外：版本差异只作提示，设置页必须始终能打开。
  it('settings.json：高于当前版本时照常读取并提示', async () => {
    await writeJson(settingsFile(), { schemaVersion: SETTINGS_SCHEMA_VERSION + 1, aspectRatio: '16:9' })
    const report = await loadSettingsReport()
    expect(report.settings.aspectRatio).toBe('16:9')
    expect(report.warnings.some(line => line.includes('比当前插件支持的'))).toBe(true)
  })

  it('settings.json：版本非法时照常读取并提示', async () => {
    for (const value of ['x', 0, -1, 1.5]) {
      await writeJson(settingsFile(), { schemaVersion: value, aspectRatio: '4:3' })
      const report = await loadSettingsReport()
      expect(report.settings.aspectRatio, String(value)).toBe('4:3')
      expect(report.warnings.some(line => line.includes('schemaVersion 非法'))).toBe(true)
    }
  })
})

describe('结构损坏给出可操作错误', () => {
  it.each([
    ['project.json 顶层非对象', () => writeJson(projectFile('bad'), []), () => loadProject(workspace, 'bad'), /顶层必须是 JSON 对象/],
    ['project.json 无法识别版本', () => writeJson(projectFile('bad'), { version: 9 }), () => loadProject(workspace, 'bad'), /缺少可识别的 schemaVersion 或 version/],
    ['project.json 缺 episodes', () => writeJson(projectFile('bad'), { schemaVersion: PROJECT_SCHEMA_VERSION }), () => loadProject(workspace, 'bad'), /缺少 episodes 数组/],
    ['canvas.json positions 非对象', () => writeJson(join(projectDir(workspace, 'bad'), 'canvas.json'), { schemaVersion: CANVAS_SCHEMA_VERSION, positions: [] }), () => loadCanvas(workspace, 'bad'), /positions 必须是对象/],
    ['node-configs.json 缺 nodes', () => writeJson(join(projectDir(workspace, 'bad'), NODE_CONFIGS_FILE), { schemaVersion: CONFIGS_SCHEMA_VERSION }), () => loadConfigs(workspace, 'bad'), /缺少 nodes 对象/],
    ['settings.json 顶层非对象', () => writeJson(settingsFile(), []), () => loadSettings(), /顶层必须是 JSON 对象/],
  ] as const)('%s', async (_case, seed, read, message) => {
    await seed()
    await expect(read()).rejects.toThrow(message)
  })
})
