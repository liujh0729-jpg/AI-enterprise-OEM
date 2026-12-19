import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Downloader } from '../src/p2p/downloader.ts'
import { ProtocolClient } from '../src/p2p/protocol-client.ts'
import { PeerServer } from '../src/p2p/server.ts'
import { Watermarker } from '../src/p2p/watermark.ts'
import { canonicalJson, merkleRoot, sha256Hex } from '../src/p2p/crypto.ts'
import { LicenseGate } from '../src/bigdata/license.ts'
import { QueryEngine } from '../src/bigdata/engine.ts'
import { RegistryCache } from '../src/bigdata/registry.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import { SyncLoop } from '../src/bigdata/sync.ts'
import { defaultBigdataSettings, deltasDir, type BigdataSettings } from '../src/bigdata/settings.ts'
import type { ManifestShard, RegistrySnapshot } from '../src/bigdata/types.ts'
import { DhtNode } from '../src/p2p/dht.ts'
import { DhtServer } from '../src/p2p/dht-server.ts'
import { httpDhtRpc } from '../src/p2p/dht-rpc.ts'
import { NodeIdentity } from '../src/p2p/identity.ts'
import type { ManifestSnapshot } from '../src/bigdata/types.ts'
import { DhtPublisher } from '../src/bigdata/dht-publish.ts'
import { mirrorRecords } from './helpers/dht-harness.host.ts'

const PIECE = 2048
const keyPair = generateKeyPairSync('ed25519')
const privatePem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const der = Buffer.from(keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
const PUBKEY = der.subarray(der.length - 32).toString('base64')
// 自认证令牌的 sub 必须等于 sha256(公钥)；这里用 pubkey 派生
const PEER_ID = createHash('sha256').update(Buffer.from(PUBKEY, 'base64')).digest('hex').slice(0, 40)

function mintToken(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', pk: PUBKEY })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ verified: 'self', ...claims })).toString('base64url')
  return `${header}.${payload}.${sign(null, Buffer.from(`${header}.${payload}`), privatePem).toString('base64url')}`
}

const PEER_TOKEN = mintToken({ sub: PEER_ID, scope: ['query', 'download', 'ingest', 'seed'], iat: 1, exp: 9_999_999_999, jti: 'j' })

function signBody(body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, signature: sign(null, Buffer.from(canonicalJson(body)), privatePem).toString('base64'), key_id: 'test' }
}

let root = ''
let shardBytes = Buffer.alloc(0)
let pieces: string[] = []
let deltaBytes = Buffer.alloc(0)
let shardPath = ''
let origin: Server
let originBase = ''
let dhtBase = ''
const dhtServers: DhtServer[] = []
const dhtNodes: DhtNode[] = []
const heartbeats: Array<Record<string, unknown>> = []
const challenges: Array<Record<string, unknown>> = []

function buildShard(): void {
  const db = new DatabaseSync(shardPath)
  db.exec('CREATE TABLE data (id INTEGER PRIMARY KEY, name TEXT, city TEXT, prov_type TEXT, prov_ts INTEGER)')
  db.exec("CREATE VIRTUAL TABLE fts USING fts5(name, content='data', content_rowid='id', tokenize='unicode61')")
  const insert = db.prepare('INSERT INTO data (id, name, city, prov_type, prov_ts) VALUES (?,?,?,?,?)')
  insert.run(1, '广州机械五金厂', '广州', 'public_web', 1)
  insert.run(2, '上海五金门店', '上海', 'public_web', 2)
  insert.run(3, '广州精密加工厂', '广州', 'public_web', 3)
  db.exec("INSERT INTO fts(fts) VALUES('rebuild')")
  db.close()
  shardBytes = readFileSync(shardPath)
  pieces = []
  for (let offset = 0; offset < shardBytes.length; offset += PIECE) pieces.push(sha256Hex(shardBytes.subarray(offset, offset + PIECE)))
}

function buildDelta(): void {
  const path = join(root, 'delta.sqlite')
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE delta (id TEXT PRIMARY KEY, op TEXT, name TEXT, city TEXT, prov_type TEXT, prov_ts INTEGER)')
  db.prepare('INSERT INTO delta (id, op, name, city, prov_type, prov_ts) VALUES (?,?,?,?,?,?)').run('1', 'tombstone', '广州机械五金厂', '广州', 'public_web', 1)
  db.close()
  deltaBytes = readFileSync(path)
}

