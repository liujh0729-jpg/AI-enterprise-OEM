import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import {
  LibraryRevisionConflict,
  createFolder,
  deleteFolder,
  listLibrary,
  removeEntry,
  transactLibrary,
  upsertEntry,
  type AssetEntry,
} from '../src/assets/library.ts'
import { attachExternalOrRollback } from '../src/assets/external.ts'
import { createProject, writeJson } from '../src/store.ts'
import { defaultSettings } from '../src/settings.ts'

let workspace = ''
const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = [
  'ALIYUN_OSS_ACCESS_KEY_ID',
  'ALIYUN_OSS_ACCESS_KEY_SECRET',
  'ALIYUN_OSS_SECURITY_TOKEN',
  'TENCENT_COS_SECRET_ID',
  'TENCENT_COS_SECRET_KEY',
  'VOLC_TOS_ACCESS_KEY_ID',
  'VOLC_TOS_SECRET_ACCESS_KEY',
]

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-ledger-'))
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    Reflect.deleteProperty(process.env, key)
  }
})

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) Reflect.deleteProperty(process.env, key)
    else process.env[key] = savedEnv[key]
  }
  await rm(workspace, { recursive: true, force: true })
})

function ledgerFile(projectId = 'p1'): string {
  return join(workspace, projectId, 'assets', 'library.json')
}

function uploadsDir(projectId = 'p1'): string {
  return join(workspace, projectId, 'assets', 'uploads')
}

async function rawLedger(projectId = 'p1'): Promise<{ revision?: number; entries: AssetEntry[]; folders: unknown[] }> {
  return JSON.parse(await readFile(ledgerFile(projectId), 'utf8')) as { revision?: number; entries: AssetEntry[]; folders: unknown[] }
}

function row(id: string, relative: string, extra: Partial<AssetEntry> = {}): AssetEntry {
  return {
    id,
    name: relative.split('/').pop() ?? id,
    relative,
    kind: relative.startsWith('references/') ? 'references' : 'uploads',
    folderId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  }
}

describe('台账并发写入（单文件序列化 + revision）', () => {
  it('20 路并发登记全部落盘，不丢条目，revision 逐次递增', async () => {
    const relatives = Array.from({ length: 20 }, (_, index) => `assets/uploads/u${String(index)}.png`)
    await Promise.all(relatives.map((relative, index) => upsertEntry(workspace, 'p1', {
      name: `u${String(index)}.png`,
      relative,
      kind: 'uploads',
    })))

    const library = await listLibrary(workspace, 'p1')
    expect(library.entries.map(entry => entry.relative).sort()).toEqual([...relatives].sort())
    // 每次登记都真正改了内容：revision 应等于写入次数，而不是被并发覆盖成 1。
    expect((await rawLedger()).revision).toBe(20)
  })

  it('20 路并发增删改无丢更新', async () => {
    for (let index = 0; index < 10; index += 1) {
      await upsertEntry(workspace, 'p1', { name: `keep${String(index)}`, relative: `assets/uploads/keep${String(index)}.png`, kind: 'uploads' })
    }
    const doomed: string[] = []
    for (let index = 0; index < 5; index += 1) {
      const entry = await upsertEntry(workspace, 'p1', { name: `gone${String(index)}`, relative: `assets/uploads/gone${String(index)}.png`, kind: 'uploads' })
      doomed.push(entry.id)
    }

    const work: Array<Promise<unknown>> = []
    for (const id of doomed) work.push(removeEntry(workspace, 'p1', id, { deleteFile: false }))
    for (let index = 0; index < 10; index += 1) {
      work.push(upsertEntry(workspace, 'p1', { name: `new${String(index)}`, relative: `references/new${String(index)}.png`, kind: 'references' }))
    }
    for (let index = 0; index < 5; index += 1) {
      work.push(upsertEntry(workspace, 'p1', { name: `renamed${String(index)}`, relative: `assets/uploads/keep${String(index)}.png`, kind: 'uploads' }))
    }
    await Promise.all(work)

    const byRelative = new Map((await listLibrary(workspace, 'p1')).entries.map(entry => [entry.relative, entry.name]))
    for (let index = 0; index < 5; index += 1) {
      expect(byRelative.get(`assets/uploads/keep${String(index)}.png`)).toBe(`renamed${String(index)}`)
      expect(byRelative.get(`assets/uploads/gone${String(index)}.png`)).toBeUndefined()
    }
    for (let index = 5; index < 10; index += 1) {
      expect(byRelative.get(`assets/uploads/keep${String(index)}.png`)).toBe(`keep${String(index)}`)
    }
    for (let index = 0; index < 10; index += 1) {
      expect(byRelative.get(`references/new${String(index)}.png`)).toBe(`new${String(index)}`)
    }
    expect(byRelative.size).toBe(20)
  })

  it('并发建/删文件夹不丢素材归属', async () => {
    const folders = await Promise.all([
      createFolder(workspace, 'p1', '甲'),
      createFolder(workspace, 'p1', '乙'),
      createFolder(workspace, 'p1', '丙'),
    ])
    await Promise.all(Array.from({ length: 10 }, (_, index) => upsertEntry(workspace, 'p1', {
      name: `f${String(index)}.png`,
      relative: `assets/uploads/f${String(index)}.png`,
      kind: 'uploads',
      folderId: folders[index % 3]?.id ?? null,
    })))
    await deleteFolder(workspace, 'p1', folders[0]?.id ?? '')
    const library = await listLibrary(workspace, 'p1')
    expect(library.folders.map(folder => folder.name).sort()).toEqual(['丙', '乙'])
    expect(library.entries).toHaveLength(10)
    expect(library.entries.every(entry => entry.folderId !== folders[0]?.id)).toBe(true)
  })
})

