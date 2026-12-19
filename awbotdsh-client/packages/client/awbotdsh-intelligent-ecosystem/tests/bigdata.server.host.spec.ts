import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LicenseGate } from '../src/bigdata/license.ts'
import { QueryEngine } from '../src/bigdata/engine.ts'
import { PeerServer } from '../src/p2p/server.ts'
import { Watermarker } from '../src/p2p/watermark.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import { defaultBigdataSettings, deltasDir, type BigdataSettings } from '../src/bigdata/settings.ts'

const keyPair = generateKeyPairSync('ed25519')
const der = Buffer.from(keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
const PUBKEY = der.subarray(der.length - 32).toString('base64')
// peer_id 由公钥派生：与线上自认证令牌同一口径
const PEER_ID = createHash('sha256').update(Buffer.from(PUBKEY, 'base64')).digest('hex').slice(0, 40)

/** 自认证令牌：header 带公钥 pk，并用对应私钥真签名（sub 必须等于 sha256(pk) 派生的 peer_id）。 */
function mint(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', pk: PUBKEY })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ verified: 'self', ...claims })).toString('base64url')
  const signature = edSign(null, Buffer.from(`${header}.${payload}`), keyPair.privateKey).toString('base64url')
  return `${header}.${payload}.${signature}`
}

let home = ''
let state: BigdataState
let store: ShardStore
let settings: BigdataSettings
let server: PeerServer

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-server2-'))
  process.env.DSH_HOME = home
  settings = { ...defaultBigdataSettings(), enabled: true, originPubkey: PUBKEY, peerBind: '127.0.0.1', peerPort: 0, queryQps: 50 }
  state = await BigdataState.open(join(home, 'state.db'))
  store = await ShardStore.create(state, join(home, 'shards'), 8 * 1024 * 1024)
  const shardPath = join(home, 'shards', 'd', 'city', 'aa', 'r1.sqlite')
  await mkdir(join(home, 'shards', 'd', 'city', 'aa'), { recursive: true })
  await writeFile(shardPath, 'xx')
  const now = new Date().toISOString()
  state.run(
    `INSERT INTO shards (shard_id, dataset, dim_key, dim_value, dim_hash, revision, row_count, bytes, path, sqlite_sha256, merkle_root, piece_size, piece_count, status, declared, last_verified_at, last_queried_at, created_at)
     VALUES ('d/city/aa/r1', 'd', 'city', 'c', 'aa', 1, 1, 1, ?, '', '', 1, 0, 'active', 1, ?, '', ?)`,
    shardPath, now, now,
  )
  state.setLicense('peer_id', PEER_ID)
  state.setLicense('token', mint({ sub: PEER_ID, scope: ['query', 'download'], iat: 1, exp: 9_999_999_999, jti: 'j' }))
  state.setMeta('listen_ok', '1')
  state.setLicense('last_heartbeat_at', new Date().toISOString())
  const license = new LicenseGate(state, store, () => settings)
  const registry = {
    registry_version: 1,
    snapshot: () => ({ datasets: [] }),
    dataset: () => ({ dataset: 'd', filter_fields: [], columns: [], shard_dimensions: [], api_path: '/api/d/query', p2p_status: 'active', freshness_strict: false }),
    coerceFilter: (_dataset: unknown, _key: string, value: string | number) => value,
  }
  const engine = new QueryEngine(state, store, registry as never)
  const watermark = new Watermarker(join(home, 'wm.sqlite'), 'p2p_self')
  server = new PeerServer({
    state, store, license, engine, watermark, deltasDir,
    settings: () => settings, originPubkey: () => PUBKEY,
  })
  await server.start()
})
afterEach(async () => {
  await server.stop()
  store.close()
  state.close()
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

function base(): string {
  return `http://127.0.0.1:${server.listeningPort}`
}

describe('peer server edge responses', () => {
  it('maps malformed tokens, wrong scope and unsigned requests to 401', async () => {
    const noAuth = await fetch(`${base()}/p2p/query`, { method: 'POST', body: '{}' })
    expect(noAuth.status).toBe(401)
    const foreign = mint({ sub: 'not-a-peer-id', scope: ['query'], iat: 1, exp: 9_999_999_999, jti: 'j' })
    expect((await fetch(`${base()}/p2p/query`, { method: 'POST', headers: { authorization: `Bearer ${foreign}` }, body: '{}' })).status).toBe(401)
    const noScope = mint({ sub: PEER_ID, scope: ['download'], iat: 1, exp: 9_999_999_999, jti: 'j' })
    expect((await fetch(`${base()}/p2p/query`, { method: 'POST', headers: { authorization: `Bearer ${noScope}` }, body: '{}' })).status).toBe(401)
    const token = state.licenseValue('token')
    expect((await fetch(`${base()}/p2p/nope`)).status).toBe(401)
    expect((await fetch(`${base()}/p2p/nope`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(404)
    expect((await fetch(`${base()}/p2p/query`)).status).toBe(401)
  })

  it('rejects empty and unknown token scopes instead of falling back to trust', async () => {
    // 未配置任何信任列表时：空 scope 与全是未知 scope 的令牌都不得放行
    const emptyScope = mint({ sub: PEER_ID, scope: [], iat: 1, exp: 9_999_999_999, jti: 'j' })
    const unknownScope = mint({ sub: PEER_ID, scope: ['admin', 'root'], iat: 1, exp: 9_999_999_999, jti: 'j' })
    for (const token of [emptyScope, unknownScope]) {
      const query = await fetch(`${base()}/p2p/query`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' })
      expect(query.status).toBe(401)
      const piece = await fetch(`${base()}/p2p/piece/d/city/aa/r1/0`, { headers: { authorization: `Bearer ${token}` } })
      expect(piece.status).toBe(401)
    }
  })

  it('rejects oversize, non-object and invalid limit query bodies', async () => {
    const token = state.licenseValue('token')
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` }
    expect((await fetch(`${base()}/p2p/query`, { method: 'POST', headers, body: 'x'.repeat(70 * 1024) })).status).toBe(429)
    const array = await fetch(`${base()}/p2p/query`, { method: 'POST', headers, body: '[]' })
    expect(array.status).toBe(400)
    const tooBig = await fetch(`${base()}/p2p/query`, {
      method: 'POST', headers,
      body: JSON.stringify({ dataset: 'd', scene: 's', limit: 5000, filters: {} }),
    })
    expect(tooBig.status).toBe(429)
  })

  it('serves health and rejects invalid piece indexes', async () => {
    expect((await fetch(`${base()}/p2p/health`)).status).toBe(200)
    const token = state.licenseValue('token')
    const bad = await fetch(`${base()}/p2p/piece/d/city/aa/r1/x`, { headers: { authorization: `Bearer ${token}` } })
    expect([400, 404]).toContain(bad.status)
    const missing = await fetch(`${base()}/p2p/piece/unknown/city/aa/r1/0`, { headers: { authorization: `Bearer ${token}` } })
    // 统一未找到：不回显分片标识，也不区分「不存在」与「存在但无权」
    expect(missing.status).toBe(400)
    const missingBody = await missing.text()
    expect(missingBody).not.toContain('unknown/city/aa/r1')
    expect(JSON.parse(missingBody)).toMatchObject({ status: 'error' })
  })

  it('serves held deltas by dataset and seq with their digest', async () => {
    const token = state.licenseValue('token')
    const path = join(home, 'deltas', 'd', 'd1.sqlite')
    await mkdir(join(home, 'deltas', 'd'), { recursive: true })
    await writeFile(path, 'delta-body')
    state.run(
      "INSERT INTO deltas_seen (dataset, seq, delta_id, sha256, row_count, path, status, updated_at) VALUES ('d', 1, 'x', 'abc', 1, ?, 'held', '')",
      path,
    )
    const response = await fetch(`${base()}/p2p/delta/d/1`, { headers: { authorization: `Bearer ${token}` } })
    expect(response.status).toBe(200)
    expect(response.headers.get('x-delta-sha256')).toBe('abc')
    expect(await response.text()).toBe('delta-body')
    const missing = await fetch(`${base()}/p2p/delta/d/2`, { headers: { authorization: `Bearer ${token}` } })
    expect(missing.status).toBe(400)
    expect(await missing.text()).not.toContain('d/2')
  })
})

/** 可控背压的假响应：write 返回值与 drain/close 时机由用例决定。 */
class FakeResponse extends EventEmitter {
  destroyed = false
  ended = false
  written = 0
  constructor(private readonly behavior: { drainAfterWrites?: number; destroyOnDrain?: boolean } = {}) {
    super()
  }

  write(chunk: Buffer): boolean {
    this.written += chunk.length
    const limit = this.behavior.drainAfterWrites ?? Number.POSITIVE_INFINITY
    if (this.written >= limit) {
      setTimeout(() => {
        if (this.behavior.destroyOnDrain) {
          this.destroyed = true
          this.emit('close')
        } else {
          this.emit('drain')
        }
      }, 0)
      return false
    }
    return true
  }

  end(): void {
    this.ended = true
  }
}

describe('peer server upload backpressure', () => {
  function throttled(): (res: ServerResponse, body: Buffer) => Promise<void> {
    return (res, body) => (server as unknown as { writeThrottled(res: ServerResponse, body: Buffer): Promise<void> }).writeThrottled(res, body)
  }

  it('waits for drain before writing the remaining chunks', async () => {
    const previous = settings.uploadBytesPerSec
    // 高速率：限速等待为 0，用例只验证背压等待。
    settings.uploadBytesPerSec = 16 * 1024 * 1024
    try {
      const body = Buffer.alloc(256 * 1024, 7)
      const res = new FakeResponse({ drainAfterWrites: 64 * 1024 })
      await throttled()(res as unknown as ServerResponse, body)
      expect(res.written).toBe(body.length)
      expect(res.ended).toBe(true)
    } finally {
      settings.uploadBytesPerSec = previous
    }
  })

  it('stops writing when the peer disconnects while waiting for drain', async () => {
    const previous = settings.uploadBytesPerSec
    settings.uploadBytesPerSec = 16 * 1024 * 1024
    try {
      const body = Buffer.alloc(256 * 1024, 7)
      const res = new FakeResponse({ drainAfterWrites: 64 * 1024, destroyOnDrain: true })
      // 断开时必须及时返回，不能挂在永远不会到来的 drain 上。
      await expect(Promise.race([
        throttled()(res as unknown as ServerResponse, body),
        new Promise((_, reject) => setTimeout(() => reject(new Error('等待 drain 超时')), 2000)),
      ])).resolves.toBeUndefined()
      expect(res.written).toBe(64 * 1024)
      expect(res.ended).toBe(false)
    } finally {
      settings.uploadBytesPerSec = previous
    }
  })

  it('writes nothing to an already destroyed response', async () => {
    const res = new FakeResponse()
    res.destroyed = true
    await throttled()(res as unknown as ServerResponse, Buffer.alloc(128 * 1024, 1))
    expect(res.written).toBe(0)
    expect(res.ended).toBe(false)
  })
})
