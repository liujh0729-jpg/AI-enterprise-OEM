import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MarketingStore } from '../../src/awb-marketing/store.ts'

const directories: string[] = []

async function store (): Promise<{ store: MarketingStore; file: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'marketing-store-'))
  directories.push(directory)
  const file = join(directory, 'store.json')
  const instance = new MarketingStore(file)
  await instance.init()
  return { store: instance, file }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('marketing store', () => {
  it('persists writes and reloads them from disk', async () => {
    const { store: first, file } = await store()
    const created = await first.mutate((db) => {
      const id = first.nextId(db, 'projects')
      db.projects.push({
        id,
        brand: '星链传媒',
        brandAliases: '',
        industry: '',
        competitors: [],
        platforms: [],
        status: 'ACTIVE',
        autoCollect: 0,
        autoCollectBy: '',
        autoCollectAt: null,
        note: '',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      })
      return id
    })
    expect(created).toBe(1)
    const second = new MarketingStore(file)
    await second.init()
    expect(second.snapshot().projects.map(item => item.brand)).toEqual(['星链传媒'])
  })

  it('does not publish a failed transaction', async () => {
    const { store: instance } = await store()
    await expect(instance.mutate((db) => {
      db.projects.push({
        id: 99,
        brand: '不应保留',
        brandAliases: '',
        industry: '',
        competitors: [],
        platforms: [],
        status: 'ACTIVE',
        autoCollect: 0,
        autoCollectBy: '',
        autoCollectAt: null,
        note: '',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      })
      throw new Error('rollback')
    })).rejects.toThrow('rollback')
    expect(instance.snapshot().projects).toEqual([])
  })

  it('refuses to overwrite an unreadable store file', async () => {
    // 目录占位：readFile 报 EISDIR（非 ENOENT / 非 JSON），不得按空库覆盖。
    const directory = await mkdtemp(join(tmpdir(), 'marketing-store-'))
    directories.push(directory)
    const file = join(directory, 'store.json')
    await mkdir(file, { recursive: true })
    const instance = new MarketingStore(file)
    await expect(instance.init()).rejects.toMatchObject({ code: 'EISDIR' })
  })
})