function registryBody(): Record<string, unknown> {
  return signBody({
    registry_version: 2,
    removed: [],
    datasets: {
      demo: {
        schema_version: '1.0', label: '演示', value_language: 'zh',
        columns: [{ key: 'name', type: 'text' }, { key: 'city', type: 'text' }],
        filter_fields: [{ key: 'city', column: 'city', semantics: 'EQ', value_type: 'text' }],
        shard_dimensions: ['city'], max_rows_per_shard: 1000, api_path: '/api/demo/query', p2p_status: 'active',
      },
    },
  })
}

function manifestBody(): Record<string, unknown> {
  return signBody({
    manifest_version: 5,
    since_version: 0,
    deltas: [{ delta_id: 'demo/d1', dataset: 'demo', seq: 1, rows: 1, bytes: deltaBytes.length, sha256: sha256Hex(deltaBytes), created_at: 't' }],
    shards: [{
      shard_id: 'demo/city/aaaa/r1', dataset: 'demo', dim: { key: 'city', value: '广州' },
      schema_version: '1.0', revision: 1, rows: 3, bytes: shardBytes.length,
      sqlite_sha256: sha256Hex(shardBytes), piece_size: PIECE,
      merkle_root: merkleRoot(pieces), pieces,
      lineage: { parent: null }, status: 'active', replaced_by: [], created_at: 't',
    }],
    watermarks: { demo: { delta_seq: 1, last_base_revision: 1 } },
  })
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'bigdata-integration-'))
  shardPath = join(root, 'r1.sqlite')
  buildShard()
  buildDelta()
  const token = mintToken({ sub: 'p2p_origin_test', scope: ['query', 'download', 'ingest', 'seed'], iat: 1, exp: 9_999_999_999, jti: 'j' })
  origin = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://origin')
    if (url.pathname === '/p2p/pubkey') {  json(res, 200, { status: 'ok', data: { available: true, public_key: PUBKEY } }); return }
    if (url.pathname === '/p2p/registry') {  json(res, 200, { status: 'ok', data: registryBody() }); return }
    if (url.pathname === '/p2p/manifest') {  json(res, 200, { status: 'ok', data: manifestBody() }); return }
    if (url.pathname === '/p2p/peer/register') {
      json(res, 200, { status: 'ok', data: { peer_id: 'p2p_self', peer_key: 'k', token, expires_at: 9_999_999_999 } }); return
    }
    if (url.pathname === '/p2p/peer/heartbeat') {
      let raw = ''
      req.on('data', (chunk: Buffer) => { raw += chunk.toString('utf8') })
      req.on('end', () => {
        const parsed = JSON.parse(raw) as { holds?: Array<{ shard_id?: string }> }
        heartbeats.push({ ...parsed, authorization: req.headers.authorization })
        const holdsShard = (parsed.holds ?? []).some(hold => hold.shard_id === 'demo/city/aaaa/r1')
        json(res, 200, { status: 'ok', data: {
          registry_version: 2,
          watermarks: { demo: { delta_seq: 1 } },
          revocations: [],
          revocation_seq: 0,
          assign: [{ shard_id: 'demo/city/aaaa/r1', revision: 1, action: 'seed' }],
          revoked: false,
          ...(holdsShard ? { challenge: { shard_id: 'demo/city/aaaa/r1', piece_index: 0, nonce: 'n' } } : {}),
        } })
      })
      return
    }
    if (url.pathname === '/p2p/peer/challenge') {
      let raw = ''
      req.on('data', (chunk: Buffer) => { raw += chunk.toString('utf8') })
      req.on('end', () => {
        challenges.push(JSON.parse(raw) as Record<string, unknown>)
        json(res, 200, { status: 'ok', data: { ok: true } })
      })
      return
    }
    const pieceMatch = /^\/p2p\/piece\/demo\/city\/aaaa\/r1\/(\d+)$/.exec(url.pathname)
    if (pieceMatch) {
      const index = Number(pieceMatch[1])
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-piece-sha256': pieces[index] ?? '' })
      res.end(shardBytes.subarray(index * PIECE, (index + 1) * PIECE))
      return
    }
    if (url.pathname === '/p2p/delta/demo/1') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-delta-sha256': sha256Hex(deltaBytes) })
      res.end(deltaBytes)
      return
    }
    if (url.pathname === '/p2p/ingest/events') {  json(res, 202, { status: 'ok', data: { accepted: 1 } }); return }
    json(res, 404, { detail: { status: 'error', error_code: 'P2P_SHARD_UNKNOWN', error_message: url.pathname } })
  })
  await new Promise<void>(resolve => origin.listen(0, '127.0.0.1', resolve))
  originBase = `http://127.0.0.1:${(origin.address() as AddressInfo).port}`

  // 真实 DHT 子节点：目录与清单由它签名发布，客户端经 DHT 取回（Origin 只剩分片/增量/上报）
  const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  const identity = NodeIdentity.fromPrivateKey(pem)
  let endpoint = ''
  const node = new DhtNode({ identity, endpoint: () => endpoint, rpc: httpDhtRpc(), bootstrap: [] })
  const server = new DhtServer(node, () => ({ host: '127.0.0.1', port: 0 }))
  await server.start()
  endpoint = `http://127.0.0.1:${server.listeningPort}`
  dhtBase = endpoint
  dhtNodes.push(node)
  dhtServers.push(server)
})

