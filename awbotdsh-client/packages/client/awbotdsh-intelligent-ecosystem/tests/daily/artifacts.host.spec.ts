import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DailyService } from '../../src/daily/service.ts'
import {
  classifyPreview, digestOf, getArtifact, historyOf, imageDir, imageMime, imageRecordSummary, imageStore,
  IMAGE_EXTENSIONS, ImageStore, listArtifacts, listAllArtifacts, MAX_IMAGE_BYTES,
  removeArtifact, renameArtifact, revertArtifact, artifactKindLabel,
} from '../../src/daily/artifacts.ts'

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const TINY_PNG_BYTES = new Uint8Array(Buffer.from(TINY_PNG_BASE64, 'base64'))

let root = ''
let homeDir = ''
let previousHome: string | undefined

beforeAll(async () => {
  previousHome = process.env.DSH_HOME
  root = await mkdtemp(join(tmpdir(), 'awb-artifacts-'))
  homeDir = join(root, 'home')
  process.env.DSH_HOME = homeDir
})

afterEach(async () => {
  // 共享图片库是进程单例，测试之间清理，避免影响后续聚合断言。
  try {
    const store = await imageStore()
    for (const item of store.list()) await store.remove(item.id)
  } catch { /* 尚未初始化时忽略。 */ }
})

afterAll(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(root, { recursive: true, force: true })
})

describe('imageMime', () => {
  it('maps supported extensions and falls back to octet-stream', () => {
    expect(imageMime('png')).toBe('image/png')
    expect(imageMime('jpg')).toBe('image/jpeg')
    expect(imageMime('JPEG')).toBe('image/jpeg')
    expect(imageMime('svg')).toBe('image/svg+xml')
    expect(imageMime('webp')).toBe('image/webp')
    expect(imageMime('exe')).toBe('application/octet-stream')
    expect(imageMime('')).toBe('application/octet-stream')
  })
})

describe('ImageStore', () => {
  let dir = ''
  let store: ImageStore

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'awb-artifacts-store-'))
    store = new ImageStore(join(dir, 'index.json'))
    await store.init()
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('derives the bytes directory from pluginRoot()', () => {
    expect(imageDir()).toBe(join(homeDir, 'awbotdsh-ecosystem', 'images'))
  })

  it('saves, lists, reads bytes, renames and removes an image', async () => {
    const record = await store.save({ name: 'a.png', base64: TINY_PNG_BASE64 })
    expect(record.id).toMatch(/^img-/)
    expect(record.ext).toBe('png')
    expect(record.name).toBe('a.png')
    expect(record.bytes).toBe(TINY_PNG_BYTES.length)

    expect(store.list().map(item => item.id)).toContain(record.id)
    expect(store.get(record.id)).toEqual(record)

    const stored = await store.bytes(record.id)
    expect(stored.record.id).toBe(record.id)
    expect(Array.from(stored.bytes)).toEqual(Array.from(TINY_PNG_BYTES))

    // 正文图片目录固定在索引文件同级的 files/ 下，与全局 DSH_HOME 无关。
    const file = join(dir, 'files', `${record.id}.png`)
    expect(store.pathOf(record.id)).toBe(file)
    expect(existsSync(file)).toBe(true)

    const renamed = await store.rename(record.id, 'b.jpg')
    expect(renamed.name).toBe('b.jpg')
    expect(renamed.ext).toBe('jpg')
    expect(existsSync(join(dir, 'files', `${record.id}.jpg`))).toBe(true)
    expect(existsSync(file)).toBe(false)
    expect(store.get(record.id)?.name).toBe('b.jpg')

    await store.remove(record.id)
    expect(store.get(record.id)).toBeUndefined()
    expect(store.list()).toHaveLength(0)
    expect(existsSync(join(dir, 'files', `${record.id}.jpg`))).toBe(false)
  })

  it('accepts raw bytes and data URL base64', async () => {
    const raw = await store.save({ name: 'raw.webp', bytes: TINY_PNG_BYTES })
    expect(raw.ext).toBe('webp')
    expect(raw.bytes).toBe(TINY_PNG_BYTES.length)
    const dataUrl = await store.save({ name: 'inline.png', base64: `data:image/png;base64,${TINY_PNG_BASE64}` })
    expect(dataUrl.ext).toBe('png')
    expect((await store.bytes(dataUrl.id)).bytes.length).toBe(TINY_PNG_BYTES.length)
  })

  it('rejects unsupported extensions', async () => {
    await expect(store.save({ name: 'evil.exe', base64: TINY_PNG_BASE64 })).rejects.toThrow('不支持的图片格式')
    await expect(store.save({ name: 'noext', base64: TINY_PNG_BASE64 })).rejects.toThrow('不支持的图片格式')
    const saved = await store.save({ name: 'ok.png', base64: TINY_PNG_BASE64 })
    await expect(store.rename(saved.id, 'evil.exe')).rejects.toThrow('不支持的图片格式')
  })

  it('rejects empty content, missing content and oversized bytes', async () => {
    await expect(store.save({ name: 'a.png', base64: '' })).rejects.toThrow('缺少图片内容')
    await expect(store.save({ name: 'a.png' })).rejects.toThrow('缺少图片内容')
    await expect(store.save({ name: 'a.png', bytes: new Uint8Array(0) })).rejects.toThrow('图片内容为空')
    await expect(store.save({ name: 'a.png', base64: Buffer.from('').toString('base64') })).rejects.toThrow('缺少图片内容')
    const oversize = new Uint8Array(MAX_IMAGE_BYTES + 1)
    await expect(store.save({ name: 'big.png', bytes: oversize })).rejects.toThrow('MB 上限')
    expect(store.list()).toHaveLength(0)
  })

  it('rejects missing ids and sanitizes stored file paths', async () => {
    await expect(store.bytes('img-missing')).rejects.toThrow('图片不存在')
    expect(() => store.pathOf('img-missing')).toThrow('图片不存在')
    await expect(store.rename('img-missing', 'x.png')).rejects.toThrow('图片不存在')
    const saved = await store.save({ name: '../..//a.png', base64: TINY_PNG_BASE64 })
    expect(saved.name).toBe('.._..__a.png')
    expect(store.pathOf(saved.id)).toBe(join(dir, 'files', `${saved.id}.png`))
  })

  it('persists the index so a new store instance sees saved records', async () => {
    const saved = await store.save({ name: 'a.png', base64: TINY_PNG_BASE64 })
    const reopened = new ImageStore(join(dir, 'index.json'))
    await reopened.init()
    expect(reopened.get(saved.id)?.name).toBe('a.png')
    expect(imageRecordSummary(saved)).toMatchObject({
      id: `image:${saved.id}`,
      kind: 'image',
      rawId: saved.id,
      title: 'a.png',
      previewKind: 'image',
      editable: false,
    })
  })

  it('supports extension list constants and labels', () => {
    expect(IMAGE_EXTENSIONS).toContain('png')
    expect(IMAGE_EXTENSIONS).toContain('svg')
    expect(MAX_IMAGE_BYTES).toBe(50 * 1024 * 1024)
    expect(artifactKindLabel('word')).toBe('Word')
    expect(artifactKindLabel('image')).toBe('图片')
    expect(classifyPreview('pdf')).toBe('pdf')
    expect(digestOf(TINY_PNG_BYTES)).toHaveLength(64)
  })
})

