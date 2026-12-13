import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { QueryEngine, freeTextMatch } from '../src/bigdata/engine.ts'
import { RegistryCache } from '../src/bigdata/registry.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import type { ManifestShard } from '../src/bigdata/types.ts'
import { makeDht, seedRecord } from './helpers/dht-harness.host.ts'

let home = ''
let state: BigdataState
let store: ShardStore
let engine: QueryEngine

const registry = {
  registry_version: 1,
  datasets: [
    {
      dataset: 'd', schema_version: '1', label: 'd', value_language: 'zh',
      columns: [{ key: 'name', label: 'n', type: 'text' }, { key: 'city', label: 'c', type: 'text' }, { key: 'n', label: 'num', type: 'number' }],
      filter_fields: [{ key: 'city', label: 'c', value_type: 'text' }, { key: 'n', label: 'n', value_type: 'number' }],
      shard_dimensions: ['city'], max_rows_per_shard: 10, api_path: '/api/d/query', p2p_status: 'active', freshness_strict: false,
    },
  ],
  removed: [], unchanged: false, fetched_at: '',
}

function definition(id: string, dimValue: string): ManifestShard {
  return {
    shard_id: id, dataset: 'd', dim_key: 'city', dim_value: dimValue, dim_hash: id.split('/')[2] ?? 'h',
    schema_version: '1', revision: 1, rows: 1, bytes: 1, sqlite_sha256: '', piece_size: 4096,
    merkle_root: '', pieces: [], parent_shard_id: '', replaced_by: [], status: 'active', created_at: '',
  }
}

async function shard(id: string, dimValue: string, build: (db: DatabaseSync) => void): Promise<void> {
  const def = definition(id, dimValue)
  const path = store.pathOf(def)
  await store.ensureParent(path)
  const db = new DatabaseSync(path)
  build(db)
  db.close()
  store.upsert({ shard: def, path, status: 'active' })
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-engine2-'))
  process.env.DSH_HOME = home
  state = await BigdataState.open(join(home, 'state.db'))
  store = await ShardStore.create(state, join(home, 'shards'), 8 * 1024 * 1024)
  const dht = makeDht()
  seedRecord(dht, 'registry', 'all', 1, { ...registry, datasets: Object.fromEntries(registry.datasets.map(dataset => [dataset.dataset, dataset])) })
  const cache = new RegistryCache(dht, () => dht.info().publicKey, { registry: join(home, 'r.json'), manifests: join(home, 'm.json') })
  await cache.refresh(true)
  engine = new QueryEngine(state, store, cache)
})

