import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppCenterError } from '../../src/appcenter/manifest.ts'
import { AppCenterStore, type InstalledApp } from '../../src/appcenter/store.ts'

const SHA = 'a'.repeat(64)

let dir = ''

function installed(overrides: Partial<InstalledApp> = {}): InstalledApp {
  return {
    appId: 'app_demo',
    version: '1.0.0',
    sha256: SHA,
    runtime: 'G1',
    installedAt: '2026-12-13T09:00:00.000Z',
    sourceRepo: 'owner/repo',
    ...overrides,
  }
}

async function storeOf(): Promise<AppCenterStore> {
  const store = new AppCenterStore(dir)
  await store.init()
  return store
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'awbotdsh-appcenter-store-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('AppCenterStore', () => {
  it('starts empty and exposes the ledger path', async () => {
    const store = await storeOf()
    expect(store.list()).toEqual([])
    expect(store.get('app_demo')).toBeNull()
    expect(store.file).toBe(join(dir, 'installed.json'))
  })

  it('writes, reloads and removes entries', async () => {
    const store = await storeOf()
    await store.upsert(installed())
    await store.upsert(installed({ appId: 'app_other', version: '2.1.0' }))
    expect(store.list().map(app => app.appId)).toEqual(['app_demo', 'app_other'])

    const reloaded = await storeOf()
    expect(reloaded.get('app_demo')).toMatchObject({ version: '1.0.0', sha256: SHA, runtime: 'G1', sourceRepo: 'owner/repo' })

    expect(await reloaded.remove('app_demo')).toBe(true)
    expect(await reloaded.remove('app_demo')).toBe(false)
    expect(reloaded.list().map(app => app.appId)).toEqual(['app_other'])
    expect((await storeOf()).list().map(app => app.appId)).toEqual(['app_other'])
  })

  it('keeps the ledger file private and atomic', async () => {
    const store = await storeOf()
    await store.upsert(installed())
    const raw = JSON.parse(await readFile(store.file, 'utf8')) as { schema: number; apps: unknown[] }
    expect(raw.schema).toBe(1)
    expect(raw.apps).toHaveLength(1)
    if (process.platform !== 'win32') {
      expect((await stat(store.file)).mode & 0o777).toBe(0o600)
    }
  })

  it('replaces the record of the same appId (upgrade keeps one current version)', async () => {
    const store = await storeOf()
    await store.upsert(installed())
    await store.upsert(installed({ version: '1.1.0', sha256: 'b'.repeat(64) }))
    expect(store.list()).toHaveLength(1)
    expect(store.get('app_demo')?.version).toBe('1.1.0')
  })

  it('rejects malformed entries without touching the ledger', async () => {
    const store = await storeOf()
    await store.upsert(installed())
    await expect(store.upsert(installed({ sha256: 'nope' }))).rejects.toBeInstanceOf(AppCenterError)
    await expect(store.upsert(installed({ runtime: 'G9' as never }))).rejects.toMatchObject({ code: 'ledger.invalid-entry' })
    await expect(store.upsert(installed({ installedAt: 'yesterday' }))).rejects.toMatchObject({ code: 'ledger.invalid-entry' })
    expect(store.list()).toHaveLength(1)
    expect(store.get('app_demo')?.sha256).toBe(SHA)
  })

  it('drops corrupt records instead of failing the whole ledger', async () => {
    const store = await storeOf()
    await writeFile(store.file, JSON.stringify({
      schema: 1,
      apps: [installed(), { appId: 'broken' }, installed({ appId: 'app_ok' })],
    }))
    const reopened = await storeOf()
    expect(reopened.list().map(app => app.appId)).toEqual(['app_demo', 'app_ok'])
  })

  it('treats a corrupt file or unknown schema as empty', async () => {
    const store = await storeOf()
    await writeFile(store.file, '{not json')
    expect((await storeOf()).list()).toEqual([])
    await writeFile(store.file, JSON.stringify({ schema: 2, apps: [installed()] }))
    expect((await storeOf()).list()).toEqual([])
    expect(store.list()).toEqual([])
  })

  it('serializes concurrent upserts so no write is lost', async () => {
    const store = await storeOf()
    await Promise.all([
      store.upsert(installed({ appId: 'app_a' })),
      store.upsert(installed({ appId: 'app_b' })),
      store.upsert(installed({ appId: 'app_c' })),
    ])
    expect((await storeOf()).list().map(app => app.appId)).toEqual(['app_a', 'app_b', 'app_c'])
  })
})