// ---- fake daily service -------------------------------------------------

const CREATED = '2026-01-01T00:00:00.000Z'
const UPDATED = '2026-01-05T00:00:00.000Z'

interface FakeState {
  wordTitle: string
  pptTitle: string
  excelTitle: string
  pdfTitle: string
  mindmapTitle: string
  flowchartTitle: string
  prototypeTitle: string
  presentationTitle: string
  tableTitle: string
}

function fakeState (): FakeState {
  return {
    wordTitle: '周报',
    pptTitle: '汇报',
    excelTitle: '预算表',
    pdfTitle: '合同.pdf',
    mindmapTitle: '脑图',
    flowchartTitle: '流程',
    prototypeTitle: '原型',
    presentationTitle: '画布',
    tableTitle: '客户表',
  }
}

function fakeService (state: FakeState = fakeState()) {
  const word = {
    list: vi.fn(() => [{ id: 1, title: state.wordTitle, blockCount: 3, charCount: 120, createdAt: CREATED, updatedAt: UPDATED }]),
    get: vi.fn(() => ({ id: 1, title: state.wordTitle })),
    update: vi.fn(async (_id: number, patch: { title?: string }) => {
      if (patch.title) state.wordTitle = patch.title
      return { id: 1, title: state.wordTitle }
    }),
    remove: vi.fn(async () => ({ deleted: true })),
    revisions: vi.fn((_id: number) => [{ label: 'AI 修改 1', instruction: 'x', at: '2026-01-01', canRevert: true }]),
    trackedRevisions: vi.fn((_id: number) => [{ id: 'r1', blockId: 'b1', kind: 'replace', summary: '改了标题', author: 'a', createdAt: '2026-01-02', status: 'pending' }]),
    acceptRevision: vi.fn(async () => ({ id: 1 })),
    rejectRevision: vi.fn(async () => ({ id: 1 })),
    undo: vi.fn(async () => ({ id: 1 })),
    undoAi: vi.fn(async () => ({ id: 1 })),
  }
  const ppt = {
    list: vi.fn(() => [{ id: 2, title: state.pptTitle, slideCount: 4, styleName: '瑞士极简', updatedAt: UPDATED }]),
    get: vi.fn(() => ({ id: 2, title: state.pptTitle })),
    update: vi.fn(async (_id: number, patch: { title?: string }) => {
      if (patch.title) state.pptTitle = patch.title
      return { id: 2, title: state.pptTitle }
    }),
    remove: vi.fn(async () => ({ deleted: true })),
    revisions: vi.fn((_id: number) => [{ label: 'AI 改稿', index: 0, canRevert: true }]),
    undo: vi.fn(async () => ({ id: 2 })),
    undoAi: vi.fn(async () => ({ id: 2 })),
  }
  const excel = {
    list: vi.fn(() => [{ id: 3, title: state.excelTitle, sheetCount: 2, rowCount: 10, cellCount: 20, updatedAt: UPDATED }]),
    get: vi.fn(() => ({ id: 3, title: state.excelTitle })),
    rename: vi.fn(async (_id: number, title: string) => { state.excelTitle = title; return { id: 3, title } }),
    remove: vi.fn(async () => ({ deleted: true })),
    revisions: vi.fn((_id: number) => [{ label: 'AI 修改', instruction: '', at: '2026-01-03', canRevert: true }]),
    undo: vi.fn(async () => ({ id: 3 })),
    undoAi: vi.fn(async () => ({ id: 3 })),
  }
  const pdf = {
    list: vi.fn(() => [{ id: 4, name: state.pdfTitle, pages: 5, bytes: 2048, encrypted: false, createdAt: CREATED, updatedAt: UPDATED }]),
    get: vi.fn(() => ({ id: 4, name: state.pdfTitle })),
    rename: vi.fn(async (_id: number, name: string) => { state.pdfTitle = name; return { id: 4, name } }),
    remove: vi.fn(async () => ({ deleted: true })),
    snapshots: vi.fn(async (_id: number) => [{ id: 's-pdf', label: '快照 v1', at: '2026-01-04', bytes: 1024 }]),
    restoreSnapshot: vi.fn(async (_id: number, _snapshotId: string) => ({ id: 4, name: state.pdfTitle })),
  }
  const mindmap = {
    list: vi.fn(() => [{ id: 'm1', title: state.mindmapTitle, sheetCount: 1, nodeCount: 6, hasThumbnail: true, updatedAt: UPDATED }]),
    get: vi.fn(() => ({ id: 'm1', title: state.mindmapTitle })),
    update: vi.fn(async (_id: string, patch: { title?: string }) => { if (patch.title) state.mindmapTitle = patch.title; return { id: 'm1', title: state.mindmapTitle } }),
    remove: vi.fn(async () => ({ deleted: true })),
    snapshots: vi.fn(async (_id: string) => [{ id: 's-mindmap', label: '快照 v1', at: '2026-01-04', bytes: 512 }]),
    restoreSnapshot: vi.fn(async (_id: string, _snapshotId: string) => ({ id: 'm1', title: state.mindmapTitle })),
  }
  const flowchart = {
    list: vi.fn(() => [{ id: 'f1', title: state.flowchartTitle, nodeCount: 3, edgeCount: 2, hasThumbnail: false, updatedAt: UPDATED }]),
    get: vi.fn(() => ({ id: 'f1', title: state.flowchartTitle })),
    update: vi.fn(async (_id: string, patch: { title?: string }) => { if (patch.title) state.flowchartTitle = patch.title; return { id: 'f1', title: state.flowchartTitle } }),
    remove: vi.fn(async () => ({ deleted: true })),
    snapshots: vi.fn(async (_id: string) => [{ id: 's-flowchart', label: '快照 v1', at: '2026-01-04', bytes: 256 }]),
    restoreSnapshot: vi.fn(async (_id: string, _snapshotId: string) => ({ id: 'f1', title: state.flowchartTitle })),
  }
  const prototype = {
    list: vi.fn(() => [{ id: 'p1', title: state.prototypeTitle, pageCount: 2, nodeCount: 8, hasThumbnail: true, updatedAt: UPDATED }]),
    get: vi.fn(() => ({ id: 'p1', title: state.prototypeTitle })),
    update: vi.fn(async (_id: string, patch: { title?: string }) => { if (patch.title) state.prototypeTitle = patch.title; return { id: 'p1', title: state.prototypeTitle } }),
    remove: vi.fn(async () => ({ deleted: true })),
    snapshots: vi.fn(async (_id: string) => [{ id: 's-prototype', label: '快照 v1', at: '2026-01-04', bytes: 128 }]),
    restoreSnapshot: vi.fn(async (_id: string, _snapshotId: string) => ({ id: 'p1', title: state.prototypeTitle })),
  }
  const presentation = {
    list: vi.fn(() => [{ id: 5, title: state.presentationTitle, frameCount: 3, updatedAt: UPDATED }]),
    get: vi.fn(() => ({ id: 5, title: state.presentationTitle })),
    update: vi.fn(async (_id: number, patch: { title?: string }) => {
      if (patch.title) state.presentationTitle = patch.title
      return { id: 5, title: state.presentationTitle }
    }),
    remove: vi.fn(async () => ({ deleted: true })),
  }
  const local = {
    list: vi.fn(() => [{ id: 6, name: state.tableTitle, rowCount: 5, createdAt: CREATED, updatedAt: UPDATED }]),
    get: vi.fn(() => ({ id: 6, name: state.tableTitle })),
    update: vi.fn(async (_id: number, patch: { name?: string }) => {
      if (patch.name) state.tableTitle = patch.name
      return { id: 6, name: state.tableTitle }
    }),
    remove: vi.fn(async () => ({ deleted: true })),
  }
  const memos = {
    list: vi.fn(() => ({ memos: [{ id: 7, name: '备忘', content: '一段内容', createdAt: CREATED, updatedAt: UPDATED }], total: 1, tags: [], archived: 0 })),
    get: vi.fn(() => ({ id: 7, name: '备忘' })),
    remove: vi.fn(async () => ({ deleted: true })),
  }
  const creation = {
    listProjects: vi.fn(async () => ({
      projects: [{
        id: 'proj-1', title: '短剧项目', sourceChars: 120, hasSource: true, createdAt: CREATED, updatedAt: UPDATED,
        aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, chapters: 2, episodes: 3, characters: 1, scenes: 1,
      }],
      warnings: [],
    })),
    removeProject: vi.fn(async () => ({ removed: true, id: 'proj-1' })),
    renameProject: vi.fn(async () => ({})),
  }
  return { word, ppt, excel, pdf, mindmap, flowchart, prototype, presentation, local, memos, creation }
}

