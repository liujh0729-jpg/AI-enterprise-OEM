import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LicenseGate } from '../src/bigdata/license.ts'
import { merkleRoot, sha256Hex } from '../src/p2p/crypto.ts'
import { defaultBigdataSettings, type BigdataSettings } from '../src/bigdata/settings.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import type { ManifestShard } from '../src/bigdata/types.ts'

let root = ''
let state: BigdataState
let store: ShardStore

const PIECE = 4

function definitionOf(bytes: Buffer, dataset = 'enterprise'): ManifestShard {
  const pieces: string[] = []
  for (let offset = 0; offset < bytes.length; offset += PIECE) pieces.push(sha256Hex(bytes.subarray(offset, offset + PIECE)))
  return {
    shard_id: `${dataset}/city/ab12/r1`,
    dataset,
    dim_key: 'city',
    dim_value: '广州',
    dim_hash: 'ab12',
    schema_version: '1',
    revision: 1,
    rows: 3,
    bytes: bytes.length,
    sqlite_sha256: sha256Hex(bytes),
    piece_size: PIECE,
    merkle_root: merkleRoot(pieces),
    pieces,
    parent_shard_id: '',
    replaced_by: [],
    status: 'active',
    created_at: new Date().toISOString(),
  }
}

async function propertyShard(): Promise<{ path: string; shard: ManifestShard }> {
  const path = store.pathOf({ dataset: 'enterprise', dim_key: 'city', dim_hash: 'ab12', revision: 1 })
  await store.ensureParent(path)
  const bytes = Buffer.from('0123456789ab')
  await writeFile(path, bytes)
  return { path, shard: definitionOf(bytes) }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-bigdata-'))
  process.env.DSH_HOME = root
  state = await BigdataState.open(join(root, 'bigdata', 'state.db'))
  store = await ShardStore.create(state, join(root, 'bigdata', 'shards'), 64 * 1024)
})

