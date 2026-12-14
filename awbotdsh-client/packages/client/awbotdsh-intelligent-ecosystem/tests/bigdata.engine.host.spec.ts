import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { QueryEngine } from '../src/bigdata/engine.ts'
import { compactDeltas } from '../src/p2p/delta-compact.ts'
import { deltasDir } from '../src/bigdata/settings.ts'
import { IngestQueue } from '../src/bigdata/ingest.ts'
import { P2PError } from '../src/bigdata/errors.ts'
import { RegistryCache } from '../src/bigdata/registry.ts'
import { makeDht, seedRecord } from './helpers/dht-harness.host.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import type { ManifestShard } from '../src/bigdata/types.ts'

let root = ''
let state: BigdataState
let store: ShardStore

const registryPayload = {
  registry_version: 3,
  datasets: {
    enterprise: {
      schema_version: '3.1', label: '企业信息', value_language: 'zh',
      columns: [{ key: 'name', type: 'text' }, { key: 'city', type: 'text' }],
      filter_fields: [{ key: 'city', label: '城市', value_type: 'text' }],
      shard_dimensions: ['city'], max_rows_per_shard: 1000, api_path: '/api/enterprise/query', p2p_status: 'active',
    },
  },
  removed: [],
}

function shardDefinition(): ManifestShard {
  return {
    shard_id: 'enterprise/city/ab12/r1',
    dataset: 'enterprise',
    dim_key: 'city',
    dim_value: '广州',
    dim_hash: 'ab12',
    schema_version: '1',
    revision: 1,
    rows: 3,
    bytes: 1024,
    sqlite_sha256: '',
    piece_size: 4096,
    merkle_root: '',
    pieces: [],
    parent_shard_id: '',
    replaced_by: [],
    status: 'active',
    created_at: new Date().toISOString(),
  }
}

function makeShardDatabase(path: string): void {
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE data (id TEXT PRIMARY KEY, name TEXT, city TEXT, prov_type TEXT, prov_ts INTEGER)')
  db.exec("CREATE VIRTUAL TABLE fts USING fts5(name, tokenize='unicode61')")
  const insert = db.prepare('INSERT INTO data (id, name, city, prov_type, prov_ts) VALUES (?, ?, ?, ?, ?)')
  insert.run('1', '广州机械五金厂', '广州', 'public_web', 1700000000)
  insert.run('2', '广州精密加工厂', '广州', 'public_web', 1700000001)
  insert.run('3', '上海五金门店', '上海', 'public_web', 1700000002)
  const fts = db.prepare('INSERT INTO fts (rowid, name) VALUES (?, ?)')
  fts.run(1, '广州机械五金厂')
  fts.run(2, '广州精密加工厂')
  fts.run(3, '上海五金门店')
  db.close()
}

function makeDeltaDatabase(path: string): void {
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE delta (id TEXT PRIMARY KEY, op TEXT, name TEXT, city TEXT, prov_type TEXT, prov_ts INTEGER)')
  const insert = db.prepare('INSERT INTO delta (id, op, name, city, prov_type, prov_ts) VALUES (?, ?, ?, ?, ?, ?)')
  insert.run('1', 'tombstone', '广州机械五金厂', '广州', 'public_web', 1700000000)
  insert.run('2', 'upsert', '广州精密加工厂（更新）', '广州', 'public_web', 1700000001)
  insert.run('4', 'upsert', '广州新线索', '广州', 'public_web', 1700000003)
  db.close()
}

async function prepare(): Promise<{ engine: QueryEngine; registry: RegistryCache }> {
  const dht = makeDht()
  seedRecord(dht, 'registry', 'all', 3, registryPayload)
  const registry = new RegistryCache(dht, () => dht.info().publicKey, {
    registry: join(root, 'bigdata', 'registry.json'),
    manifests: join(root, 'bigdata', 'manifest.json'),
  })
  await registry.refresh(true)
  const shard = shardDefinition()
  const path = store.pathOf(shard)
  await store.ensureParent(path)
  makeShardDatabase(path)
  store.upsert({ shard, path, status: 'active' })
  return { engine: new QueryEngine(state, store, registry), registry }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-engine-'))
  process.env.DSH_HOME = root
  state = await BigdataState.open(join(root, 'bigdata', 'state.db'))
  store = await ShardStore.create(state, join(root, 'bigdata', 'shards'), 1024 * 1024)
})