type FakeMocks = ReturnType<typeof fakeService>

function asService (mocks: FakeMocks): DailyService {
  return mocks as unknown as DailyService
}

describe('listArtifacts', () => {
  it('aggregates all kinds with stable ids, counts and recent-first order', async () => {
    const mocks = fakeService()
    const result = await listArtifacts(asService(mocks))
    expect(result.total).toBe(11)
    expect(result.items.map(item => item.id).sort()).toEqual([
      'creation:proj-1', 'excel:3', 'flowchart:f1', 'memo:7', 'mindmap:m1', 'pdf:4',
      'ppt:2', 'presentation:5', 'prototype:p1', 'table:6', 'word:1',
    ])
    expect(result.counts).toMatchObject({
      word: 1, ppt: 1, excel: 1, pdf: 1, mindmap: 1, flowchart: 1,
      prototype: 1, presentation: 1, table: 1, memo: 1, creation: 1,
    })
    expect(result.items.find(item => item.id === 'word:1')).toMatchObject({
      kind: 'word', rawId: 1, title: '周报', previewKind: 'word', editable: true,
      subtitle: 'AI Word · 3 块 · 120 字',
      downloadUrl: '/api/intelligent-work/daily/download?what=word&id=1',
    })
    expect(result.items.find(item => item.id === 'ppt:2')).toMatchObject({
      title: '汇报', subtitle: 'AI PPT · 4 页 · 瑞士极简',
    })
    expect(result.items.find(item => item.id === 'pdf:4')).toMatchObject({
      title: '合同.pdf', size: 2048,
      previewUrl: '/api/intelligent-work/daily/download?what=pdf&id=4&disposition=inline',
      downloadUrl: '/api/intelligent-work/daily/download?what=pdf&id=4',
    })
    expect(result.items.find(item => item.id === 'mindmap:m1')).toMatchObject({
      title: '脑图', updatedAt: UPDATED,
      thumbnailUrl: '/api/intelligent-work/daily/mindmap/asset?id=m1&name=thumbnail.svg',
    })
    expect(result.items.find(item => item.id === 'flowchart:f1')?.thumbnailUrl).toBeUndefined()
    expect(result.items.find(item => item.id === 'memo:7')).toMatchObject({
      title: '备忘', subtitle: '备忘录 · 一段内容',
    })
    expect(result.items.find(item => item.id === 'creation:proj-1')).toMatchObject({
      kind: 'creation', rawId: 'proj-1', title: '短剧项目', previewKind: 'creation', editable: true,
      subtitle: '创作项目 · 2 章 · 3 集 · 120 字', createdAt: CREATED, updatedAt: UPDATED,
    })
    expect(result.items.find(item => item.id === 'creation:proj-1')?.previewUrl).toBeUndefined()
    expect(result.items.find(item => item.id === 'creation:proj-1')?.downloadUrl).toBeUndefined()
    expect(artifactKindLabel('creation')).toBe('创作项目')
  })

  it('sorts by updatedAt desc, then title, and by title when requested', async () => {
    const mocks = fakeService()
    mocks.word.list.mockReturnValue([{ id: 1, title: '旧文档', blockCount: 1, charCount: 10, createdAt: CREATED, updatedAt: '2025-01-01T00:00:00.000Z' }])
    mocks.ppt.list.mockReturnValue([{ id: 2, title: '新演示', slideCount: 1, styleName: '极简', updatedAt: '2026-06-01T00:00:00.000Z' }])
    const recent = await listArtifacts(asService(mocks))
    expect(recent.items[0]?.id).toBe('ppt:2')
    expect(recent.items.at(-1)?.id).toBe('word:1')

    const byTitle = await listArtifacts(asService(mocks), { sort: 'title' })
    const titles = byTitle.items.map(item => item.title)
    const expected = [...titles].sort((a, b) => a.localeCompare(b, 'zh-CN'))
    expect(titles).toEqual(expected)
    expect(byTitle.items[0]?.title).toBe('备忘')
  })

  it('filters by kind and case-insensitive q, then paginates with a pre-pagination total', async () => {
    const mocks = fakeService()
    const onlyWord = await listArtifacts(asService(mocks), { kind: 'word' })
    expect(onlyWord.items.map(item => item.id)).toEqual(['word:1'])
    expect(onlyWord.total).toBe(1)
    // counts stay global across the unfiltered aggregation
    expect(onlyWord.counts.word).toBe(1)
    expect(onlyWord.counts.pdf).toBe(1)

    const all = await listArtifacts(asService(mocks), { kind: 'all' })
    expect(all.total).toBe(11)

    const search = await listArtifacts(asService(mocks), { q: '周报' })
    expect(search.items.map(item => item.id)).toEqual(['word:1'])
    expect(search.total).toBe(1)

    mocks.word.list.mockReturnValue([{ id: 1, title: 'Weekly Report', blockCount: 1, charCount: 10, createdAt: CREATED, updatedAt: UPDATED }])
    const caseInsensitive = await listArtifacts(asService(mocks), { q: 'weekly report' })
    expect(caseInsensitive.items.map(item => item.id)).toEqual(['word:1'])
    const upper = await listArtifacts(asService(mocks), { q: 'WEEKLY' })
    expect(upper.items.map(item => item.id)).toEqual(['word:1'])

    const page1 = await listArtifacts(asService(mocks), { limit: 3, offset: 0 })
    expect(page1.items).toHaveLength(3)
    expect(page1.total).toBe(11)
    const page2 = await listArtifacts(asService(mocks), { limit: 3, offset: 3 })
    expect(page2.items).toHaveLength(3)
    expect(page2.total).toBe(11)
    expect(page2.items.map(item => item.id)).not.toEqual(page1.items.map(item => item.id))
    const page4 = await listArtifacts(asService(mocks), { limit: 3, offset: 9 })
    expect(page4.items).toHaveLength(2)
    expect(page4.total).toBe(11)
  })

  it('isolates a failing domain without dropping the others', async () => {
    const mocks = fakeService()
    mocks.word.list.mockImplementation(() => { throw new Error('读盘失败') })
    mocks.memos.list.mockImplementation(() => { throw new Error('读盘失败') })
    const result = await listArtifacts(asService(mocks))
    expect(result.items.map(item => item.id)).not.toContain('word:1')
    expect(result.items.map(item => item.id)).not.toContain('memo:7')
    expect(result.items).toHaveLength(9)
    expect(result.total).toBe(9)
  })
})