describe('台账 revision 冲突', () => {
  it('写入前发现磁盘被其他进程推进：重读重放，双方条目都在', async () => {
    await upsertEntry(workspace, 'p1', { name: 'base.png', relative: 'assets/uploads/base.png', kind: 'uploads' })
    expect((await rawLedger()).revision).toBe(1)

    const observed: number[] = []
    let injected = false
    const names = await transactLibrary(workspace, 'p1', async (draft) => {
      observed.push(draft.baseRevision)
      if (!injected) {
        injected = true
        // 模拟另一个进程在本事务「读之后、写之前」提交：直接改盘并把 revision 推进。
        const raw = await rawLedger()
        await writeJson(ledgerFile(), {
          revision: (raw.revision ?? 0) + 1,
          entries: [...raw.entries, row('foreign', 'assets/uploads/foreign.png')],
          folders: raw.folders,
        })
      }
      draft.entries.push(row('mine', 'assets/uploads/mine.png'))
      return draft.entries.map(entry => entry.name)
    })

    expect(observed).toEqual([1, 2])
    expect(names).toEqual(['base.png', 'foreign.png', 'mine.png'])
    const library = await listLibrary(workspace, 'p1')
    expect(library.entries.map(entry => entry.relative).sort())
      .toEqual(['assets/uploads/base.png', 'assets/uploads/foreign.png', 'assets/uploads/mine.png'])
    expect((await rawLedger()).revision).toBe(3)
  })

  it('持续冲突时抛可操作错误，不覆盖其他写者的内容', async () => {
    await upsertEntry(workspace, 'p1', { name: 'a.png', relative: 'assets/uploads/a.png', kind: 'uploads' })

    let conflict: unknown
    try {
      await transactLibrary(workspace, 'p1', async (draft) => {
        const raw = await rawLedger()
        await writeJson(ledgerFile(), {
          revision: (raw.revision ?? 0) + 1,
          entries: raw.entries,
          folders: raw.folders,
        })
        draft.entries.push(row('x', 'assets/uploads/x.png'))
      })
    } catch (error) {
      conflict = error
    }

    expect(conflict).toBeInstanceOf(LibraryRevisionConflict)
    expect((conflict as Error).message).toMatch(/revision/)
    expect((conflict as Error).message).toMatch(/重新打开项目/)
    // 冲突期间写入的内容没有被本次事务覆盖。
    const library = await listLibrary(workspace, 'p1')
    expect(library.entries.map(entry => entry.relative)).toEqual(['assets/uploads/a.png'])
  })
})

