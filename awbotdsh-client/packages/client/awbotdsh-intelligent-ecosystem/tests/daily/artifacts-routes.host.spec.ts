import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { imageStore } from '../../src/daily/artifacts.ts'
import { dailyAction } from '../../src/daily/routes.ts'
import type { DailyService } from '../../src/daily/service.ts'

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const CREATED = '2026-01-01T00:00:00.000Z'
const UPDATED = '2026-01-05T00:00:00.000Z'

let root = ''
let homeDir = ''
let previousHome: string | undefined

beforeAll(async () => {
  previousHome = process.env.DSH_HOME
  root = await mkdtemp(join(tmpdir(), 'awb-artifacts-routes-'))
  homeDir = join(root, 'home')
  process.env.DSH_HOME = homeDir
})

afterEach(async () => {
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

function fakeService () {
  const state = { wordTitle: '周报' }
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
    list: vi.fn(() => [{ id: 2, title: '汇报', slideCount: 4, styleName: '瑞士极简', updatedAt: UPDATED }]),
    update: vi.fn(), remove: vi.fn(), undo: vi.fn(), undoAi: vi.fn(async () => ({ id: 2 })),
  }
  const excel = {
    list: vi.fn(() => [{ id: 3, title: '预算表', sheetCount: 2, rowCount: 10, cellCount: 20, updatedAt: UPDATED }]),
    rename: vi.fn(), remove: vi.fn(), undo: vi.fn(), undoAi: vi.fn(async () => ({ id: 3 })),
  }
  const pdf = {
    list: vi.fn(() => [{ id: 4, name: '合同.pdf', pages: 5, bytes: 2048, encrypted: false, createdAt: CREATED, updatedAt: UPDATED }]),
    rename: vi.fn(), remove: vi.fn(),
    snapshots: vi.fn(async () => [{ id: 's-pdf', label: '快照 v1', at: '2026-01-04', bytes: 1024 }]),
    restoreSnapshot: vi.fn(async () => ({ id: 4, name: '合同.pdf' })),
  }
  const mindmap = {
    list: vi.fn(() => [{ id: 'm1', title: '脑图', sheetCount: 1, nodeCount: 6, hasThumbnail: true, updatedAt: UPDATED }]),
    update: vi.fn(), remove: vi.fn(),
    snapshots: vi.fn(async () => [{ id: 's-mindmap', label: '快照 v1', at: '2026-01-04', bytes: 512 }]),
    restoreSnapshot: vi.fn(async () => ({ id: 'm1', title: '脑图' })),
  }
  const flowchart = {
    list: vi.fn(() => [{ id: 'f1', title: '流程', nodeCount: 3, edgeCount: 2, hasThumbnail: false, updatedAt: UPDATED }]),
    update: vi.fn(), remove: vi.fn(),
    snapshots: vi.fn(async () => [{ id: 's-flowchart', label: '快照 v1', at: '2026-01-04', bytes: 256 }]),
    restoreSnapshot: vi.fn(async () => ({ id: 'f1', title: '流程' })),
  }
  const prototype = {
    list: vi.fn(() => [{ id: 'p1', title: '原型', pageCount: 2, nodeCount: 8, hasThumbnail: true, updatedAt: UPDATED }]),
    update: vi.fn(), remove: vi.fn(),
    snapshots: vi.fn(async () => [{ id: 's-prototype', label: '快照 v1', at: '2026-01-04', bytes: 128 }]),
    restoreSnapshot: vi.fn(async () => ({ id: 'p1', title: '原型' })),
  }
  const presentation = {
    list: vi.fn(() => [{ id: 5, title: '画布', frameCount: 3, updatedAt: UPDATED }]),
    update: vi.fn(), remove: vi.fn(),
  }
  const local = {
    list: vi.fn(() => [{ id: 6, name: '客户表', rowCount: 5, createdAt: CREATED, updatedAt: UPDATED }]),
    remove: vi.fn(),
  }
  const memos = {
    list: vi.fn(() => ({ memos: [{ id: 7, name: '备忘', content: '一段内容', createdAt: CREATED, updatedAt: UPDATED }], total: 1, tags: [], archived: 0 })),
    remove: vi.fn(),
  }
  return { word, ppt, excel, pdf, mindmap, flowchart, prototype, presentation, local, memos }
}

/** 路由入口只接受完整 DailyService；断言仍读 stubbed 的 vi.fn 句柄。 */
function asService (mocks: ReturnType<typeof fakeService>): DailyService {
  return mocks as unknown as DailyService
}

describe('daily artifacts action dispatch', () => {
  it('lists artifacts with kind, q and limit query filters', async () => {
    const service = asService(fakeService())
    const result = await dailyAction(service, 'GET', 'artifacts/list', {}, new URLSearchParams('kind=word&q=周报&limit=10')) as {
      items: Array<{ id: string; title: string }>
      total: number
      counts: Record<string, number>
    }
    expect(result.items.map(item => item.id)).toEqual(['word:1'])
    expect(result.items[0]?.title).toBe('周报')
    expect(result.total).toBe(1)
    expect(result.counts).toMatchObject({
      word: 1, ppt: 1, excel: 1, pdf: 1, mindmap: 1, flowchart: 1, prototype: 1, presentation: 1, table: 1, memo: 1,
    })

    const unfiltered = await dailyAction(service, 'GET', 'artifacts/list', {}, new URLSearchParams('limit=3&offset=2&sort=title')) as {
      items: unknown[]
      total: number
    }
    expect(unfiltered.items).toHaveLength(3)
    expect(unfiltered.total).toBe(10)
  })

  it('gets one artifact by kind and id, or by combined id', async () => {
    const service = asService(fakeService())
    const summary = await dailyAction(service, 'GET', 'artifacts/get', {}, new URLSearchParams('kind=word&id=1'))
    expect(summary).toMatchObject({ id: 'word:1', kind: 'word', rawId: 1, title: '周报' })

    const combined = await dailyAction(service, 'GET', 'artifacts/get', {}, new URLSearchParams('id=pdf:4'))
    expect(combined).toMatchObject({ id: 'pdf:4', kind: 'pdf', title: '合同.pdf' })

    expect(await dailyAction(service, 'GET', 'artifacts/get', {}, new URLSearchParams('kind=word&id=999'))).toBeNull()
  })

  it('returns artifact history for a word document', async () => {
    const service = asService(fakeService())
    const history = await dailyAction(service, 'GET', 'artifacts/history', {}, new URLSearchParams('kind=word&id=1'))
    expect(history).toEqual([
      { id: 'ai:0', label: 'AI 修改 1', at: '2026-01-01', kind: 'ai-history', canRevert: true },
      { id: 'revision:r1', label: '改了标题', at: '2026-01-02', kind: 'revision', canRevert: true },
    ])
  })

  it('returns snapshot history for pdf and an empty history for kinds without history', async () => {
    const service = asService(fakeService())
    expect(await dailyAction(service, 'GET', 'artifacts/history', {}, new URLSearchParams('kind=pdf&id=4'))).toEqual([
      { id: 's-pdf', label: '快照 v1', at: '2026-01-04', kind: 'snapshot', canRevert: true },
    ])
    expect(await dailyAction(service, 'GET', 'artifacts/history', {}, new URLSearchParams('kind=table&id=6'))).toEqual([])
  })

  it('lists images from the shared image store', async () => {
    const service = asService(fakeService())
    expect(await dailyAction(service, 'GET', 'image/list', {}, new URLSearchParams())).toEqual([])
    const saved = await dailyAction(service, 'POST', 'image/save', { name: 'a.png', base64: TINY_PNG_BASE64 }, new URLSearchParams()) as { rawId: string }
    const list = await dailyAction(service, 'GET', 'image/list', {}, new URLSearchParams()) as Array<{ id: string; name: string; ext: string }>
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: saved.rawId, name: 'a.png', ext: 'png' })
  })

  it('removes an artifact and a renamed artifact keeps the new title', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    expect(await dailyAction(service, 'POST', 'artifacts/remove', { kind: 'word', id: 1 }, new URLSearchParams())).toEqual({ removed: true })
    expect(mocks.word.remove).toHaveBeenCalledWith(1)

    expect(await dailyAction(service, 'POST', 'artifacts/remove', { kind: 'table', id: 6 }, new URLSearchParams())).toEqual({ removed: true })
    expect(mocks.local.remove).toHaveBeenCalledWith(6)

    const renamed = await dailyAction(service, 'POST', 'artifacts/rename', { kind: 'word', id: 1, title: '新标题' }, new URLSearchParams())
    expect(renamed).toMatchObject({ id: 'word:1', title: '新标题' })
    expect(mocks.word.update).toHaveBeenCalledWith(1, { title: '新标题' })

    await expect(dailyAction(service, 'POST', 'artifacts/rename', { kind: 'word', id: 1, title: '' }, new URLSearchParams())).rejects.toThrow('名称不能为空')
  })

  it('reverts history through the artifacts/revert action', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    expect(await dailyAction(service, 'POST', 'artifacts/revert', { kind: 'word', id: 1, versionId: 'revision:r1' }, new URLSearchParams())).toEqual({ ok: true })
    expect(mocks.word.rejectRevision).toHaveBeenCalledWith(1, 'r1')
    expect(await dailyAction(service, 'POST', 'artifacts/revert', { kind: 'word', id: 1 }, new URLSearchParams())).toEqual({ ok: true })
    expect(mocks.word.undoAi).toHaveBeenCalledWith(1)
    expect(await dailyAction(service, 'POST', 'artifacts/revert', { kind: 'pdf', id: 4, versionId: 's-pdf' }, new URLSearchParams())).toEqual({ ok: true })
    expect(mocks.pdf.restoreSnapshot).toHaveBeenCalledWith(4, 's-pdf')
    await expect(dailyAction(service, 'POST', 'artifacts/revert', { kind: 'pdf', id: 4 }, new URLSearchParams())).rejects.toThrow('该产物类型需要指定快照版本：pdf')
    await expect(dailyAction(service, 'POST', 'artifacts/revert', { kind: 'presentation', id: 5 }, new URLSearchParams())).rejects.toThrow('暂不支持回退历史')
  })

  it('saves, updates, resolves mime for and removes an image', async () => {
    const service = asService(fakeService())
    const saved = await dailyAction(service, 'POST', 'image/save', { name: 'a.png', base64: TINY_PNG_BASE64, source: 'upload' }, new URLSearchParams()) as {
      id: string
      kind: string
      rawId: string
      title: string
      size: number
      previewUrl: string
    }
    expect(saved.kind).toBe('image')
    expect(saved.id).toBe(`image:${saved.rawId}`)
    expect(saved.title).toBe('a.png')
    expect(saved.size).toBeGreaterThan(0)
    expect(saved.previewUrl).toBe(`/api/intelligent-work/daily/download?what=image&id=${encodeURIComponent(saved.rawId)}`)

    const updated = await dailyAction(service, 'POST', 'image/update', { id: saved.rawId, name: 'b.jpg' }, new URLSearchParams())
    expect(updated).toMatchObject({ id: saved.id, kind: 'image', title: 'b.jpg' })

    expect(await dailyAction(service, 'POST', 'image/mime', { ext: 'png' }, new URLSearchParams())).toBe('image/png')
    expect(await dailyAction(service, 'POST', 'image/mime', { ext: 'svg' }, new URLSearchParams())).toBe('image/svg+xml')
    expect(await dailyAction(service, 'POST', 'image/mime', { ext: 'bin' }, new URLSearchParams())).toBe('application/octet-stream')

    expect(await dailyAction(service, 'POST', 'image/remove', { id: saved.rawId }, new URLSearchParams())).toEqual({ removed: true })
    expect(await dailyAction(service, 'GET', 'image/list', {}, new URLSearchParams())).toEqual([])
  })

  it('rejects invalid image saves and OCR of a missing image', async () => {
    const service = asService(fakeService())
    await expect(dailyAction(service, 'POST', 'image/save', { name: 'evil.exe', base64: TINY_PNG_BASE64 }, new URLSearchParams())).rejects.toThrow('不支持的图片格式')
    await expect(dailyAction(service, 'GET', 'image/ocr', {}, new URLSearchParams('id=img-missing'))).rejects.toThrow('图片不存在')
  })
})