describe('getArtifact', () => {
  it('resolves by explicit kind+id and by combined kind:id', async () => {
    const service = asService(fakeService())
    const direct = await getArtifact(service, 'word', 1)
    expect(direct).toMatchObject({ id: 'word:1', kind: 'word', rawId: 1, title: '周报' })

    const combined = await getArtifact(service, '', 'word:1')
    expect(combined).toMatchObject({ id: 'word:1', title: '周报' })

    const combinedInKind = await getArtifact(service, 'word:1', undefined)
    expect(combinedInKind).toMatchObject({ id: 'word:1' })

    expect(await getArtifact(service, 'word', 999)).toBeNull()
    expect(await getArtifact(service, '', 'word:999')).toBeNull()
    expect(await getArtifact(service, 'pdf', '4')).toMatchObject({ id: 'pdf:4', title: '合同.pdf' })
  })

  it('resolves a creation project with chapter, episode and source stats', async () => {
    const service = asService(fakeService())
    const project = await getArtifact(service, 'creation', 'proj-1')
    expect(project).toMatchObject({
      id: 'creation:proj-1', kind: 'creation', rawId: 'proj-1', title: '短剧项目',
      previewKind: 'creation', editable: true, createdAt: CREATED, updatedAt: UPDATED,
    })
    expect(project?.subtitle).toContain('2 章')
    expect(project?.subtitle).toContain('3 集')
    expect(project?.subtitle).toContain('120 字')
    expect(await getArtifact(service, '', 'creation:proj-1')).toMatchObject({ id: 'creation:proj-1', title: '短剧项目' })
    expect(await getArtifact(service, 'creation', 'missing')).toBeNull()
  })
})