afterAll(async () => {
  for (const server of dhtServers) await server.stop()
  await new Promise<void>((resolve) => { origin.close(() => { resolve() }) })
  await rm(root, { recursive: true, force: true })
})

interface Stack {
  home: string
  settings: BigdataSettings
  state: BigdataState
  store: ShardStore
  client: ProtocolClient
  license: LicenseGate
  registry: RegistryCache
  engine: QueryEngine
  downloader: Downloader
  sync: SyncLoop
  watermark: Watermarker
}

async function publishCatalog(): Promise<void> {
  const publisherNode = dhtNodes[0]
  if (!publisherNode) throw new Error('missing dht node')
  const datasets = registryDatasets()
  const registryBody = { registry_version: 2, datasets, removed: [] }
  const publisher = new DhtPublisher({
    node: publisherNode,
    registry: () => ({
      registry_version: 2,
      datasets,
      removed: [], unchanged: false, fetched_at: new Date().toISOString(),
      signature: sign(null, Buffer.from(canonicalJson(registryBody)), privatePem).toString('base64'),
      key_id: 'test',
    }),
    manifest: () => signedManifest(),
  })
  await publisher.publishOnce()
}

function registryDatasets(): RegistrySnapshot['datasets'] {
  return [{
    dataset: 'demo', schema_version: '1.0', label: '演示', value_language: 'zh',
    columns: [{ key: 'name', label: 'name', type: 'text' }, { key: 'city', label: 'city', type: 'text' }],
    filter_fields: [{ key: 'city', label: 'city', value_type: 'text' }],
    shard_dimensions: ['city'], max_rows_per_shard: 1000, api_path: '/api/demo/query', p2p_status: 'active', freshness_strict: false,
  }]
}

/** 数据母机对清单正文签名：客户端用 originPubkey 验签后才会采纳。 */
function signedManifest(): ManifestSnapshot {
  const body = {
    manifest_version: 5,
    deltas: [{ delta_id: 'demo/d1', dataset: 'demo', seq: 1, rows: 1, bytes: deltaBytes.length, sha256: sha256Hex(deltaBytes), created_at: 't' }],
    shards: [{
      shard_id: 'demo/city/aaaa/r1', dataset: 'demo', dim_key: 'city', dim_value: '广州', dim_hash: 'aaaa',
      dim: { key: 'city', value: '广州' },
      schema_version: '1.0', revision: 1, rows: 3, bytes: shardBytes.length, sqlite_sha256: sha256Hex(shardBytes),
      piece_size: PIECE, merkle_root: merkleRoot(pieces), pieces, parent_shard_id: '', replaced_by: [], status: 'active' as const, created_at: 't',
    }],
    watermarks: [{ dataset: 'demo', delta_seq: 1, last_base_revision: 1 }],
    removed_shards: [], owner_node: '', owner_endpoint: '',
  }
  // 签名覆盖的是将进入 DHT 的完整载荷（含 dataset 字段），否则客户端按原始正文验签会失败
  const payload = { dataset: 'demo', ...body }
  const signature = sign(null, Buffer.from(canonicalJson(payload)), privatePem).toString('base64')
  // 与母机一致：先按线上正文签名，再补 key_id（它本身不在签名覆盖范围内）
  return { ...payload, signature, key_id: 'test', canonical: '', verified: true, fetched_at: new Date().toISOString(), raw: { ...payload, signature, key_id: 'test' } }
}

