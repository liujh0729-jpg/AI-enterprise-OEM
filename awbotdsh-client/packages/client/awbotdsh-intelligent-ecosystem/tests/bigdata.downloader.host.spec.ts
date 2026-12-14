import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Downloader } from '../src/p2p/downloader.ts'
import { BIGDATA_DEFAULTS } from '../src/bigdata/constants.ts'
import { merkleRoot, sha256Hex } from '../src/p2p/crypto.ts'
import { P2PError } from '../src/bigdata/errors.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import { defaultBigdataSettings, deltasDir } from '../src/bigdata/settings.ts'
import type { ManifestDelta, ManifestShard } from '../src/bigdata/types.ts'

let home = ''
let state: BigdataState
let store: ShardStore
const settings = { ...defaultBigdataSettings(), enabled: true, pieceConcurrency: 2, pieceRetries: 3 }

function shardOf(id: string, content: string, revision = 1): { shard: ManifestShard; bytes: Buffer } {
  const bytes = Buffer.from(content)
  const pieces = [sha256Hex(bytes.subarray(0, 4)), sha256Hex(bytes.subarray(4))]
  const [dataset, dimKey, dimHash] = id.split('/')
  return {
    bytes,
    shard: {
      shard_id: id, dataset: dataset ?? 'd', dim_key: dimKey ?? 'city', dim_value: 'v', dim_hash: dimHash ?? 'h',
      schema_version: '1', revision, rows: 1, bytes: bytes.length, sqlite_sha256: sha256Hex(bytes),
      piece_size: 4, merkle_root: merkleRoot(pieces), pieces, parent_shard_id: '', replaced_by: [],
      status: 'active', created_at: new Date().toISOString(),
    },
  }
}