describe('historyOf', () => {
  it('maps word AI history and tracked revisions', async () => {
    const service = asService(fakeService())
    const items = await historyOf(service, 'word', 1)
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({ id: 'ai:0', label: 'AI 修改 1', at: '2026-01-01', kind: 'ai-history', canRevert: true })
    expect(items[1]).toEqual({ id: 'revision:r1', label: '改了标题', at: '2026-01-02', kind: 'revision', canRevert: true })
  })

  it('marks non-pending tracked revisions as not revertable', async () => {
    const mocks = fakeService()
    mocks.word.trackedRevisions.mockReturnValue([
      { id: 'r1', blockId: 'b1', kind: 'replace', summary: '已接受', author: 'a', createdAt: '2026-01-02', status: 'accepted' },
      { id: 'r2', blockId: 'b2', kind: 'replace', summary: '待处理', author: 'a', createdAt: '2026-01-03', status: 'pending' },
    ])
    const items = await historyOf(asService(mocks), 'word', 1)
    expect(items.filter(item => item.kind === 'revision').map(item => item.canRevert)).toEqual([false, true])
  })

  it('maps ppt and excel AI history, and maps snapshots for pdf/mindmap/flowchart/prototype', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    expect(await historyOf(service, 'ppt', 2)).toEqual([
      { id: 'ai:0', label: 'AI 改稿', at: '', kind: 'ai-history', canRevert: true },
    ])
    expect(await historyOf(service, 'excel', 3)).toEqual([
      { id: 'ai:2026-01-03', label: 'AI 修改', at: '2026-01-03', kind: 'ai-history', canRevert: true },
    ])
    expect(await historyOf(service, 'pdf', 4)).toEqual([
      { id: 's-pdf', label: '快照 v1', at: '2026-01-04', kind: 'snapshot', canRevert: true },
    ])
    expect(await historyOf(service, 'mindmap', 'm1')).toEqual([
      { id: 's-mindmap', label: '快照 v1', at: '2026-01-04', kind: 'snapshot', canRevert: true },
    ])
    expect(await historyOf(service, 'flowchart', 'f1')).toEqual([
      { id: 's-flowchart', label: '快照 v1', at: '2026-01-04', kind: 'snapshot', canRevert: true },
    ])
    expect(await historyOf(service, 'prototype', 'p1')).toEqual([
      { id: 's-prototype', label: '快照 v1', at: '2026-01-04', kind: 'snapshot', canRevert: true },
    ])
    expect(mocks.pdf.snapshots).toHaveBeenCalledWith(4)
    expect(mocks.mindmap.snapshots).toHaveBeenCalledWith('m1')
    expect(await historyOf(service, 'presentation', 5)).toEqual([])
    expect(await historyOf(service, 'creation', 'proj-1')).toEqual([])
    expect(await historyOf(service, '', 1)).toEqual([])
    expect(await historyOf(service, 'word', '')).toEqual([])
  })
})