async function stack(overrides: Partial<BigdataSettings> = {}): Promise<Stack> {
  await publishCatalog()
  const home = await mkdtemp(join(tmpdir(), 'bigdata-stack-'))
  process.env.DSH_HOME = home
  const base = join(home, 'awbotdsh-ecosystem', 'bigdata')
  const settings = {
    ...defaultBigdataSettings(),
    enabled: true, originBase, originPubkey: PUBKEY, bootstrap: [dhtBase],
    diskBytes: 8 * 1024 * 1024, initialShards: 1, heartbeatMs: 0,
    queryQps: 5, queryConcurrency: 2, uploadBytesPerSec: 1024 * 1024,
    ...overrides,
  }
  const state = await BigdataState.open(join(base, 'state.db'))
  const store = await ShardStore.create(state, join(base, 'shards'), settings.diskBytes)
  const client = new ProtocolClient({ baseUrl: () => originBase, token: () => state.licenseValue('token'), originPubkey: () => PUBKEY })
  const license = new LicenseGate(state, store, () => settings)
  const identity = NodeIdentity.fromPrivateKey(generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString())
  const dht = new DhtNode({ identity, endpoint: () => dhtBase, rpc: httpDhtRpc(), bootstrap: [dhtBase] })
  await dht.bootstrap()
  // 目录记录发布在 dhtNodes[0] 的监听上；查询方节点镜像这些记录（发布者签名仍可验证）
  if (dhtNodes[0]) mirrorRecords(dhtNodes[0], dht)
  const registry = new RegistryCache(dht, () => [PUBKEY], { registry: join(base, 'registry.json'), manifests: join(base, 'manifest.json') })
  await registry.load()
  const engine = new QueryEngine(state, store, registry)
  const resolve = (id: string): ManifestShard | null => {
    for (const dataset of registry.snapshot().datasets) {
      const found = registry.manifestSnapshot(dataset.dataset)?.shards.find(item => item.shard_id === id)
      if (found) return found
    }
    return null
  }
  // 集成桩里的分片/增量只在 Origin HTTP 上：把它登记为可查询的对等节点，分片走既有 P2P 路径
  state.run("INSERT OR REPLACE INTO peers_cache (peer_id, endpoint, health, last_seen, queryable, relay_only) VALUES ('origin-stub', ?, 50, '', 1, 0)", originBase)
  state.run("INSERT OR REPLACE INTO placements (shard_id, peer_id, health, updated_at) VALUES ('demo/city/aaaa/r1', 'origin-stub', 50, '')")
  const downloader = new Downloader({
    state, store, client, deltasDir, settings: () => settings, token: () => state.licenseValue('token'),
    resolveShard: resolve,
    onReceived: (bytes) =>{  state.bumpStats({ recv_bytes: bytes }) },
  })
  const sync = new SyncLoop({
    state, store, license, registry, downloader, client, dht, settings: () => settings,
    readPeerKey: async () => '', writePeerKey: async () => undefined,
    publisherPubkey: () => PUBKEY,
  })
  const watermark = new Watermarker(join(base, 'watermark_ledger.sqlite'), 'p2p_self')
  return { home, settings, state, store, client, license, registry, engine, downloader, sync, watermark }
}

async function teardown(s: Stack): Promise<void> {
  s.watermark.close()
  s.store.close()
  s.state.close()
  delete process.env.DSH_HOME
  await rm(s.home, { recursive: true, force: true })
}