afterEach(async () => {
  store.close()
  state.close()
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

describe('bigdata query engine', () => {
  it('filters by whitelisted fields, enforces limits and reports totals', async () => {
    const { engine } = await prepare()
    const result = await engine.query({ dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 'test' })
    expect(result.served_by).toBe('local')
    expect(result.total).toBe(2)
    expect(result.data.map(row => row.id).sort()).toEqual(['1', '2'])
    expect(result.data[0]?.prov_type).toBe('public_web')

    const limited = await engine.query({ dataset: 'enterprise', filters: { city: '广州' }, limit: 1, scene: 'test' })
    expect(limited.data).toHaveLength(1)
    expect(limited.total).toBe(2)
  })

  it('uses full-text search when available', async () => {
    const { engine } = await prepare()
    const result = await engine.query({ dataset: 'enterprise', filters: { q: '精密' }, limit: 10, scene: 'test' })
    expect(result.data.map(row => row.id)).toEqual(['2'])
  })

  it('rejects unknown filters, unknown datasets and shards outside the dimension', async () => {
    const { engine } = await prepare()
    await expect(engine.query({ dataset: 'enterprise', filters: { phone: '123' }, limit: 10, scene: 't' })).rejects.toThrow(/白名单/)
    await expect(engine.query({ dataset: 'missing', filters: {}, limit: 10, scene: 't' })).rejects.toThrow(/数据集不存在/)
    await expect(engine.query({ dataset: 'enterprise', filters: { city: '上海' }, limit: 10, scene: 't' })).rejects.toThrow(P2PError)
  })

  it('restricts peer-facing queries to declared shards', async () => {
    const { engine } = await prepare()
    await expect(engine.query(
      { dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 't' },
      { shardFilter: () => false },
    )).rejects.toThrow(P2PError)
    const allowed = await engine.query(
      { dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 't' },
      { shardFilter: () => true },
    )
    expect(allowed.data).toHaveLength(2)
  })

  it('overlays deltas: upsert wins and tombstones disappear', async () => {
    const { engine } = await prepare()
    const deltaPath = join(root, 'bigdata', 'deltas', 'enterprise', 'd1.sqlite')
    await store.ensureParent(deltaPath)
    makeDeltaDatabase(deltaPath)
    state.run(
      "INSERT INTO deltas_seen (dataset, seq, delta_id, sha256, row_count, path, status, updated_at) VALUES ('enterprise', 1, 'd1', '', 3, ?, 'held', '')",
      deltaPath,
    )
    const result = await engine.query({ dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 't' })
    const ids = result.data.map(row => row.id)
    expect(ids).not.toContain('1')
    expect(ids).toContain('2')
    expect(result.data.find(row => row.id === '2')?.name).toBe('广州精密加工厂（更新）')
    expect(result.data.find(row => row.id === '4')?.name).toBe('广州新线索')
  })

  it('applies tombstones even when the deleted row misses the query filter', async () => {
    const { engine } = await prepare()
    const deltaPath = join(root, 'bigdata', 'deltas', 'enterprise', 'd1.sqlite')
    await store.ensureParent(deltaPath)
    // 墓碑行不含 city 列：若墓碑只从带筛选的 SELECT 推导，广州行就不会被删除
    const db = new DatabaseSync(deltaPath)
    db.exec('CREATE TABLE delta (id TEXT PRIMARY KEY, op TEXT, name TEXT)')
    db.exec("INSERT INTO delta (id, op, name) VALUES ('1', 'tombstone', '')")
    db.close()
    state.run(
      "INSERT INTO deltas_seen (dataset, seq, delta_id, sha256, row_count, path, status, updated_at) VALUES ('enterprise', 1, 'd1', '', 1, ?, 'held', '')",
      deltaPath,
    )
    const result = await engine.query({ dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 't' })
    expect(result.data.map(row => row.id)).not.toContain('1')
  })

  it('stops at a gap instead of applying later deltas out of order', async () => {
    const { engine } = await prepare()
    for (const seq of [1, 3]) {
      const deltaPath = join(root, 'bigdata', 'deltas', 'enterprise', `d${seq}.sqlite`)
      await store.ensureParent(deltaPath)
      const db = new DatabaseSync(deltaPath)
      db.exec('CREATE TABLE delta (id TEXT PRIMARY KEY, op TEXT, name TEXT)')
      db.prepare("INSERT INTO delta (id, op, name) VALUES ('2', 'upsert', ?)").run(`seq-${seq}`)
      db.close()
      state.run(
        "INSERT INTO deltas_seen (dataset, seq, delta_id, sha256, row_count, path, status, updated_at) VALUES ('enterprise', ?, ?, '', 1, ?, 'held', '')",
        seq, `d${seq}`, deltaPath,
      )
    }
    const result = await engine.query({ dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 't' })
    // d1 已应用；d3 因缺 d2 不得应用，行仍是 d1 的值
    expect(result.data.find(row => row.id === '2')?.name).toBe('seq-1')
    const watermark = state.get<{ applied_seq: number }>('SELECT applied_seq FROM dataset_watermark WHERE dataset = ?', 'enterprise')
    expect(Number(watermark?.applied_seq)).toBe(1)
  })

  it('quarantines a corrupt delta and stops applying beyond it', async () => {
    const { engine } = await prepare()
    const badPath = join(root, 'bigdata', 'deltas', 'enterprise', 'd1.sqlite')
    await store.ensureParent(badPath)
    const { writeFile } = await import('node:fs/promises')
    await writeFile(badPath, 'not a sqlite file')
    state.run(
      "INSERT INTO deltas_seen (dataset, seq, delta_id, sha256, row_count, path, status, updated_at) VALUES ('enterprise', 1, 'd1', '', 1, ?, 'held', '')",
      badPath,
    )
    const result = await engine.query({ dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 't' })
    expect(result.data.map(row => row.id).sort()).toEqual(['1', '2'])
    const seen = state.get<{ status: string }>("SELECT status FROM deltas_seen WHERE dataset = 'enterprise' AND seq = 1")
    expect(seen?.status).toBe('corrupt')
  })

  it('flags stale results when only a superseded shard can answer', async () => {
    const { engine } = await prepare()
    const shard = shardDefinition()
    state.run('UPDATE shards SET status = ? WHERE shard_id = ?', 'deprecated', shard.shard_id)
    const result = await engine.query({ dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 't' })
    expect(result.stale).toBe(true)
    expect(result.data.length).toBeGreaterThan(0)
  })

  it('compacts applied deltas into one baseline without changing results', async () => {
    const { engine } = await prepare()
    for (const seq of [1, 2]) {
      const deltaPath = join(root, 'bigdata', 'deltas', 'enterprise', `d${seq}.sqlite`)
      await store.ensureParent(deltaPath)
      const db = new DatabaseSync(deltaPath)
      db.exec('CREATE TABLE delta (id TEXT PRIMARY KEY, op TEXT, name TEXT)')
      db.prepare("INSERT INTO delta (id, op, name) VALUES ('1', 'upsert', ?)").run(`v${seq}`)
      if (seq === 2) db.exec("INSERT INTO delta (id, op, name) VALUES ('2', 'tombstone', '')")
      db.close()
      state.run(
        "INSERT INTO deltas_seen (dataset, seq, delta_id, sha256, row_count, path, status, updated_at) VALUES ('enterprise', ?, ?, '', 1, ?, 'held', '')",
        seq, `d${seq}`, deltaPath,
      )
    }
    const before = await engine.query({ dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 't' })
    expect(before.data.find(row => row.id === '1')?.name).toBe('v2')
    expect(before.data.map(row => row.id)).not.toContain('2')

    const result = await compactDeltas(state, 'enterprise', { deltasDir, keepAfter: 1 })
    expect(result.compacted).toBe(2)
    const after = await engine.query({ dataset: 'enterprise', filters: { city: '广州' }, limit: 10, scene: 't' })
    expect(after.data.find(row => row.id === '1')?.name).toBe('v2')
    expect(after.data.map(row => row.id)).not.toContain('2')
    expect(state.all("SELECT seq FROM deltas_seen WHERE status = 'held'")).toHaveLength(0)
  })
})

describe('bigdata ingest queue', () => {
  function makeQueue(options: { contribute: boolean; send: (events: unknown[]) => Promise<void> }): IngestQueue {
    const client = { ingest: async (events: unknown[]) => options.send(events) }
    const license = { evaluate: () => ({ network_allowed: true, token_scopes: ['ingest'] }) }
    return new IngestQueue({
      state,
      client: client as never,
      license: license as never,
      contributeBack: () => options.contribute,
    })
  }

  const valid = {
    dataset: 'enterprise',
    payload: { enterprise_name: '示例企业' },
    provenance: { source_type: 'public_web', collection_method: '官网公开页', source_urls: ['https://example.com'], legal_confirm: true },
  }

  it('validates provenance before enqueueing', () => {
    const queue = makeQueue({ contribute: false, send: async () => undefined })
    expect(() => queue.enqueue({ ...valid, provenance: { ...valid.provenance, legal_confirm: false } })).toThrow(/legal_confirm/)
    expect(() => queue.enqueue({ ...valid, provenance: { ...valid.provenance, source_urls: ['ftp://x'] } })).toThrow(/http\/https/)
    expect(() => queue.enqueue({ ...valid, provenance: { ...valid.provenance, source_type: 'secret' } })).toThrow(/source_type/)
    expect(() => queue.enqueue({ dataset: '', payload: {}, provenance: valid.provenance })).toThrow(/dataset/)
  })

  it('queues offline and only uploads when contribution is enabled', async () => {
    const sent: unknown[][] = []
    let contribute = false
    const queue = makeQueue({ contribute: false, send: async (events) => { sent.push(events) } })
    const row = queue.enqueue({ ...valid, natural_key: '示例企业+https://example.com' })
    expect(row.status).toBe('queued')
    expect(queue.stats().queued).toBe(1)
    expect(await queue.flush()).toMatchObject({ skipped: true, sent: 0 })

    contribute = true
    const live = new IngestQueue({
      state,
      client: { ingest: async (events: unknown[]) => { sent.push(events) } } as never,
      license: { evaluate: () => ({ network_allowed: true, token_scopes: ['ingest'] }) } as never,
      contributeBack: () => contribute,
    })
    expect(await live.flush()).toMatchObject({ skipped: false, sent: 1 })
    expect(sent).toHaveLength(1)
    expect(live.stats().sent).toBe(1)
    expect(live.list('sent')).toHaveLength(1)
    expect((await live.flush()).sent).toBe(0)
  })

  it('marks terminal failures on declaration errors and keeps retryable ones queued', async () => {
    const queue = new IngestQueue({
      state,
      client: { ingest: async () => { throw new P2PError('P2P_DECLARATION_MISSING', 'bad') } } as never,
      license: { evaluate: () => ({ network_allowed: true, token_scopes: ['ingest'] }) } as never,
      contributeBack: () => true,
    })
    queue.enqueue(valid)
    const failed = await queue.flush()
    expect(failed.failed).toBe(1)
    expect(queue.stats().failed).toBe(1)
    expect(queue.get(queue.list()[0]?.id ?? 0).error).toContain('P2P_DECLARATION_MISSING')
  })

  it('records master receipts without exposing review actions', async () => {
    const queue = new IngestQueue({
      state,
      client: {
        ingest: async () => ({ accepted: 1, staging: 0, rejected: [{ event_id: 'nope', reason: 'bad payload' }] }),
      } as never,
      license: { evaluate: () => ({ network_allowed: true, token_scopes: ['ingest'] }) } as never,
      contributeBack: () => true,
    })
    const row = queue.enqueue(valid)
    const result = await queue.flush()
    expect(result.sent).toBe(1)
    const receipts = queue.receipts()
    expect(receipts.find(item => item.event_id === row.event_id)?.status).toBe('accepted')
    // 客户端只有提交与回执，不存在审核/纠错方法
    expect(Object.keys(queue)).not.toContain('review')
  })

  it('backs off retryable ingest failures instead of dropping them', async () => {
    const queue = new IngestQueue({
      state,
      client: { ingest: async () => { throw new P2PError('P2P_UPSTREAM_UNAVAILABLE', 'offline', { retryable: true }) } } as never,
      license: { evaluate: () => ({ network_allowed: true, token_scopes: ['ingest'] }) } as never,
      contributeBack: () => true,
    })
    queue.enqueue(valid)
    await queue.flush()
    const row = queue.list()[0]
    expect(row?.status).toBe('queued')
    expect(row?.error).toContain('try=1')
    expect(row?.next_at).not.toBe('')
    // 退避未到期前不会再次发送
    expect(await queue.flush()).toMatchObject({ sent: 0 })
  })
})

describe('bigdata state migration', () => {
  it('adds new columns to an existing v1 database without losing rows', async () => {
    const file = join(root, 'legacy.db')
    const legacy = new DatabaseSync(file)
    legacy.exec('CREATE TABLE deltas_seen (dataset TEXT NOT NULL, seq INTEGER NOT NULL, delta_id TEXT NOT NULL, sha256 TEXT NOT NULL DEFAULT \'\', row_count INTEGER NOT NULL DEFAULT 0, path TEXT NOT NULL DEFAULT \'\', status TEXT NOT NULL DEFAULT \'held\', updated_at TEXT NOT NULL, PRIMARY KEY (dataset, seq))')
    legacy.exec("INSERT INTO deltas_seen (dataset, seq, delta_id, updated_at) VALUES ('d', 1, 'x', '')")
    legacy.exec('PRAGMA user_version = 1')
    legacy.close()
    const migrated = await BigdataState.open(file)
    try {
      expect(migrated.get('SELECT seq FROM deltas_seen WHERE dataset = ? AND seq = 1', 'd')).not.toBeNull()
      const columns = migrated.all<{ name: string }>('PRAGMA table_info(deltas_seen)').map(row => row.name)
      expect(columns).toContain('applied_at')
    } finally {
      migrated.close()
    }
  })
})