describe('revertArtifact', () => {
  it('routes word revisions to rejectRevision and word AI history to undo', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    expect(await revertArtifact(service, 'word', 1, 'revision:r1')).toEqual({ ok: true })
    expect(mocks.word.rejectRevision).toHaveBeenCalledWith(1, 'r1')
    expect(mocks.word.acceptRevision).not.toHaveBeenCalled()
    expect(mocks.word.undo).not.toHaveBeenCalled()

    expect(await revertArtifact(service, 'word', 1)).toEqual({ ok: true })
    expect(mocks.word.undoAi).toHaveBeenCalledWith(1)
    expect(mocks.word.acceptRevision).not.toHaveBeenCalled()
  })

  it('routes ppt and excel to undo', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    expect(await revertArtifact(service, 'ppt', '2', 'ai:0')).toEqual({ ok: true })
    expect(mocks.ppt.undoAi).toHaveBeenCalledWith(2)
    expect(await revertArtifact(service, 'excel', 3)).toEqual({ ok: true })
    expect(mocks.excel.undoAi).toHaveBeenCalledWith(3)
  })

  it('marks only the newest AI history entry revertable and rejects older ai versions', async () => {
    const mocks = fakeService()
    mocks.ppt.revisions.mockReturnValue([
      { label: 'AI 第二次改稿', index: 1, canRevert: true },
      { label: 'AI 第一次改稿', index: 0, canRevert: false },
    ])
    const service = asService(mocks)
    const history = await historyOf(service, 'ppt', 2)
    expect(history.map(item => item.canRevert)).toEqual([true, false])
    expect(history.map(item => item.id)).toEqual(['ai:1', 'ai:0'])
    await expect(revertArtifact(service, 'ppt', 2, 'ai:0')).rejects.toThrow('AI 历史只能回退最新一条记录')
    expect(mocks.ppt.undoAi).not.toHaveBeenCalled()
    expect(await revertArtifact(service, 'ppt', 2, 'ai:1')).toEqual({ ok: true })
    expect(mocks.ppt.undoAi).toHaveBeenCalledWith(2)
  })

  it('marks AI history not revertable when the top undo entry is a manual edit', async () => {
    const mocks = fakeService()
    mocks.word.revisions.mockReturnValue([
      { label: 'AI 修改 1', instruction: 'x', at: '2026-01-01', canRevert: false },
    ])
    mocks.excel.revisions.mockReturnValue([
      { label: 'AI 修改', instruction: 'y', at: '2026-01-03', canRevert: false },
    ])
    const service = asService(mocks)
    expect((await historyOf(service, 'word', 1))[0]).toMatchObject({ kind: 'ai-history', canRevert: false })
    expect((await historyOf(service, 'excel', 3))[0]).toMatchObject({ kind: 'ai-history', canRevert: false })
  })

  it('restores pdf/mindmap/flowchart/prototype snapshots when a version is given', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    expect(await revertArtifact(service, 'pdf', 4, 's-pdf')).toEqual({ ok: true })
    expect(mocks.pdf.restoreSnapshot).toHaveBeenCalledWith(4, 's-pdf')
    expect(await revertArtifact(service, 'mindmap', 'm1', 's-mindmap')).toEqual({ ok: true })
    expect(mocks.mindmap.restoreSnapshot).toHaveBeenCalledWith('m1', 's-mindmap')
    expect(await revertArtifact(service, 'flowchart', 'f1', 's-flowchart')).toEqual({ ok: true })
    expect(mocks.flowchart.restoreSnapshot).toHaveBeenCalledWith('f1', 's-flowchart')
    expect(await revertArtifact(service, 'prototype', 'p1', 's-prototype')).toEqual({ ok: true })
    expect(mocks.prototype.restoreSnapshot).toHaveBeenCalledWith('p1', 's-prototype')
  })

  it('rejects unknown version ids instead of silently undoing the latest AI edit', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    await expect(revertArtifact(service, 'word', 1, 'garbage-version')).rejects.toThrow('不支持的版本：garbage-version')
    await expect(revertArtifact(service, 'ppt', 2, 'revision:abc')).rejects.toThrow('不支持的版本：revision:abc')
    await expect(revertArtifact(service, 'excel', 3, 'whatever')).rejects.toThrow('不支持的版本：whatever')
    expect(mocks.word.undoAi).not.toHaveBeenCalled()
    expect(mocks.ppt.undoAi).not.toHaveBeenCalled()
    expect(mocks.excel.undoAi).not.toHaveBeenCalled()
  })

  it('rejects AI history revert when the newest AI entry is not revertable', async () => {
    const mocks = fakeService()
    mocks.word.revisions.mockReturnValue([
      { label: 'AI 修改 1', instruction: 'x', at: '2026-01-01', canRevert: false },
    ])
    const service = asService(mocks)
    await expect(revertArtifact(service, 'word', 1, 'ai:0')).rejects.toThrow('最近一步不是 AI 修改')
    expect(mocks.word.undoAi).not.toHaveBeenCalled()
  })

  it('rejects tracked revision revert for missing or non-pending revisions', async () => {
    const mocks = fakeService()
    mocks.word.trackedRevisions.mockReturnValue([
      { id: 'r-done', blockId: 'b1', kind: 'replace', summary: '已处理', author: 'a', createdAt: '2026-01-02', status: 'accepted' },
      { id: 'r-wait', blockId: 'b2', kind: 'replace', summary: '待处理', author: 'a', createdAt: '2026-01-03', status: 'pending' },
    ])
    const service = asService(mocks)
    await expect(revertArtifact(service, 'word', 1, 'revision:missing')).rejects.toThrow('修订不存在：missing')
    await expect(revertArtifact(service, 'word', 1, 'revision:r-done')).rejects.toThrow('修订 r-done 已处理')
    expect(mocks.word.rejectRevision).not.toHaveBeenCalled()
    expect(await revertArtifact(service, 'word', 1, 'revision:r-wait')).toEqual({ ok: true })
    expect(mocks.word.rejectRevision).toHaveBeenCalledWith(1, 'r-wait')
  })

  it('requires a snapshot version for snapshot kinds and rejects unsupported kinds and missing arguments', async () => {
    const service = asService(fakeService())
    await expect(revertArtifact(service, 'pdf', 4)).rejects.toThrow('该产物类型需要指定快照版本：pdf')
    await expect(revertArtifact(service, 'mindmap', 'm1')).rejects.toThrow('该产物类型需要指定快照版本：mindmap')
    await expect(revertArtifact(service, 'presentation', 5)).rejects.toThrow('该产物类型暂不支持回退历史：presentation')
    await expect(revertArtifact(service, '', 1)).rejects.toThrow('缺少产物类型或 id')
    await expect(revertArtifact(service, 'word', '')).rejects.toThrow('缺少产物类型或 id')
  })
})

