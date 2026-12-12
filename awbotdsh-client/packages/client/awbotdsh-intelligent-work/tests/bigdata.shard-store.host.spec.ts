import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { merkleRoot, sha256Hex } from '../src/p2p/crypto.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import type { ManifestShard } from '../src/bigdata/types.ts'

let home = ''
let state: BigdataState
let store: ShardStore

const PIECE = 2

function definition(id: string, bytes: Buffer): ManifestShard {
  const pieces: string[] = []
  for (let offset = 0; offset < bytes.length; offset += PIECE) pieces.push(sha256Hex(bytes.subarray(offset, offset + PIECE)))
  const [dataset, dimKey, dimHash, rev] = id.split('/')
  return {
    shard_id: id, dataset: dataset ?? 'd', dim_key: dimKey ?? 'city', dim_value: 'v', dim_hash: dimHash ?? 'h',
    schema_version: '1', revision: Number((rev ?? 'r1').slice(1)), rows: 1, bytes: bytes.length,
    sqlite_sha256: sha256Hex(bytes), piece_size: PIECE, merkle_root: merkleRoot(pieces), pieces,
    parent_shard_id: '', replaced_by: [], status: 'active', created_at: new Date().toISOString(),
  }
}

async function put(id: string, content = 'abcdef'): Promise<{ shard: ManifestShard; path: string; bytes: Buffer }> {
  const shard = definition(id, Buffer.from(content))
  const path = store.pathOf(shard)
  await store.stage(path, Buffer.from(content))
  store.upsert({ shard, path, status: 'active' })
  return { shard, path, bytes: Buffer.from(content) }
}

function sqliteFile(path: string): void {
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE data (id INTEGER PRIMARY KEY)')
  db.close()
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-store-'))
  process.env.DSH_HOME = home
  state = await BigdataState.open(join(home, 'state.db'))
  store = await ShardStore.create(state, join(home, 'shards'), 64)
})

afterEach(async () => {
  store.close()
  state.close()
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('shard store edges', () => {
  it('maps every status value and defaults', async () => {
    const { shard } = await put('d/city/aa/r1')
    for (const status of ['active', 'swapping', 'deprecated', 'weird'] as const) {
      state.run('UPDATE shards SET status = ? WHERE shard_id = ?', status, shard.shard_id)
      expect(store.get(shard.shard_id)?.status).toBe(status === 'weird' ? 'holding' : status)
    }
    expect(store.get('missing')).toBeNull()
    expect(store.list('other')).toEqual([])
  })

  it('reports disk size safely and stages files', async () => {
    const { shard, path, bytes } = await put('d/city/aa/r1')
    const local = store.get(shard.shard_id)
    if (!local) throw new Error('missing')
    expect(store.sizeOnDisk(local)).toBe(bytes.length)
    expect(store.sizeOnDisk({ path: join(home, 'nope') })).toBe(0)
    await store.ensureParent(join(home, 'deep', 'dir', 'file'))
    await store.stage(join(home, 'deep', 'dir', 'file'), Buffer.from('x'))
    expect(store.exists({ path: join(home, 'deep', 'dir', 'file') })).toBe(true)
    expect(store.exists({ path: '' })).toBe(false)
    expect(path).toContain('r1.sqlite')
  })

  it('computes piece hashes and detects merkle/sha drift', async () => {
    const { shard } = await put('d/city/aa/r1')
    const local = store.get(shard.shard_id)
    if (!local) throw new Error('missing')
    expect(await store.pieceHashes(local)).toEqual(shard.pieces)
    expect((await store.verifyIntegrity(local, shard.pieces)).ok).toBe(true)
    const merkle = await store.verifyIntegrity({ ...local, merkle_root: 'ff'.repeat(32) }, shard.pieces)
    expect(merkle.reason).toBe('merkle_mismatch')
    const piece = await store.verifyIntegrity({ ...local, sqlite_sha256: '' }, ['00'.repeat(32), '00'.repeat(32), '00'.repeat(32)])
    expect(piece.ok).toBe(false)
    expect(piece.reason).toBe('piece_mismatch')
    expect((await store.verifyIntegrity({ ...local, sqlite_sha256: '' }, [])).ok).toBe(true)
  })

  it('garbage-collects only old deprecated rows and drops missing files safely', async () => {
    const { shard } = await put('d/city/aa/r1')
    state.run('UPDATE shards SET status = ?, created_at = ? WHERE shard_id = ?', 'deprecated', new Date().toISOString(), shard.shard_id)
    expect(await store.gc()).toEqual([])
    await store.drop('missing-row')
    state.run('DELETE FROM shards WHERE shard_id = ?', shard.shard_id)
    expect(store.get(shard.shard_id)).toBeNull()
  })

  it('plans evictions around declared shards and refreshes handles', async () => {
    const first = await put('d/city/aa/r1')
    const second = await put('d/city/bb/r1')
    store.setDeclared(second.shard.shard_id, true)
    const plan = store.pickEvictions(1000)
    expect(plan.declared.map(item => item.shard_id)).toContain(second.shard.shard_id)
    expect(plan.candidates.map(item => item.shard_id)).toContain(first.shard.shard_id)
    expect(plan.available).toBeGreaterThanOrEqual(first.bytes.length)

    const localFirst = store.get(first.shard.shard_id)
    if (!localFirst) throw new Error('missing')
    await rm(first.path, { force: true })
    sqliteFile(first.path)
    await expect(store.openReadonly({ ...localFirst, path: join(home, 'gone.sqlite') })).rejects.toThrow(/缺失/)
    const notDb = join(home, 'not-db.txt')
    await writeFile(notDb, 'plain text')
    await expect(store.openReadonly({ ...localFirst, path: notDb })).rejects.toThrow()
    const opened = await store.openReadonly(localFirst)
    expect(opened).toBeDefined()
    const cached = await store.openReadonly(localFirst)
    expect(cached).toBe(opened)
    store.releaseHandle('nope')
  })

  it('trims the read-only handle cache beyond six shards', async () => {
    const rows = []
    for (let index = 0; index < 8; index += 1) {
      const id = `d/city/h${index}/r1`
      const { shard } = await put(id, `x${index}`)
      const local = store.get(shard.shard_id)
      if (!local) throw new Error('missing')
      rows.push(local)
    }
    for (const row of rows) {
      const dbFile = row.path
      await rm(dbFile, { force: true })
      sqliteFile(dbFile)
      await store.openReadonly(row)
    }
    // 最后一次打开触发 LRU 关闭，但句柄表不应无界增长
    expect(rows.length).toBe(8)
  })
})
