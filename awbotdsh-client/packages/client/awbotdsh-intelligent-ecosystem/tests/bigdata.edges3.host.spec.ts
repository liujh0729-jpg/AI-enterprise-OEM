import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IngestQueue } from '../src/bigdata/ingest.ts'
import { defaultBigdataSettings, normalizeBigdataSettings } from '../src/bigdata/settings.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { LicenseGate } from '../src/bigdata/license.ts'
import { SyncLoop } from '../src/bigdata/sync.ts'
import { QueryEngine } from '../src/bigdata/engine.ts'
import { RegistryCache } from '../src/bigdata/registry.ts'
import type { ManifestShard } from '../src/bigdata/types.ts'
import { makeDht, seedRecord } from './helpers/dht-harness.host.ts'

let home = ''
let state: BigdataState
let store: ShardStore
const settings = { ...defaultBigdataSettings(), enabled: true, originPubkey: 'k', heartbeatMs: 0 }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-edges3-'))
  process.env.DSH_HOME = home
  state = await BigdataState.open(join(home, 'state.db'))
  store = await ShardStore.create(state, join(home, 'shards'), 8 * 1024 * 1024)
})
afterEach(async () => {
  store.close()
  state.close()
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('ingest remaining branches', () => {
  it('covers supports op insert, url rejection, status filters and stats sums', async () => {
    const q = new IngestQueue({
      state,
      client: { ingest: async () => undefined } as never,
      license: { evaluate: () => ({ network_allowed: true, token_scopes: ['ingest'] }) } as never,
      contributeBack: () => true,
    })
    const row = q.enqueue({
      dataset: 'd', op: 'insert', payload: { a: 1 },
      provenance: { source_type: 'own_business', collection_method: 'x', source_urls: [], legal_confirm: true },
    })
    expect(row.op).toBe('insert')
    expect(q.list('queued')).toHaveLength(1)
    expect(q.list('sent')).toHaveLength(0)
    state.run("UPDATE inbox SET status = 'sent' WHERE id = ?", row.id)
    state.run("UPDATE inbox SET status = 'failed' WHERE id = ?", row.id)
    expect(q.stats()).toMatchObject({ sent: 0, failed: 1 })
    state.run("UPDATE inbox SET status = 'sent' WHERE id = ?", row.id)
    expect(q.stats()).toMatchObject({ sent: 1, queued: 0 })
    await expect(q.flush()).resolves.toEqual({ sent: 0, failed: 0, skipped: false })
  })

  it('keeps retryable failures queued', async () => {
    const q = new IngestQueue({
      state,
      client: { ingest: async () => { throw new Error('network') } } as never,
      license: { evaluate: () => ({ network_allowed: true, token_scopes: ['ingest'] }) } as never,
      contributeBack: () => true,
    })
    q.enqueue({ dataset: 'd', payload: { a: 1 }, provenance: { source_type: 'public_web', collection_method: 'x', source_urls: [], legal_confirm: true } })
    expect(await q.flush()).toEqual({ sent: 0, failed: 0, skipped: false })
    expect(q.stats().queued).toBe(1)
  })
})

describe('settings remaining branches', () => {
  it('clamps every numeric guard and rejects hostile values', () => {
    const normalized = normalizeBigdataSettings({
      diskBytes: -1, queryConcurrency: 99, queryQps: 0, uploadBytesPerSec: 1, heartbeatMs: 1,
      initialShards: 0, queryLimit: 0, bootstrap: ['ftp://bad', ''], peerPort: 1023,
    }, defaultBigdataSettings())
    expect(normalized.diskBytes).toBeGreaterThanOrEqual(128 * 1024 * 1024)
    expect(normalized.queryConcurrency).toBe(16)
    expect(normalized.queryQps).toBe(1)
    expect(normalized.uploadBytesPerSec).toBe(32 * 1024)
    expect(normalized.heartbeatMs).toBe(30_000)
    expect(normalized.initialShards).toBe(1)
    expect(normalized.queryLimit).toBe(1)
    // 不内置平台域名：全非法的种子被丢弃，结果为空（改用局域网发现）
    expect(normalized.bootstrap).toEqual([])
    expect(normalized.peerPort).toBe(1024)
    expect(normalizeBigdataSettings(null).enabled).toBe(false)
  })
})

describe('engine remaining branches', () => {
  it('handles blobs, bigints and deltas without op columns', async () => {
    const registry = {
      registry_version: 1,
      datasets: [{
        dataset: 'd', schema_version: '1', label: 'd', value_language: 'zh',
        columns: [{ key: 'name', label: 'n', type: 'text' }],
        filter_fields: [], shard_dimensions: [], max_rows_per_shard: 1, api_path: '/api/d/query', p2p_status: 'active', freshness_strict: false,
      }],
      removed: [], unchanged: false, fetched_at: '',
    }
    const dht = makeDht()
    seedRecord(dht, 'registry', 'all', 1, { ...registry, datasets: Object.fromEntries(registry.datasets.map(dataset => [dataset.dataset, dataset])) })
    const cache = new RegistryCache(dht, () => dht.info().publicKey, { registry: join(home, 'r.json'), manifests: join(home, 'm.json') })
    await cache.refresh(true)
    const engine = new QueryEngine(state, store, cache)
    const def: ManifestShard = {
      shard_id: 'd/city/aa/r1', dataset: 'd', dim_key: 'city', dim_value: '', dim_hash: 'aa', schema_version: '1', revision: 1,
      rows: 2, bytes: 1, sqlite_sha256: '', piece_size: 4096, merkle_root: '', pieces: [], parent_shard_id: '',
      replaced_by: [], status: 'active', created_at: '',
    }
    const path = store.pathOf(def)
    await store.ensureParent(path)
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE data (id INTEGER PRIMARY KEY, name BLOB, big INTEGER, extra TEXT, prov_type TEXT, prov_ts INTEGER)')
    db.prepare('INSERT INTO data VALUES (?, ?, ?, ?, ?, ?)').run(1, new Uint8Array([1, 2]), 9007199254740993n, 'x', 'p', 1)
    db.close()
    store.upsert({ shard: def, path, status: 'active' })
    const result = await engine.query({ dataset: 'd', filters: {}, limit: 5, scene: 's' })
    expect(result.data[0]?.name).toBeUndefined()
    const deltaPath = join(home, 'deltas', 'd', 'd1.sqlite')
    await store.ensureParent(deltaPath)
    const delta = new DatabaseSync(deltaPath)
    delta.exec('CREATE TABLE delta (id TEXT PRIMARY KEY, name TEXT)')
    delta.prepare('INSERT INTO delta VALUES (?, ?)').run('2', 'added')
    delta.close()
    state.run("INSERT INTO deltas_seen (dataset, seq, delta_id, path, status, updated_at) VALUES ('d', 1, 'x', ?, 'held', '')", deltaPath)
    const merged = await engine.query({ dataset: 'd', filters: {}, limit: 5, scene: 's' })
    expect(merged.data.map(row => row.id)).toContain('2')
  })
})

describe('sync remaining branches', () => {
  it('skips unverified manifests, missing shard definitions and empty declarations', async () => {
    state.setLicense('peer_id', 'p')
    state.setLicense('token', 't')
    let deltas = 0
    const sync = new SyncLoop({
      state, store,
      license: new LicenseGate(state, store, () => settings),
      registry: {
        refresh: async () => ({ registry_version: 1, datasets: [], removed: [], unchanged: false, fetched_at: '' }),
        snapshot: () => ({ datasets: [{ dataset: 'd', p2p_status: 'active' }, { dataset: 'e', p2p_status: 'active' }] }),
        manifest: async (dataset: string) => {
          if (dataset === 'e') throw new Error('down')
          return { dataset, manifest_version: 1, shards: [{ shard_id: 'd/city/aa/r9', dataset: 'd', status: 'active', pieces: [], bytes: 9 }], deltas: [{ delta_id: 'x', dataset: 'd', seq: 1 }], watermarks: [], signature: '', key_id: '', canonical: '', verified: false, fetched_at: '' }
        },
        manifestSnapshot: () => null,
      } as never,
      downloader: {
        enqueue: () => true,
        runOnce: async () => ({ downloaded: [], failed: [], skipped: [] }),
        downloadDelta: async () => { deltas += 1; return false },
        dueDeltaFailures: () => [],
      } as never,
      dht: { bootstrap: async () => 0, routing: { size: () => 0 }, store: async () => 0 } as never,
      client: { heartbeatLocal: () => ({ registry_version: 1, watermarks: {}, revocations: [], revocation_seq: 0, assign: [], token: '', expires_at: '', revoked: false, challenge: null, challenge_required: false }) } as never,
      settings: () => settings,
      readPeerKey: async () => 'k',
      writePeerKey: async () => undefined,
      publisherPubkey: () => '',
    })
    const report = await sync.tick()
    expect(report.manifests).toBe(1)
    expect(report.error).toBe('')
    expect(deltas).toBe(0)
    expect(store.declaredHolds()).toEqual([])
    expect(store.list()).toEqual([])
  })
})