describe('removeArtifact', () => {
  it('routes each kind to its underlying remove method', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    expect(await removeArtifact(service, 'word', 1)).toEqual({ removed: true })
    expect(mocks.word.remove).toHaveBeenCalledWith(1)
    expect(await removeArtifact(service, 'ppt', 2)).toEqual({ removed: true })
    expect(mocks.ppt.remove).toHaveBeenCalledWith(2)
    expect(await removeArtifact(service, 'excel', 3)).toEqual({ removed: true })
    expect(mocks.excel.remove).toHaveBeenCalledWith(3)
    expect(await removeArtifact(service, 'pdf', 4)).toEqual({ removed: true })
    expect(mocks.pdf.remove).toHaveBeenCalledWith(4)
    expect(await removeArtifact(service, 'mindmap', 'm1')).toEqual({ removed: true })
    expect(mocks.mindmap.remove).toHaveBeenCalledWith('m1')
    expect(await removeArtifact(service, 'flowchart', 'f1')).toEqual({ removed: true })
    expect(mocks.flowchart.remove).toHaveBeenCalledWith('f1')
    expect(await removeArtifact(service, 'prototype', 'p1')).toEqual({ removed: true })
    expect(mocks.prototype.remove).toHaveBeenCalledWith('p1')
    expect(await removeArtifact(service, 'presentation', 5)).toEqual({ removed: true })
    expect(mocks.presentation.remove).toHaveBeenCalledWith(5)
    expect(await removeArtifact(service, 'table', 6)).toEqual({ removed: true })
    expect(mocks.local.remove).toHaveBeenCalledWith(6)
    expect(await removeArtifact(service, 'memo', 7)).toEqual({ removed: true })
    expect(mocks.memos.remove).toHaveBeenCalledWith(7)
    expect(await removeArtifact(service, 'creation', 'proj-1')).toEqual({ removed: true })
    expect(mocks.creation.removeProject).toHaveBeenCalledWith('proj-1')
  })

  it('routes image removal to imageStore().remove', async () => {
    const store = await imageStore()
    const saved = await store.save({ name: 'gallery.png', base64: TINY_PNG_BASE64 })
    expect(await removeArtifact(asService(fakeService()), 'image', saved.id)).toEqual({ removed: true })
    expect(store.get(saved.id)).toBeUndefined()
    expect(store.list().find(item => item.id === saved.id)).toBeUndefined()
  })

  it('rejects unsupported kinds and missing arguments', async () => {
    const service = asService(fakeService())
    await expect(removeArtifact(service, 'nope', 1)).rejects.toThrow('不支持的产物类型：nope')
    await expect(removeArtifact(service, '', 1)).rejects.toThrow('缺少产物类型或 id')
    await expect(removeArtifact(service, 'word', '')).rejects.toThrow('缺少产物类型或 id')
  })
})