describe('旧台账兼容', () => {
  it('无 revision、含产物行与落盘预签名 URL 的旧台账可读，读取后补写 revision 并清理', async () => {
    await mkdir(join(workspace, 'p1', 'assets'), { recursive: true })
    await writeFile(ledgerFile(), JSON.stringify({
      entries: [
        row('a1', 'assets/uploads/a.png', { name: '上传' }),
        row('a2', 'ep001/frames/1.png', { name: '首帧', kind: 'frames' as never }),
        row('a3', 'references/r.png', {
          name: '参考',
          externalUrl: 'https://demo.oss-cn-hangzhou.aliyuncs.com/x.png?Signature=QUJDRA%3D%3D&security-token=TEMP-SECRET-TOKEN',
          externalKey: 'drama-assets/p1/r.png',
          externalChannel: 'aliyun',
        }),
      ],
      folders: [],
    }))

    const library = await listLibrary(workspace, 'p1')
    expect(library.entries.map(entry => entry.id)).toEqual(['a1', 'a3'])
    expect(library.entries[1]?.externalUrl).toBeUndefined()
    expect(library.entries[1]?.externalKey).toBe('drama-assets/p1/r.png')

    const raw = await rawLedger()
    expect(raw.revision).toBe(1)
    expect(JSON.stringify(raw)).not.toContain('TEMP-SECRET-TOKEN')
    expect(JSON.stringify(raw)).not.toContain('Signature=')

    // 旧文档没有 revision 也能继续写：在清理结果上递增，而不是从 0 重来。
    await upsertEntry(workspace, 'p1', { name: 'b.png', relative: 'assets/uploads/b.png', kind: 'uploads' })
    expect((await rawLedger()).revision).toBe(2)
    expect((await listLibrary(workspace, 'p1')).entries).toHaveLength(3)
  })
})

describe('pending 条目读盘清理', () => {
  it('pending 行即使带 URL/过期策略，读取时也一律丢弃并回写', async () => {
    await mkdir(join(workspace, 'p1', 'assets'), { recursive: true })
    await writeFile(ledgerFile(), JSON.stringify({
      revision: 2,
      entries: [row('p', 'assets/uploads/p.png', {
        externalKey: 'drama-assets/p1/hash.png',
        externalChannel: 'aliyun',
        externalUrl: 'https://demo.oss-cn-hangzhou.aliyuncs.com/x.png?Signature=QUJDRA%3D%3D',
        externalUrlTtl: 3600,
        externalPending: true,
      })],
      folders: [],
    }))

    const entry = (await listLibrary(workspace, 'p1')).entries[0]
    expect(entry?.externalPending).toBe(true)
    expect(entry?.externalKey).toBe('drama-assets/p1/hash.png')
    expect(entry?.externalUrl).toBeUndefined()
    expect(entry?.externalUrlTtl).toBeUndefined()
    const raw = await readFile(ledgerFile(), 'utf8')
    expect(raw).not.toContain('Signature=')
    expect(raw).not.toContain('externalUrl')
  })
})

describe('删条目与文件一致', () => {
  it('只删本次条目独占的文件，其他条目与项目引用的文件保留', async () => {
    const project = await createProject(workspace, {
      id: 'p1',
      title: '台账',
      source: '',
      aspectRatio: '16:9',
      targetEpisodes: 1,
      targetBeats: 1,
    })
    // 项目文档仍在引用 shared.png（如人物立绘），它属于共享文件。
    await writeJson(join(workspace, 'p1', 'project.json'), {
      ...project,
      characters: [{ name: '阿青', portraitFile: 'assets/uploads/shared.png' }],
    })
    await mkdir(uploadsDir(), { recursive: true })
    await writeFile(join(uploadsDir(), 'solo.png'), 'solo')
    await writeFile(join(uploadsDir(), 'shared.png'), 'shared')

    const solo = await upsertEntry(workspace, 'p1', { name: 'solo.png', relative: 'assets/uploads/solo.png', kind: 'uploads' })
    const shared = await upsertEntry(workspace, 'p1', { name: 'shared.png', relative: 'assets/uploads/shared.png', kind: 'uploads' })

    expect(await removeEntry(workspace, 'p1', solo.id)).toBe(true)
    expect(await readdir(uploadsDir())).toEqual(['shared.png'])

    expect(await removeEntry(workspace, 'p1', shared.id)).toBe(true)
    expect(await readdir(uploadsDir())).toEqual(['shared.png'])
    expect((await listLibrary(workspace, 'p1')).entries).toHaveLength(0)
  })

  it('旧台账重复行共享同一文件时，删掉最后一行才清理文件', async () => {
    await mkdir(uploadsDir('p2'), { recursive: true })
    await writeFile(join(uploadsDir('p2'), 'dup.png'), 'dup')
    await writeJson(ledgerFile('p2'), {
      revision: 3,
      entries: [row('d1', 'assets/uploads/dup.png'), row('d2', 'assets/uploads/dup.png')],
      folders: [],
    })

    expect(await removeEntry(workspace, 'p2', 'd1')).toBe(true)
    expect(await readdir(uploadsDir('p2'))).toEqual(['dup.png'])
    expect((await rawLedger('p2')).revision).toBe(4)

    expect(await removeEntry(workspace, 'p2', 'd2')).toBe(true)
    expect(await readdir(uploadsDir('p2'))).toEqual([])
  })

  it('台账之外的路径（产物/项目文件）永不随条目删除而消失', async () => {
    const dir = join(workspace, 'p3', 'ep001', 'frames')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, '1.png'), 'frame')
    await writeJson(ledgerFile('p3'), { revision: 0, entries: [row('f1', 'ep001/frames/1.png')], folders: [] })

    expect(await removeEntry(workspace, 'p3', 'f1')).toBe(true)
    expect(await readdir(dir)).toEqual(['1.png'])
  })
})