afterEach(async () => {
  store.close()
  state.close()
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('engine edge coverage', () => {
  it('skips shards without data, unreadable sqlite files and caps scans', async () => {
    await shard('d/city/aa/r1', '广州', (db) =>{  db.exec('CREATE TABLE other (x TEXT)') })
    const brokenDef = definition('d/city/bb/r1', '广州')
    const broken = store.pathOf(brokenDef)
    await store.ensureParent(broken)
    await writeFile(broken, 'not a database')
    store.upsert({ shard: brokenDef, path: broken, status: 'active' })
    await shard('d/city/cc/r1', '广州', (db) => {
      db.exec('CREATE TABLE data (id INTEGER PRIMARY KEY, name TEXT, city TEXT, n INTEGER, prov_type TEXT, prov_ts INTEGER)')
      db.exec("INSERT INTO data VALUES (1, 'a', '广州', 5, 'p', 1), (2, 'b', '广州', 6, 'p', 2)")
    })
    const result = await engine.query({ dataset: 'd', filters: {}, limit: 1, scene: 's' }, { maxScan: 1 })
    expect(result.total_capped).toBe(true)
    expect(result.data).toHaveLength(1)
  })

  it('matches dimensions with empty values and numeric filters', async () => {
    await shard('d/city/dd/r1', '', (db) => {
      db.exec('CREATE TABLE data (id INTEGER PRIMARY KEY, name TEXT, city TEXT, n INTEGER, prov_type TEXT, prov_ts INTEGER)')
      db.exec("INSERT INTO data VALUES (1, 'a', '广州', 5, 'p', 1)")
    })
    const anyCity = await engine.query({ dataset: 'd', filters: {}, limit: 5, scene: 's' })
    expect(anyCity.data).toHaveLength(1)
    const numeric = await engine.query({ dataset: 'd', filters: { n: 5 }, limit: 5, scene: 's' })
    expect(numeric.data).toHaveLength(1)
    const unmatched = await engine.query({ dataset: 'd', filters: { n: 99 }, limit: 5, scene: 's' })
    expect(unmatched.data).toHaveLength(0)
    expect(freeTextMatch('  a "b"  ')).toBe('"a b"')
  })

  it('uses like-only free text and bigint/blob conversion', async () => {
    await shard('d/city/ee/r1', '广州', (db) => {
      db.exec('CREATE TABLE data (id INTEGER PRIMARY KEY, name TEXT, city TEXT, n INTEGER, prov_type TEXT, prov_ts INTEGER)')
      db.exec("INSERT INTO data VALUES (1, '机械', '广州', 5, 'p', 1)")
    })
    const result = await engine.query({ dataset: 'd', filters: { q: '机械' }, limit: 5, scene: 's' })
    expect(result.data[0]?.id).toBe('1')
  })

  it('isolates corrupt deltas instead of skipping them silently', async () => {
    await shard('d/city/ff/r1', '广州', (db) => {
      db.exec('CREATE TABLE data (id INTEGER PRIMARY KEY, name TEXT, city TEXT, n INTEGER, prov_type TEXT, prov_ts INTEGER)')
      db.exec("INSERT INTO data VALUES (1, 'old', '广州', 5, 'p', 1)")
    })
    const dir = join(home, 'deltas', 'd')
    await mkdir(dir, { recursive: true })
    const missing = join(dir, 'missing.sqlite')
    const corrupt = join(dir, 'corrupt.sqlite')
    const upsert = join(dir, 'ok.sqlite')
    await writeFile(corrupt, 'bad')
    const db = new DatabaseSync(upsert)
    db.exec('CREATE TABLE delta (id TEXT PRIMARY KEY, op TEXT, name TEXT)')
    db.exec("INSERT INTO delta VALUES ('1', 'upsert', 'new')")
    db.close()
    state.run("INSERT INTO deltas_seen (dataset, seq, delta_id, path, status, updated_at) VALUES ('d', 1, 'm', ?, 'held', '')", missing)
    state.run("INSERT INTO deltas_seen (dataset, seq, delta_id, path, status, updated_at) VALUES ('d', 2, 'c', ?, 'held', '')", corrupt)
    state.run("INSERT INTO deltas_seen (dataset, seq, delta_id, path, status, updated_at) VALUES ('d', 3, 'u', ?, 'held', '')", upsert)
    const result = await engine.query({ dataset: 'd', filters: {}, limit: 5, scene: 's' })
    // 缺 d1 即停止：d2/d3 都不得应用，旧值保留，结果不会假装是最新
    expect(result.data[0]?.name).toBe('old')
    expect(result.data_version.delta_seq).toBe(0)

    // 补上 d1 后，损坏的 d2 被隔离并中断；d3 仍不应用
    const ok = join(dir, 'ok1.sqlite')
    const db1 = new DatabaseSync(ok)
    db1.exec('CREATE TABLE delta (id TEXT PRIMARY KEY, op TEXT, name TEXT)')
    db1.exec("INSERT INTO delta VALUES ('9', 'upsert', 'nine')")
    db1.close()
    state.run("UPDATE deltas_seen SET path = ? WHERE dataset = 'd' AND seq = 1", ok)
    const after = await engine.query({ dataset: 'd', filters: {}, limit: 5, scene: 's' })
    expect(after.data.map(row => row.name)).toContain('nine')
    expect(after.data.find(row => row.id === '1')?.name).toBe('old')
    const quarantined = state.get<{ status: string }>("SELECT status FROM deltas_seen WHERE dataset = 'd' AND seq = 2")
    expect(quarantined?.status).toBe('corrupt')
  })
})