describe('renameArtifact', () => {
  it('routes each kind to its underlying rename/update method and returns the refreshed summary', async () => {
    const state = fakeState()
    const mocks = fakeService(state)
    const service = asService(mocks)

    await expect(renameArtifact(service, 'word', 1, '新周报')).resolves.toMatchObject({ id: 'word:1', title: '新周报' })
    expect(mocks.word.update).toHaveBeenCalledWith(1, { title: '新周报' })

    await expect(renameArtifact(service, 'ppt', 2, '新汇报')).resolves.toMatchObject({ id: 'ppt:2', title: '新汇报' })
    expect(mocks.ppt.update).toHaveBeenCalledWith(2, { title: '新汇报' })

    await expect(renameArtifact(service, 'excel', 3, '新预算')).resolves.toMatchObject({ id: 'excel:3', title: '新预算' })
    expect(mocks.excel.rename).toHaveBeenCalledWith(3, '新预算')

    await expect(renameArtifact(service, 'pdf', 4, '新合同.pdf')).resolves.toMatchObject({ id: 'pdf:4', title: '新合同.pdf' })
    expect(mocks.pdf.rename).toHaveBeenCalledWith(4, '新合同.pdf')

    await expect(renameArtifact(service, 'mindmap', 'm1', '新脑图')).resolves.toMatchObject({ id: 'mindmap:m1', title: '新脑图' })
    expect(mocks.mindmap.update).toHaveBeenCalledWith('m1', { title: '新脑图' })

    await expect(renameArtifact(service, 'flowchart', 'f1', '新流程')).resolves.toMatchObject({ id: 'flowchart:f1', title: '新流程' })
    expect(mocks.flowchart.update).toHaveBeenCalledWith('f1', { title: '新流程' })

    await expect(renameArtifact(service, 'prototype', 'p1', '新原型')).resolves.toMatchObject({ id: 'prototype:p1', title: '新原型' })
    expect(mocks.prototype.update).toHaveBeenCalledWith('p1', { title: '新原型' })

    await expect(renameArtifact(service, 'presentation', 5, '新画布')).resolves.toMatchObject({ id: 'presentation:5', title: '新画布' })
    expect(mocks.presentation.update).toHaveBeenCalledWith(5, { title: '新画布' })

    await expect(renameArtifact(service, 'creation', 'proj-1', '新标题')).resolves.toMatchObject({ id: 'creation:proj-1' })
    expect(mocks.creation.renameProject).toHaveBeenCalledWith('proj-1', '新标题')

    await expect(renameArtifact(service, 'table', 6, '新表名')).resolves.toMatchObject({ id: 'table:6', title: '新表名' })
    expect(mocks.local.update).toHaveBeenCalledWith(6, { name: '新表名' })
  })

  it('renames an image through imageStore()', async () => {
    const store = await imageStore()
    const saved = await store.save({ name: 'a.png', base64: TINY_PNG_BASE64 })
    const updated = await renameArtifact(asService(fakeService()), 'image', saved.id, 'b.jpg')
    expect(updated).toMatchObject({ id: `image:${saved.id}`, kind: 'image', title: 'b.jpg' })
    expect(store.get(saved.id)?.ext).toBe('jpg')
    expect(store.get(saved.id)?.name).toBe('b.jpg')
  })

  it('rejects empty titles, unsupported kinds and missing arguments', async () => {
    const service = asService(fakeService())
    await expect(renameArtifact(service, 'memo', 7, '新备忘')).rejects.toThrow('备忘录没有名称，不支持重命名')
    await expect(renameArtifact(service, 'word', 1, '')).rejects.toThrow('名称不能为空')
    await expect(renameArtifact(service, 'word', 1, '   ')).rejects.toThrow('名称不能为空')
    await expect(renameArtifact(service, 'word', 1, undefined)).rejects.toThrow('名称不能为空')
    await expect(renameArtifact(service, 'nope', 1, 'x')).rejects.toThrow('不支持的产物类型：nope')
    await expect(renameArtifact(service, '', 1, 'x')).rejects.toThrow('缺少产物类型或 id')
  })

  it('writes the image bytes file under the isolated DSH_HOME', async () => {
    const store = await imageStore()
    const saved = await store.save({ name: 'env.png', base64: TINY_PNG_BASE64 })
    const file = join(homeDir, 'awbotdsh-ecosystem', 'images', 'files', `${saved.id}.png`)
    expect(existsSync(file)).toBe(true)
    expect(await readFile(file)).toEqual(Buffer.from(TINY_PNG_BYTES))
    const index = join(homeDir, 'awbotdsh-ecosystem', 'images', 'index.json')
    const persisted = JSON.parse(await readFile(index, 'utf8')) as { items: Array<{ id: string }> }
    expect(persisted.items.some(item => item.id === saved.id)).toBe(true)
  })
})

describe('listAllArtifacts tolerates creation failures', () => {
  it('keeps other domains when creation.listProjects throws', async () => {
    const mocks = fakeService()
    mocks.creation.listProjects.mockImplementation(async () => { throw new Error('创作项目读盘失败') })
    const result = await listArtifacts(asService(mocks))
    expect(result.items.map(item => item.id)).not.toContain('creation:proj-1')
    expect(result.total).toBe(10)
  })

  it('works with a legacy service that has no creation domain', async () => {
    const { creation: _creation, ...legacy } = fakeService()
    const result = await listArtifacts(asService(legacy as unknown as FakeMocks))
    expect(result.items.map(item => item.id)).not.toContain('creation:proj-1')
    expect(result.total).toBe(10)
  })
})

describe('listAllArtifacts includes shared image store records', () => {
  it('merges saved images into the aggregate list', async () => {
    const store = await imageStore()
    const saved = await store.save({ name: 'shot.png', base64: TINY_PNG_BASE64 })
    const all = await listAllArtifacts(asService(fakeService()))
    expect(all.find(item => item.id === `image:${saved.id}`)).toMatchObject({
      kind: 'image',
      title: 'shot.png',
      previewKind: 'image',
      downloadUrl: `/api/intelligent-work/daily/download?what=image&id=${saved.id}`,
    })
    const filtered = await listArtifacts(asService(fakeService()), { kind: 'image' })
    expect(filtered.total).toBe(1)
    expect(filtered.items[0]?.id).toBe(`image:${saved.id}`)
  })
})