describe('外链失败补偿（台账兼容）', () => {
  function fakeCtx(platform?: { upload: () => Promise<{ id: number; url: string }>; status?: () => Promise<{ storageReady: boolean; detail: string }> }): Context {
    const services: Record<string, unknown> = {}
    if (platform !== undefined) services.awbotdshPlatformAssets = platform
    return {
      credentials: { resolve: async () => null },
      get: (name: string) => services[name],
    } as unknown as Context
  }

  it('上传期间条目被并发删除时明确报错，不回退成已失效的旧条目', async () => {
    await mkdir(uploadsDir(), { recursive: true })
    await writeFile(join(uploadsDir(), 'lost.png'), 'bytes')
    const stale = row('lost', 'assets/uploads/lost.png')
    // 平台上传成功，但条目在上传期间被并发删除：写回时找不到条目。
    const ctx = fakeCtx({
      upload: async () => {
        await removeEntry(workspace, 'p1', stale.id, { deleteFile: false })
        return { id: 9, url: 'https://cdn.example.com/9.png' }
      },
      status: async () => ({ storageReady: true, detail: '' }),
    })

    await expect(attachExternalOrRollback({
      ctx,
      settings: defaultSettings(),
      workspaceDir: workspace,
      projectId: 'p1',
      entry: stale,
      filePath: join(uploadsDir(), 'lost.png'),
    })).rejects.toThrow(/台账里已没有/)

    // 本次没有新建条目/文件：回滚不删既有文件。
    expect(await readdir(uploadsDir())).toEqual(['lost.png'])
  })

  it('回滚只删本次新建的条目，共享文件保留', async () => {
    await mkdir(uploadsDir(), { recursive: true })
    await writeFile(join(uploadsDir(), 'keeper.png'), 'bytes')
    const project = await createProject(workspace, {
      id: 'p1',
      title: '台账',
      source: '',
      aspectRatio: '16:9',
      targetEpisodes: 1,
      targetBeats: 1,
    })
    await writeJson(join(workspace, 'p1', 'project.json'), {
      ...project,
      scenes: [{ name: '雨巷', imageFile: 'assets/uploads/keeper.png' }],
    })
    const entry = await upsertEntry(workspace, 'p1', { name: 'keeper.png', relative: 'assets/uploads/keeper.png', kind: 'uploads' })
    // 平台上传失败：回滚本次新建的台账条目，文件不属于本次流程。
    const ctx = fakeCtx({
      upload: async () => { throw new Error('平台上传失败') },
      status: async () => ({ storageReady: true, detail: '' }),
    })

    await expect(attachExternalOrRollback({
      ctx,
      settings: defaultSettings(),
      workspaceDir: workspace,
      projectId: 'p1',
      entry,
      filePath: join(uploadsDir(), 'keeper.png'),
      createdEntry: true,
    })).rejects.toThrow(/平台上传失败/)

    expect((await listLibrary(workspace, 'p1')).entries).toHaveLength(0)
    expect(await readdir(uploadsDir())).toEqual(['keeper.png'])
  })

  it('回滚不误删被其他台账行共享的文件', async () => {
    await mkdir(uploadsDir('p4'), { recursive: true })
    await writeFile(join(uploadsDir('p4'), 'both.png'), 'bytes')
    await writeJson(ledgerFile('p4'), {
      revision: 1,
      entries: [row('x1', 'assets/uploads/both.png'), row('x2', 'assets/uploads/both.png')],
      folders: [],
    })
    const ctx = fakeCtx({
      upload: async () => { throw new Error('平台上传失败') },
      status: async () => ({ storageReady: true, detail: '' }),
    })

    await expect(attachExternalOrRollback({
      ctx,
      settings: defaultSettings(),
      workspaceDir: workspace,
      projectId: 'p4',
      entry: row('x1', 'assets/uploads/both.png'),
      filePath: join(uploadsDir('p4'), 'both.png'),
      createdFile: true,
      createdEntry: true,
    })).rejects.toThrow(/平台上传失败/)

    expect((await listLibrary(workspace, 'p4')).entries.map(entry => entry.id)).toEqual(['x2'])
    expect(await readdir(uploadsDir('p4'))).toEqual(['both.png'])
  })
})