afterEach(async () => {
  store.close()
  state.close()
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

describe('bigdata state database', () => {
  it('creates the schema once and reopens the same file', async () => {
    expect(state.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(2)
    expect(state.get<{ application_id: number }>('PRAGMA application_id')?.application_id).toBe(0x42445348)
    const reopened = await BigdataState.open(join(root, 'bigdata', 'state.db'))
    expect(reopened.ready).toBe(true)
    reopened.close()
  })

  it('refuses a database owned by another application', async () => {
    const foreign = join(root, 'foreign.db')
    const db = new DatabaseSync(foreign)
    db.exec('PRAGMA application_id = 7; PRAGMA user_version = 1')
    db.close()
    await expect(BigdataState.open(foreign)).rejects.toThrow(/不属于/)
  })

  it('rolls back a failed transaction', () => {
    state.setMeta('k', 'v')
    expect(() => state.tx(() => {
      state.setMeta('k', 'changed')
      throw new Error('boom')
    })).toThrow('boom')
    expect(state.metaValue('k')).toBe('v')
  })

  it('accumulates and prunes daily stats', () => {
    state.bumpStats({ served_q: 2, sent_bytes: 100 })
    state.bumpStats({ served_q: 1 })
    const today = state.todayStats()
    expect(today.served_q).toBe(3)
    expect(today.sent_bytes).toBe(100)
    state.bumpStats({ served_q: -99 })
    expect(state.todayStats().served_q).toBe(0)
    expect(state.statsSince('2000-01-01', 5)).toHaveLength(1)
    expect(state.pruneStats(1)).toBe(0)
  })

  it('stores license values and removes them', () => {
    state.setLicense('peer_id', 'p1')
    expect(state.licenseValue('peer_id')).toBe('p1')
    expect(state.licenseValues().peer_id).toBe('p1')
    state.removeLicense(['peer_id'])
    expect(state.licenseValue('peer_id')).toBe('')
  })
})

describe('bigdata shard store', () => {
  it('tracks holdings, declarations and eviction candidates', async () => {
    const { path, shard } = await propertyShard()
    store.upsert({ shard, path, status: 'active' })
    expect(store.get(shard.shard_id)?.rows).toBe(3)
    expect(store.get(shard.shard_id)?.dim_value).toBe('广州')
    expect(store.list('enterprise', ['active'])).toHaveLength(1)
    expect(store.declaredHolds()).toHaveLength(0)
    store.setDeclared(shard.shard_id, true)
    expect(store.declaredHolds()).toEqual([{ shard_id: shard.shard_id, revision: 1 }])
    store.setDeclared(shard.shard_id, false)
    const plan = store.pickEvictions(shard.bytes)
    expect(plan.candidates.map(item => item.shard_id)).toEqual([shard.shard_id])
    expect(store.usedBytes()).toBe(shard.bytes)
    expect(store.freeBytes()).toBe(64 * 1024 - shard.bytes)
  })

  it('reads pieces, verifies integrity and detects tampering', async () => {
    const { path, shard } = await propertyShard()
    store.upsert({ shard, path, status: 'active' })
    const local = store.get(shard.shard_id)
    if (!local) throw new Error('shard not registered')
    const piece = await store.readPiece(local, 1)
    expect(piece?.body.toString()).toBe('4567')
    expect(piece?.sha256).toBe(shard.pieces[1])
    expect((await store.readPiece(local, 99))).toBeNull()
    const ranged = await store.readPiece(local, 0, { start: 1, end: 2 })
    expect(ranged?.body.toString()).toBe('12')
    expect((await store.verifyIntegrity(local, shard.pieces)).ok).toBe(true)
    expect((await store.verifyIntegrity(local, [...shard.pieces, 'x'])).reason).toBe('piece_count_mismatch')
    expect((await store.verifyIntegrity({ ...local, sqlite_sha256: 'deadbeef' }, [])).reason).toBe('sha256_mismatch')
    expect((await store.verifyIntegrity({ ...local, path: join(root, 'missing.sqlite') }, [])).reason).toBe('missing_file')
  })

  it('drops shards and garbage-collects deprecated files past the grace window', async () => {
    const { path, shard } = await propertyShard()
    store.upsert({ shard: { ...shard, created_at: new Date(0).toISOString() }, path, status: 'deprecated' })
    const removed = await store.gc(Date.now())
    expect(removed).toEqual([shard.shard_id])
    expect(store.get(shard.shard_id)).toBeNull()
    const { path: keepPath, shard: keepShard } = await propertyShard()
    store.upsert({ shard: keepShard, path: keepPath, status: 'active' })
    await store.drop(keepShard.shard_id)
    expect(store.get(keepShard.shard_id)).toBeNull()
    await expect(readFile(keepPath)).rejects.toThrow()
  })
})

describe('bigdata license gate', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const der = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
  const pubkey = der.subarray(der.length - 32).toString('base64')
  let settings: BigdataSettings
  let gate: LicenseGate

  beforeEach(() => {
    settings = { ...defaultBigdataSettings(), enabled: true, originPubkey: pubkey }
    gate = new LicenseGate(state, store, () => settings)
  })

  it('denies everything before storage duty is fulfilled', () => {
    const denied = gate.evaluate()
    expect(denied.allowed).toBe(false)
    expect(denied.error_code).toBe('P2P_NO_LICENSE')
    expect(() => gate.requireLocal()).toThrow(/未完成分片存储义务/)
  })

  it('unlocks local queries after verified shards, and network only with meeting duties', async () => {
    const { path, shard } = await propertyShard()
    store.upsert({ shard, path, status: 'active' })
    store.markVerified(shard.shard_id)
    state.setLicense('peer_id', 'peer-1')
    const localOnly = gate.evaluate()
    expect(localOnly.allowed).toBe(true)
    expect(localOnly.network_allowed).toBe(false)

    gate.setListening(true)
    gate.markHeartbeat()
    // 自认证令牌：header 带公钥 pk 并真签名，sub 由公钥派生
    const peerId = createHash('sha256').update(Buffer.from(pubkey, 'base64')).digest('hex').slice(0, 40)
    const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', pk: pubkey })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({ sub: peerId, scope: ['query', 'download'], verified: 'self', iat: Math.floor(Date.now() / 1000) - 5, exp: Math.floor(Date.now() / 1000) + 3600, jti: 'j' })).toString('base64url')
    void gate.setToken(`${header}.${payload}.${sign(null, Buffer.from(`${header}.${payload}`), privateKey).toString('base64url')}`, new Date(Date.now() + 3600_000).toISOString(), ['query', 'download'])
    const network = gate.evaluate()
    expect(network.network_allowed).toBe(true)
    expect(gate.requireNetwork('query').peer_id).toBe(state.licenseValue('peer_id'))
    expect(() => gate.requireNetwork('ingest')).toThrow(/缺少 ingest 权限/)
  })

  it('applies revocations and downgrades to local-only', async () => {
    const { path, shard } = await propertyShard()
    store.upsert({ shard, path, status: 'active' })
    store.markVerified(shard.shard_id)
    state.setLicense('peer_id', 'peer-2')
    gate.setListening(true)
    gate.markHeartbeat()
    gate.applyRevocations(['peer-2'], 9)
    const revoked = gate.evaluate()
    expect(revoked.allowed).toBe(true)
    expect(revoked.network_allowed).toBe(false)
    expect(revoked.network_error_code).toBe('P2P_REVOKED')
    expect(state.get('SELECT peer_id FROM revocations WHERE peer_id = ?', 'peer-2')).not.toBeNull()
  })

  it('reports stale heartbeat and missing listener as unmet facts', async () => {
    const { path, shard } = await propertyShard()
    store.upsert({ shard, path, status: 'active' })
    store.markVerified(shard.shard_id)
    state.setLicense('peer_id', 'peer-3')
    const stale = gate.evaluate()
    expect(stale.facts.find(fact => fact.key === 'heartbeat_fresh')?.satisfied).toBe(false)
    expect(stale.facts.find(fact => fact.key === 'seeding_online')?.satisfied).toBe(false)
    expect(stale.network_allowed).toBe(false)
  })
})
