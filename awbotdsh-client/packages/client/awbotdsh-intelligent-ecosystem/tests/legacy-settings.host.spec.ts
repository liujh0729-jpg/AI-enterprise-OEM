// Node-host suites for the legacy insight core: settings.ts, store.ts, constants.ts.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COLLECTION_LIMITS,
  PURPOSE_LABELS,
  SCOPE_LABELS,
  SOURCE_KIND_LABELS,
  defaultPurposeForKind,
  isHttpUrl,
  kindsInScope,
  platformLabel,
  purposesInScope,
  resolveUrlTemplate,
  scopeOfPurpose,
  validateUrlTemplate,
} from '../src/constants.ts'
import {
  defaultSettings,
  dshHome,
  loadSettings,
  normalizeSettings,
  pluginRoot,
  reportsDir,
  saveSettings,
  settingsFile,
  storeFile,
} from '../src/settings.ts'
import { InsightStore } from '../src/store.ts'
import type { InsightContent, InsightDatabase, InsightSettings, InsightSource } from '../src/types.ts'

function seedSource(overrides: Partial<InsightSource> = {}): InsightSource {
  const now = new Date(0).toISOString()
  return {
    id: 1,
    name: '源头',
    scope: 'hotspot',
    purpose: 'hotspot',
    kind: 'platformSearch',
    platform: 'xiaohongshu',
    keyword: '护肤',
    urlTemplate: '',
    siteUrl: '',
    pageObject: 'search',
    loginRequired: false,
    status: 'active',
    note: '',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function seedContent(overrides: Partial<InsightContent> = {}): InsightContent {
  const now = new Date(0).toISOString()
  return {
    id: 1,
    kind: 'content',
    sourceId: 0,
    runId: 0,
    subscriptionId: 0,
    purpose: 'hotspot',
    title: '内容',
    url: 'https://example.com/1',
    platform: 'xiaohongshu',
    author: '作者',
    summary: '摘要',
    keywords: ['关键词'],
    tags: ['标签'],
    sentiment: 'neutral',
    likes: 1,
    comments: 1,
    shares: 1,
    views: 1,
    publishedAt: now,
    collectedAt: now,
    ...overrides,
  }
}

/** 每次 rename 前先消费该计数器：>0 时模拟一次目标被占用的 EBUSY 失败。 */
const fsControl = vi.hoisted(() => ({ failRenameTimes: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (fsControl.failRenameTimes > 0) {
        fsControl.failRenameTimes -= 1
        throw Object.assign(new Error('EBUSY: simulated rename conflict'), { code: 'EBUSY' })
      }
      return actual.rename(from, to)
    },
  }
})

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-insight-'))
  process.env.DSH_HOME = root
  await mkdir(join(root, 'awbotdsh-ecosystem'), { recursive: true })
  fsControl.failRenameTimes = 0
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

describe('settings paths', () => {
  it('derives every legacy path from DSH_HOME', () => {
    expect(dshHome()).toBe(root)
    expect(pluginRoot()).toBe(join(root, 'awbotdsh-ecosystem'))
    expect(settingsFile()).toBe(join(root, 'awbotdsh-ecosystem', 'settings.json'))
    expect(storeFile()).toBe(join(root, 'awbotdsh-ecosystem', 'store.json'))
    expect(reportsDir()).toBe(join(root, 'awbotdsh-ecosystem', 'reports'))
  })

  it('merges the legacy data directories into the renamed one without overwriting', async () => {
    const { migrateLegacyDataDir } = await import('../src/settings.ts')
    const legacy = join(root, 'awbotdsh-insight')
    const previous = join(root, 'awbotdsh-intelligent-work')
    const next = join(root, 'awbotdsh-ecosystem')
    await mkdir(join(legacy, 'reports'), { recursive: true })
    await writeFile(join(legacy, 'reports', 'old.json'), '{"legacy":true}', 'utf8')
    await mkdir(previous, { recursive: true })
    await writeFile(join(previous, 'settings.json'), JSON.stringify({ maxItemsPerRun: 3 }), 'utf8')

    const report = migrateLegacyDataDir()

    expect(report.errors).toEqual([])
    expect(report.conflicts).toEqual([])
    expect(report.target).toBe(next)
    expect(existsSync(join(next, 'reports', 'old.json'))).toBe(true)
    expect(await readFile(join(next, 'settings.json'), 'utf8')).toBe(JSON.stringify({ maxItemsPerRun: 3 }))
    // 旧目录可能仍被独立插件使用：合并只读源，不删除、不改写。
    expect(existsSync(join(legacy, 'reports', 'old.json'))).toBe(true)
    expect(existsSync(join(previous, 'settings.json'))).toBe(true)
    expect(report.sources.map(source => source.status)).toEqual(['merged', 'merged'])
  })

  it('falls back to ~/.dsh when DSH_HOME is unset', () => {
    delete process.env.DSH_HOME
    try {
      expect(dshHome()).toBe(join(homedir(), '.dsh'))
      expect(pluginRoot()).toBe(join(homedir(), '.dsh', 'awbotdsh-ecosystem'))
    } finally {
      process.env.DSH_HOME = root
      expect(dshHome()).toBe(root)
    }
  })
})

describe('normalizeSettings', () => {
  it('returns defaults for structurally invalid input', () => {
    expect(defaultSettings()).toEqual({
      appearance: 'follow',
      parserSelection: null,
      collectionEnabled: true,
      autoCollectEnabled: true,
      maxItemsPerRun: 10,
      mediaApiEnabled: false,
    })
    for (const raw of [null, undefined, 'not-an-object', 42]) {
      expect(normalizeSettings(raw)).toEqual(defaultSettings())
    }
  })

  it('normalizes the model selection and keeps base values when absent', () => {
    const base: InsightSettings = {
      appearance: 'follow',
      parserSelection: { provider: 'deepseek', model: 'reasoner' },
      collectionEnabled: false,
      autoCollectEnabled: false,
      maxItemsPerRun: 7,
      mediaApiEnabled: true,
    }
    expect(normalizeSettings({}, base)).toEqual(base)
    expect(normalizeSettings({ parserSelection: { provider: ' x ', model: ' y ' } }, base))
      .toEqual({ ...base, parserSelection: { provider: 'x', model: 'y' } })
    expect(normalizeSettings({ parserSelection: null }, base).parserSelection).toBeNull()
    expect(normalizeSettings({ parserSelection: 'nope' }, base).parserSelection).toBeNull()
    expect(normalizeSettings({ parserSelection: { provider: 'x', model: '' } }, base).parserSelection).toBeNull()
    expect(normalizeSettings({ parserSelection: { provider: 7, model: 'y' } }, base).parserSelection).toBeNull()
  })

  it('clamps booleans and maxItemsPerRun against the shared limits', () => {
    const base = defaultSettings()
    expect(normalizeSettings({ collectionEnabled: 'yes' }, base).collectionEnabled).toBe(false)
    expect(normalizeSettings({ autoCollectEnabled: 'yes' }, base).autoCollectEnabled).toBe(false)
    expect(normalizeSettings({ maxItemsPerRun: 'abc' }, base).maxItemsPerRun).toBe(base.maxItemsPerRun)
    expect(normalizeSettings({ maxItemsPerRun: 999 }, base).maxItemsPerRun).toBe(COLLECTION_LIMITS.maxItemsPerRunLimit)
    expect(normalizeSettings({ maxItemsPerRun: 0 }, base).maxItemsPerRun).toBe(1)
    expect(normalizeSettings({ maxItemsPerRun: -3 }, base).maxItemsPerRun).toBe(1)
    expect(normalizeSettings({ maxItemsPerRun: '3.7' }, base).maxItemsPerRun).toBe(3)
    expect(normalizeSettings({ mediaApiEnabled: 'yes' }, base).mediaApiEnabled).toBe(false)
    expect(normalizeSettings({ mediaApiEnabled: true }, base).mediaApiEnabled).toBe(true)
    expect(normalizeSettings({ mediaApiEnabled: undefined }, base).mediaApiEnabled).toBe(false)
  })

  it('treats null as absent for boolean fields instead of resetting them', () => {
    const base: InsightSettings = {
      appearance: 'follow',
      parserSelection: null,
      collectionEnabled: false,
      autoCollectEnabled: false,
      maxItemsPerRun: 7,
      mediaApiEnabled: true,
    }
    expect(normalizeSettings({ collectionEnabled: null, autoCollectEnabled: null, mediaApiEnabled: null, maxItemsPerRun: null }, base))
      .toEqual(base)
  })
})

describe('loadSettings / saveSettings', () => {
  it('loads defaults when the settings file is missing, corrupt, or non-object', async () => {
    expect(await loadSettings()).toEqual(defaultSettings())
    await writeFile(settingsFile(), '{oops', 'utf8')
    expect(await loadSettings()).toEqual(defaultSettings())
    await writeFile(settingsFile(), '5', 'utf8')
    expect(await loadSettings()).toEqual(defaultSettings())
  })

  it('loads and normalizes a stored settings file', async () => {
    await writeFile(settingsFile(), JSON.stringify({
      parserSelection: { provider: ' deepseek ', model: ' chat ' },
      collectionEnabled: false,
      maxItemsPerRun: 500,
    }), 'utf8')
    expect(await loadSettings()).toEqual({
      appearance: 'follow',
      parserSelection: { provider: 'deepseek', model: 'chat' },
      collectionEnabled: false,
      autoCollectEnabled: true,
      maxItemsPerRun: COLLECTION_LIMITS.maxItemsPerRunLimit,
      mediaApiEnabled: false,
    })
  })

  it('persists normalized settings atomically', async () => {
    const saved = await saveSettings({
      appearance: 'follow',
      parserSelection: { provider: 'deepseek', model: 'chat' },
      collectionEnabled: true,
      autoCollectEnabled: false,
      maxItemsPerRun: 12,
      mediaApiEnabled: true,
    })
    expect(saved).toEqual({
      appearance: 'follow',
      parserSelection: { provider: 'deepseek', model: 'chat' },
      collectionEnabled: true,
      autoCollectEnabled: false,
      maxItemsPerRun: 12,
      mediaApiEnabled: true,
    })
    expect(JSON.parse(await readFile(settingsFile(), 'utf8'))).toEqual(saved)
    expect(await loadSettings()).toEqual(saved)
  })

  it('recovers when the first rename hits a locked target', async () => {
    await saveSettings({ appearance: 'follow', parserSelection: null, collectionEnabled: true, autoCollectEnabled: true, maxItemsPerRun: 9, mediaApiEnabled: false })
    fsControl.failRenameTimes = 1
    const saved = await saveSettings({ appearance: 'follow', parserSelection: { provider: 'p', model: 'm' }, collectionEnabled: false, autoCollectEnabled: false, maxItemsPerRun: 4, mediaApiEnabled: false })
    expect(saved.maxItemsPerRun).toBe(4)
    expect(await loadSettings()).toEqual(saved)
    expect(fsControl.failRenameTimes).toBe(0)
  })
})

describe('InsightStore', () => {
  function emptyDb(): InsightDatabase {
    return {
      version: 1,
      counters: { sources: 0, subscriptions: 0, runs: 0, contents: 0, products: 0, reports: 0, prospects: 0 },
      sources: [],
      subscriptions: [],
      runs: [],
      contents: [],
      products: [],
      reports: [],
      favorites: [],
      prospects: [],
    }
  }

  it('bootstraps the default store file and keeps snapshots isolated', async () => {
    const store = new InsightStore()
    await store.init()
    const persisted = JSON.parse(await readFile(storeFile(), 'utf8')) as InsightDatabase
    expect(persisted.counters).toEqual(emptyDb().counters)
    const snapshot = store.snapshot()
    snapshot.sources.push(seedSource({ id: 99 }))
    expect(store.snapshot().sources).toEqual([])
  })

  it('normalizes legacy files with missing or malformed collections', async () => {
    const file = join(root, 'legacy-store.json')
    await writeFile(file, JSON.stringify({
      counters: { sources: 3 },
      sources: [{ id: 1, name: '旧源头' }],
      subscriptions: 'not-an-array',
      runs: [{ id: 1 }],
      contents: null,
      products: {},
      reports: [],
    }), 'utf8')
    const store = new InsightStore(file)
    await store.init()
    const db = store.snapshot()
    expect(db.counters.sources).toBe(3)
    expect(db.counters.subscriptions).toBe(0)
    expect(db.sources).toHaveLength(1)
    expect(db.subscriptions).toEqual([])
    expect(db.runs).toHaveLength(1)
    expect(db.contents).toEqual([])
    expect(db.products).toEqual([])
    expect(db.reports).toEqual([])
    expect(db.favorites).toEqual([])
    expect(db.prospects).toEqual([])
  })

  it('resets to an empty database for non-object or corrupt content', async () => {
    const scalar = join(root, 'scalar-store.json')
    await writeFile(scalar, '5', 'utf8')
    const scalarStore = new InsightStore(scalar)
    await scalarStore.init()
    expect(scalarStore.snapshot()).toEqual(emptyDb())

    const corrupt = join(root, 'corrupt-store.json')
    await writeFile(corrupt, '{broken', 'utf8')
    const corruptStore = new InsightStore(corrupt)
    await corruptStore.init()
    expect(corruptStore.snapshot()).toEqual(emptyDb())
    expect(JSON.parse(await readFile(corrupt, 'utf8'))).toEqual(emptyDb())
  })

  it('rejects snapshot and mutate before init', async () => {
    const store = new InsightStore(join(root, 'uninit.json'))
    expect(() => store.snapshot()).toThrow('智慧分析数据库尚未初始化')
    await expect(store.mutate(db => db.sources.length)).rejects.toThrow('智慧分析数据库尚未初始化')
  })

  it('serializes successful mutations to disk and rolls back failed ones', async () => {
    const file = join(root, 'mutate-store.json')
    const store = new InsightStore(file)
    await store.init()
    const created = await store.mutate((db) => {
      db.sources.push(seedSource({ id: store.nextId(db, 'sources'), name: '源头一' }))
      return db.sources.length
    })
    expect(created).toBe(1)
    expect((JSON.parse(await readFile(file, 'utf8')) as InsightDatabase).sources[0]?.name).toBe('源头一')
    expect(store.snapshot().counters.sources).toBe(1)

    await expect(store.mutate(() => {
      throw new Error('事务故意失败')
    })).rejects.toThrow('事务故意失败')
    expect(store.snapshot().sources).toHaveLength(1)

    await store.mutate((db) => {
      db.sources.push(seedSource({ id: store.nextId(db, 'sources'), name: '源头二' }))
    })
    expect(store.snapshot().sources.map(source => source.name)).toEqual(['源头一', '源头二'])
  })

  it('falls back to delete-then-rename when the target is locked', async () => {
    const file = join(root, 'locked-store.json')
    const store = new InsightStore(file)
    await store.init()
    await store.mutate((db) => {
      db.contents.push(seedContent({ id: 1, title: '第一批' }))
    })
    fsControl.failRenameTimes = 1
    await store.mutate((db) => {
      db.contents.push(seedContent({ id: 2, title: '第二批' }))
    })
    expect(fsControl.failRenameTimes).toBe(0)
    const persisted = JSON.parse(await readFile(file, 'utf8')) as InsightDatabase
    expect(persisted.contents.map(row => row.title)).toEqual(['第一批', '第二批'])
    expect(store.snapshot().contents).toHaveLength(2)
  })

  it('allocates ids from missing and existing counters', async () => {
    const store = new InsightStore(join(root, 'counters.json'))
    await store.init()
    const db = store.snapshot()
    expect(store.nextId(db, 'reports')).toBe(1)
    expect(store.nextId(db, 'reports')).toBe(2)
    expect(store.nextId(db, 'runs')).toBe(1)
  })

  it('repairs counters that are behind the stored rows or not numeric', async () => {
    const file = join(root, 'stale-counters.json')
    await writeFile(file, JSON.stringify({
      counters: { sources: 1, reports: '3', contents: -5, products: 1.9 },
      sources: [{ id: 1 }, { id: 7 }],
      reports: [{ id: 2 }],
      contents: [{ id: 4 }],
      products: [],
    }), 'utf8')
    const store = new InsightStore(file)
    await store.init()
    const db = store.snapshot()
    // 计数器落后于现存最大 id 会重号：按最大 id 补齐。
    expect(db.counters.sources).toBe(7)
    // 字符串 "3" 曾让 `+ 1` 拼成 "31"。
    expect(db.counters.reports).toBe(3)
    expect(store.nextId(db, 'reports')).toBe(4)
    // 负值与小数收敛为非负整数。
    expect(db.counters.contents).toBe(4)
    expect(db.counters.products).toBe(1)
    expect(store.nextId(db, 'sources')).toBe(8)
  })
})

describe('constants helpers', () => {
  it('maps purposes to scopes and back', () => {
    expect(purposesInScope('hotspot')).toEqual(['hotspot'])
    expect(purposesInScope('trend')).toEqual(['trend-element', 'trend-color', 'trend-commercial'])
    expect(scopeOfPurpose('hotspot')).toBe('hotspot')
    expect(scopeOfPurpose('trend-color')).toBe('trend')
  })

  it('maps kinds to scopes', () => {
    expect(kindsInScope('hotspot')).toEqual(expect.arrayContaining(['platformSearch', 'customSite']))
    expect(kindsInScope('hotspot')).not.toContain('ecomList')
    expect(kindsInScope('trend')).toContain('ecomList')
    expect(kindsInScope('trend')).toContain('customSite')
  })

  it('resolves default purposes for every kind family', () => {
    expect(defaultPurposeForKind('ecomList', 'trend')).toBe('trend-element')
    expect(defaultPurposeForKind('shopPage', 'trend')).toBe('trend-element')
    expect(defaultPurposeForKind('customSite', 'trend')).toBe('trend-element')
    expect(defaultPurposeForKind('customSite', 'hotspot')).toBe('hotspot')
    expect(defaultPurposeForKind('platformSearch', 'hotspot')).toBe('hotspot')
  })

  it('labels platforms with explicit fallbacks', () => {
    expect(platformLabel('xiaohongshu')).toBe('小红书')
    expect(platformLabel('weird-site')).toBe('weird-site')
    expect(platformLabel('')).toBe('未知来源')
    expect(SCOPE_LABELS.hotspot).toBe('全域内容热点分析')
    expect(PURPOSE_LABELS['trend-commercial']).toBe('趋势·商业选品')
    expect(SOURCE_KIND_LABELS.customSite).toBe('自定义网站源头')
  })

  it('accepts http/https URLs and rejects everything else', () => {
    expect(isHttpUrl('http://example.com')).toBe(true)
    expect(isHttpUrl('https://example.com/x?a=1')).toBe(true)
    expect(isHttpUrl('ftp://example.com')).toBe(false)
    expect(isHttpUrl('not a url')).toBe(false)
  })

  it('validates URL template rules in order', () => {
    expect(validateUrlTemplate('')).toBe('URL 模板不能为空')
    expect(validateUrlTemplate('   ')).toBe('URL 模板不能为空')
    expect(validateUrlTemplate('ftp://example.com/{keyword}', 'x')).toBe('URL 模板必须以 http:// 或 https:// 开头')
    expect(validateUrlTemplate('https://example.com/../{keyword}', 'x')).toBe('URL 模板不能包含 ..')
    expect(validateUrlTemplate('http://C:/windows/{keyword}', 'x')).toBe('URL 模板不能包含盘符路径')
    expect(validateUrlTemplate('https://example.com/{keyword}')).toBe('URL 模板含 {keyword}，请填写关键词')
    expect(validateUrlTemplate('https://example.com/{keyword}', '  ')).toBe('URL 模板含 {keyword}，请填写关键词')
    expect(validateUrlTemplate('http://exa mple.com/{keyword}', '针织')).toBe('URL 模板替换后不是合法网址')
    expect(validateUrlTemplate('https://example.com/search?q={keyword}', '针织')).toBeNull()
    expect(validateUrlTemplate('https://example.com/static')).toBeNull()
  })

  it('resolves templates with encoded keywords', () => {
    expect(resolveUrlTemplate('https://s.example.com/q?kw={keyword}', ' 早C晚A '))
      .toBe('https://s.example.com/q?kw=%E6%97%A9C%E6%99%9AA')
    expect(resolveUrlTemplate(' https://example.com/fixed ', '针织')).toBe('https://example.com/fixed')
  })
})

describe('insight appearance setting', () => {
  it('defaults to follow and accepts only known values', () => {
    expect(defaultSettings().appearance).toBe('follow')
    expect(normalizeSettings({ appearance: 'light' }).appearance).toBe('light')
    expect(normalizeSettings({ appearance: 'dark' }).appearance).toBe('dark')
    expect(normalizeSettings({ appearance: 'purple' }).appearance).toBe('follow')
    expect(normalizeSettings({}).appearance).toBe('follow')
  })
})