function downloader(client: Record<string, unknown>, resolve: (id: string) => ManifestShard | null, received: number[] = []): Downloader {
  return new Downloader({
    state, store, client: client as never, deltasDir, settings: () => settings,
    token: () => 'T', resolveShard: resolve,
    onReceived: bytes => received.push(bytes),
  })
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-downloader-'))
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

describe('downloader branches', () => {
  it('downloads multi-piece shards from a peer, resumes and records bytes', async () => {
    const { shard, bytes } = shardOf('d/city/aa/r1', 'abcdefgh')
    state.run("INSERT INTO peers_cache (peer_id, endpoint, health, last_seen, queryable, relay_only) VALUES ('p1', 'http://127.0.0.1:1', 10, '', 1, 0)")
    state.run("INSERT INTO placements (shard_id, peer_id, health, updated_at) VALUES (?, 'p1', 10, '')", shard.shard_id)
    const received: number[] = []
    const client = {
      pieceFrom: async (_e: string, _s: { dataset: string; dim_key: string; dim_hash: string; revision: number }, index: number) => ({ body: bytes.subarray(index * 4, index * 4 + 4), sha256: '' }),
    }
    const dl = downloader(client, () => shard, received)
    expect(dl.enqueue(shard, 1)).toBe(true)
    const summary = await dl.runOnce()
    expect(dl.enqueue(shard, 1)).toBe(false)
    expect(summary.downloaded).toEqual([shard.shard_id])
    expect((await readFile(store.get(shard.shard_id)?.path ?? '')).equals(bytes)).toBe(true)
    expect(received.length).toBeGreaterThan(0)
  })

  it('skips manifest-missing shards and fails empty piece lists', async () => {
    const { shard } = shardOf('d/city/bb/r1', 'abcd')
    const empty = { ...shard, shard_id: 'd/city/cc/r1', pieces: [] }
    const dl = downloader({ pieceFrom: async () => ({ body: Buffer.from('x'), sha256: '' }) }, id => (id === empty.shard_id ? empty : null))
    dl.enqueue(empty)
    expect((await dl.runOnce(5)).failed).toContain(empty.shard_id)

    const orphan = shardOf('d/city/hh/r1', 'abcd').shard
    const missing = downloader({}, () => null)
    missing.enqueue(orphan)
    expect((await missing.runOnce(5)).skipped).toContain(orphan.shard_id)
  })

  it('retries other sources after hash mismatches and blacklists the bad source', async () => {
    const { shard, bytes } = shardOf('d/city/dd/r1', 'abcdefgh')
    state.run("INSERT INTO peers_cache (peer_id, endpoint, health, last_seen, queryable, relay_only) VALUES ('p1', 'http://127.0.0.1:1', 10, '', 1, 0)")
    state.run("INSERT INTO placements (shard_id, peer_id, health, updated_at) VALUES (?, 'p1', 10, '')", shard.shard_id)
    let calls = 0
    const client = {
      pieceFrom: async (_e: string, _s: unknown, index: number) => {
        calls += 1
        return index === 1 ? { body: bytes.subarray(4, 8), sha256: '' } : { body: Buffer.from('zzzz'), sha256: '' }
      },
    }
    const dl = downloader(client, () => shard)
    dl.enqueue(shard)
    const first = await dl.runOnce()
    expect(first.failed).toContain(shard.shard_id)
    expect(calls).toBeGreaterThan(0)
    const bad = state.get<{ fails: number }>('SELECT fails FROM bad_sources WHERE shard_id = ?', shard.shard_id)
    expect(bad?.fails ?? 0).toBeGreaterThan(0)
  })

  it('fails the shard when every peer source errors', async () => {
    const { shard } = shardOf('d/city/ee/r1', 'abcdefgh')
    state.run("INSERT INTO peers_cache (peer_id, endpoint, health, last_seen, queryable, relay_only) VALUES ('p1', 'http://127.0.0.1:1', 10, '', 1, 0)")
    state.run("INSERT INTO placements (shard_id, peer_id, health, updated_at) VALUES (?, 'p1', 10, '')", shard.shard_id)
    const client = {
      pieceFrom: async () => { throw new P2PError('P2P_UPSTREAM_UNAVAILABLE', 'down') },
    }
    const dl = downloader(client, () => shard)
    dl.enqueue(shard)
    const summary = await dl.runOnce()
    expect(summary.failed).toEqual([shard.shard_id])
  })

  it('resumes from an existing temp file with a verified bitmap', async () => {
    const { shard, bytes } = shardOf('d/city/ff/r1', 'abcdefgh')
    const path = store.pathOf(shard)
    await store.ensureParent(path)
    await writeFile(`${path}.part`, bytes.subarray(0, 4))
    const bitmap = new Uint8Array(1)
    bitmap[0] = 1
    state.run(
      "INSERT INTO download_queue (shard_id, dataset, revision, bytes, piece_bitmap, piece_count, sources, priority, state, attempts, last_error, updated_at) VALUES (?, 'd', 1, ?, ?, 2, '[]', 1, 'queued', 0, '', '')",
      shard.shard_id, bytes.length, bitmap,
    )
    state.run("INSERT INTO peers_cache (peer_id, endpoint, health, last_seen, queryable, relay_only) VALUES ('p1', 'http://127.0.0.1:1', 10, '', 1, 0)")
    state.run("INSERT INTO placements (shard_id, peer_id, health, updated_at) VALUES (?, 'p1', 10, '')", shard.shard_id)
    let calls = 0
    const client = { pieceFrom: async (_e: string, _s: { dataset: string; dim_key: string; dim_hash: string; revision: number }, index: number) => { calls += 1; return { body: bytes.subarray(index * 4, index * 4 + 4), sha256: '' } } }
    const dl = downloader(client, () => shard)
    const summary = await dl.runOnce()
    expect(summary.downloaded).toEqual([shard.shard_id])
    expect(calls).toBe(1)
  })

  it('rejects whole-file drift and supersedes older revisions on success', async () => {
    const old = shardOf('d/city/gg/r1', 'oldoldol')
    const next = shardOf('d/city/gg/r2', 'newnewne', 2)
    store.upsert({ shard: old.shard, path: store.pathOf(old.shard), status: 'active' })
    const broken = { ...next.shard, shard_id: 'd/city/gg/r3', sqlite_sha256: 'ff'.repeat(32) }
    state.run("INSERT INTO peers_cache (peer_id, endpoint, health, last_seen, queryable, relay_only) VALUES ('p1', 'http://127.0.0.1:1', 10, '', 1, 0)")
    state.run("INSERT INTO placements (shard_id, peer_id, health, updated_at) VALUES (?, 'p1', 10, '')", broken.shard_id)
    state.run("INSERT INTO placements (shard_id, peer_id, health, updated_at) VALUES (?, 'p1', 10, '')", next.shard.shard_id)
    const dl = downloader({
      pieceFrom: async (_e: string, _s: { dataset: string; dim_key: string; dim_hash: string; revision: number }, index: number) => ({ body: next.bytes.subarray(index * 4, index * 4 + 4), sha256: '' }),
    }, id => (id === broken.shard_id ? broken : next.shard))
    dl.enqueue(broken)
    expect((await dl.runOnce()).failed).toContain(broken.shard_id)
    dl.enqueue(next.shard)
    expect((await dl.runOnce()).downloaded).toContain(next.shard.shard_id)
    expect(store.get(old.shard.shard_id)?.status).toBe('deprecated')
  })

  it('handles delta success, hash drift and transport failures', async () => {
    state.run("INSERT INTO peers_cache (peer_id, endpoint, health, last_seen, queryable, relay_only) VALUES ('p1', 'http://127.0.0.1:1', 10, '', 1, 0)")
    const delta: ManifestDelta = { delta_id: 'd/1', dataset: 'd', seq: 1, rows: 1, bytes: 1, sha256: sha256Hex('x'), created_at: '' }
    const ok = downloader({ deltaFrom: async () => ({ body: Buffer.from('x'), sha256: '' }) }, () => null)
    expect(await ok.downloadDelta('d', delta)).toBe(true)
    expect(state.get('SELECT seq FROM deltas_seen WHERE dataset = ?', 'd')).not.toBeNull()

    const drift = downloader({ deltaFrom: async () => ({ body: Buffer.from('y'), sha256: '' }) }, () => null)
    expect(await drift.downloadDelta('d2', { ...delta, seq: 2 })).toBe(false)
    const down = downloader({ deltaFrom: async () => { throw new P2PError('P2P_UPSTREAM_UNAVAILABLE', 'x') } }, () => null)
    expect(await down.downloadDelta('d3', { ...delta, seq: 3 })).toBe(false)
    expect(state.get<{ error: string }>('SELECT error FROM delta_failures WHERE dataset = ?', 'd3')?.error).toContain('UPSTREAM')
  })

  it('hard-stops downloads once the daily receive quota is exhausted', async () => {
    state.bumpStats({ recv_bytes: BIGDATA_DEFAULTS.dailyReceiveBytes })
    const delta: ManifestDelta = { delta_id: 'd/1', dataset: 'd', seq: 1, rows: 1, bytes: 1, sha256: sha256Hex('x'), created_at: '' }
    const ok = downloader({ deltaFrom: async () => ({ body: Buffer.from('x'), sha256: '' }) }, () => null)
    expect(ok.receiveQuotaExhausted()).toBe(true)
    expect(await ok.downloadDelta('d', delta)).toBe(false)
    expect((await ok.runOnce()).downloaded).toHaveLength(0)
  })
})
