import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { JsonDatabase, type JsonDatabaseOptions } from '../../src/shared/json-database.ts'
import { removeTree } from '../helpers/cleanup.host.ts'

interface TestDb {
  version: 1
  rows: string[]
}

let dir = ''
let file = ''

function emptyDb(): TestDb {
  return { version: 1, rows: [] }
}

function normalizeDb(raw: unknown): TestDb {
  const input = raw && typeof raw === 'object' ? raw as Partial<TestDb> : {}
  return {
    version: 1,
    rows: Array.isArray(input.rows) ? input.rows.filter((item): item is string => typeof item === 'string') : [],
  }
}

function makeDb(extra: Partial<JsonDatabaseOptions<TestDb>> = {}): JsonDatabase<TestDb> {
  return new JsonDatabase<TestDb>({
    file,
    label: '测试库',
    empty: emptyDb,
    normalize: normalizeDb,
    ...extra,
  })
}

async function readBack(): Promise<TestDb> {
  return JSON.parse(await readFile(file, 'utf8')) as TestDb
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shared-json-db-'))
  file = join(dir, 'db.json')
})

afterEach(async () => {
  await removeTree(dir)
})

describe('JsonDatabase', () => {
  it('seeds an empty database on disk when the file is missing', async () => {
    const db = makeDb()
    await db.init()
    expect(db.get()).toEqual(emptyDb())
    expect(await readBack()).toEqual(emptyDb())
  })

  it('resets to an empty database when the file is not JSON', async () => {
    await writeFile(file, '{broken', 'utf8')
    let corrupted = 0
    const db = makeDb({ onCorrupt: () => { corrupted += 1 } })
    await db.init()
    expect(corrupted).toBe(1)
    expect(db.get()).toEqual(emptyDb())
    expect(await readBack()).toEqual(emptyDb())
  })

  it('refuses to clear the database when the file exists but cannot be read', async () => {
    await mkdir(file)
    const db = makeDb()
    await expect(db.init()).rejects.toThrow()
    expect(() => db.get()).toThrow('测试库尚未初始化')
  })

  it('serializes concurrent mutations so every write survives', async () => {
    const db = makeDb()
    await db.init()
    await Promise.all([
      db.mutate((draft) => { draft.rows.push('a') }),
      db.mutate((draft) => { draft.rows.push('b') }),
      db.mutate((draft) => { draft.rows.push('c') }),
    ])
    expect(db.get().rows).toEqual(['a', 'b', 'c'])
    expect((await readBack()).rows).toEqual(['a', 'b', 'c'])
  })

  it('keeps the stored model when a mutation throws', async () => {
    const db = makeDb()
    await db.init()
    await db.mutate((draft) => { draft.rows.push('kept') })
    await expect(db.mutate((draft) => {
      draft.rows.push('dropped')
      throw new Error('写入失败')
    })).rejects.toThrow('写入失败')
    expect(db.get().rows).toEqual(['kept'])
    expect((await readBack()).rows).toEqual(['kept'])
  })

  it('applies the cap to the draft before persisting', async () => {
    const db = makeDb({
      cap: (draft) => {
        if (draft.rows.length > 2) draft.rows.splice(0, draft.rows.length - 2)
      },
    })
    await db.init()
    await db.mutate((draft) => { draft.rows.push('1', '2', '3') })
    expect(db.get().rows).toEqual(['2', '3'])
    expect((await readBack()).rows).toEqual(['2', '3'])
  })

  it('persists repairs made by afterLoad', async () => {
    await writeFile(file, JSON.stringify({ version: 1, rows: ['pending'] }), 'utf8')
    const db = makeDb({
      afterLoad: (draft) => {
        const interrupted = draft.rows.includes('pending')
        draft.rows = draft.rows.map(row => row === 'pending' ? 'failed' : row)
        return interrupted
      },
    })
    await db.init()
    expect(db.get().rows).toEqual(['failed'])
    expect((await readBack()).rows).toEqual(['failed'])
  })
})