describe('bigdata integration against a protocol-faithful origin', () => {
  it('runs the full sync loop: self-register, manifest from DHT, download, verify, declare, delta', async () => {
    const s = await stack()
    try {
      const report = await s.sync.tick()
      expect(report.registered).toBe(true)
      expect(report.error).toBe('')


      expect(report.queued).toBeGreaterThanOrEqual(1)
      const held = s.store.list('demo', ['active'])
      expect(held).toHaveLength(1)
      expect(held[0]?.declared).toBe(1)
      expect(held[0]?.dim_value).toBe('广州')
      expect((await stat(held[0]?.path ?? '')).size).toBe(shardBytes.length)
      const delta = s.state.get<{ path: string; status: string }>('SELECT path, status FROM deltas_seen WHERE dataset = ?', 'demo')
      expect(delta?.status).toBe('held')
      expect((await stat(delta?.path ?? '')).size).toBe(deltaBytes.length)

      const again = await s.sync.tick()
      expect(again.registered).toBe(true)
      expect(again.error).toBe('')
    } finally {
      await teardown(s)
    }
  }, 60_000)

  it('serves peer queries and pieces, enforcing scenes, declarations, ranges and revocation', async () => {
    const s = await stack({ peerBind: '127.0.0.1', peerPort: 0, queryQps: 20 })
    try {
      await s.sync.tick()
      const token = PEER_TOKEN
      const self = PEER_ID
      // 联机闸门要求做种在线 + 心跳新鲜；peer_id 必须与令牌 sub 一致（共享状态库会被上个用例改写）
      s.state.setLicense('peer_id', PEER_ID)
      s.license.setListening(true)
      s.license.markHeartbeat()
      const server = new PeerServer({
        state: s.state, store: s.store, license: s.license, engine: s.engine, watermark: s.watermark,
        deltasDir, settings: () => s.settings, originPubkey: () => PUBKEY,
      })
      await server.start()
      const port = server.listeningPort
      const held = s.store.list('demo', ['active'])[0]
      if (!held) throw new Error('missing held shard')

      expect((await fetch(`http://127.0.0.1:${port}/p2p/health`)).status).toBe(200)
      expect((await fetch(`http://127.0.0.1:${port}/p2p/query`, { method: 'POST', body: '{}' })).status).toBe(401)


      const missingScene = await fetch(`http://127.0.0.1:${port}/p2p/query`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ dataset: 'demo', filters: { city: '广州' }, limit: 2 }),
      })
      expect(missingScene.status).toBe(400)
      expect(await missingScene.json()).toMatchObject({ error_code: 'P2P_DECLARATION_MISSING' })

      const badLimit = await fetch(`http://127.0.0.1:${port}/p2p/query`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ dataset: 'demo', filters: { city: '广州' }, limit: 0, scene: 'x' }),
      })
      expect(badLimit.status).toBe(429)

      const badJson = await fetch(`http://127.0.0.1:${port}/p2p/query`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: '{oops',
      })
      expect(badJson.status).toBe(400)
      expect(await badJson.json()).toMatchObject({ error_code: 'P2P_DECLARATION_MISSING' })

      const ok = await fetch(`http://127.0.0.1:${port}/p2p/query`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ dataset: 'demo', filters: { city: '广州' }, limit: 2, scene: 'fanout' }),
      })
      expect(ok.status).toBe(200)
      const body = await ok.json() as { data?: { rows?: unknown[]; total?: number } }
      // Delta 里 id=1 是 tombstone：只剩 id=3 一条广州记录
      expect(body.data?.rows).toHaveLength(1)
      expect(body.data?.total).toBe(1)
      expect(JSON.stringify(body.data?.rows)).not.toContain('广州机械五金厂')
      expect(ok.headers.get('x-wm-code')).toBeTruthy()

      const piece = await fetch(`http://127.0.0.1:${port}/p2p/piece/${held.shard_id}/0`, { headers: { authorization: `Bearer ${token}` } })
      expect(piece.status).toBe(200)
      expect(piece.headers.get('x-piece-sha256')).toBe(pieces[0])
      const ranged = await fetch(`http://127.0.0.1:${port}/p2p/piece/${held.shard_id}/0`, { headers: { authorization: `Bearer ${token}`, range: 'bytes=0-9' } })
      expect(ranged.status).toBe(206)
      expect((await ranged.arrayBuffer()).byteLength).toBe(10)
      const outOfRange = await fetch(`http://127.0.0.1:${port}/p2p/piece/${held.shard_id}/99`, { headers: { authorization: `Bearer ${token}` } })
      expect(outOfRange.status).toBe(400)
      const badIndex = await fetch(`http://127.0.0.1:${port}/p2p/piece/${held.shard_id}/x`, { headers: { authorization: `Bearer ${token}` } })
      // 非数字序号不匹配路由：走接口不存在的 404，而不是分片出口
      expect(badIndex.status).toBe(404)

      s.store.setDeclared(held.shard_id, false)
      const withdrawn = await fetch(`http://127.0.0.1:${port}/p2p/piece/${held.shard_id}/0`, { headers: { authorization: `Bearer ${token}` } })
      expect(withdrawn.status).toBe(400)
      expect(await withdrawn.json()).toMatchObject({ status: 'error' })

      s.store.setDeclared(held.shard_id, true)
      s.license.applyRevocations([self], 1)
      const revoked = await fetch(`http://127.0.0.1:${port}/p2p/query`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ dataset: 'demo', filters: { city: '广州' }, limit: 1, scene: 'x' }),
      })
      expect(revoked.status).toBe(401)
      await server.stop()
    } finally {
      await teardown(s)
    }
  }, 60_000)

  it('enforces the query QPS quota as a legitimate service ceiling', async () => {
    const s = await stack({ peerBind: '127.0.0.1', peerPort: 0, queryQps: 1 })
    try {
      await s.sync.tick()
      s.state.setLicense('peer_id', PEER_ID)
      s.license.setListening(true)
      s.license.markHeartbeat()
      const server = new PeerServer({
        state: s.state, store: s.store, license: s.license, engine: s.engine, watermark: s.watermark,
        deltasDir, settings: () => s.settings, originPubkey: () => PUBKEY,
      })
      await server.start()
      const port = server.listeningPort
      const token = PEER_TOKEN
      const call = (): Promise<Response> => fetch(`http://127.0.0.1:${port}/p2p/query`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ dataset: 'demo', filters: { city: '广州' }, limit: 1, scene: 'x' }),
      })
      expect((await call()).status).toBe(200)
      expect((await call()).status).toBe(429)
      await server.stop()
    } finally {
      await teardown(s)
    }
  }, 60_000)

  it('records bad sources on hash mismatch and skips shards missing from the manifest', async () => {
    const s = await stack()
    try {
      await s.sync.tick()
      const manifest = await s.registry.manifest('demo', true)
      const real = manifest.shards[0]
      if (!real) throw new Error('missing shard')
      const corrupt: ManifestShard = { ...real, shard_id: 'demo/city/bbbb/r1', dim_hash: 'bbbb', pieces: ['00'.repeat(32)], sqlite_sha256: 'ff'.repeat(32), merkle_root: '' }
      const missing: ManifestShard = { ...real, shard_id: 'demo/city/cccc/r1', dim_hash: 'cccc' }
      const dl = new Downloader({
        state: s.state, store: s.store, client: s.client, deltasDir, settings: () => s.settings,
        token: () => s.state.licenseValue('token'),
        resolveShard: id => (id === corrupt.shard_id ? corrupt : id === missing.shard_id ? null : real),
      })
      // 分片只从对等节点取：把 Origin 桩登记为持有坏片的节点
      s.state.run("INSERT OR REPLACE INTO placements (shard_id, peer_id, health, updated_at) VALUES (?, 'origin-stub', 50, '')", corrupt.shard_id)
      expect(dl.enqueue(corrupt, 1)).toBe(true)
      expect(dl.enqueue(missing, 2)).toBe(true)
      const summary = await dl.runOnce(5)
      expect(summary.failed).toContain(corrupt.shard_id)
      expect(summary.skipped).toContain(missing.shard_id)
      const bad = s.state.get<{ fails: number }>('SELECT fails FROM bad_sources WHERE shard_id = ?', corrupt.shard_id)
      expect(bad?.fails ?? 0).toBeGreaterThan(0)
    } finally {
      await teardown(s)
    }
  }, 60_000)
})
