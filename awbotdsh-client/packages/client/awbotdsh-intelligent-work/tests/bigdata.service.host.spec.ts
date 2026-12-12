import { generateKeyPairSync, sign } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { merkleRoot, sha256Hex } from '../src/p2p/crypto.ts'
import { registerBigdataMcp } from '../src/bigdata/mcp.ts'
import { registerBigdataRoutes } from '../src/bigdata/routes.ts'
import { BigDataService } from '../src/bigdata/service.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import { bigdataTools } from '../src/bigdata/tools.ts'
import type { ManifestSnapshot, RegistrySnapshot } from '../src/bigdata/types.ts'

const keyPair = generateKeyPairSync('ed25519')
const privatePem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const der = Buffer.from(keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
const PUBKEY = der.subarray(der.length - 32).toString('base64')

function mintToken(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', kid: 'test' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const signature = sign(null, Buffer.from(`${header}.${payload}`), privatePem).toString('base64url')
  return `${header}.${payload}.${signature}`
}

let origin: Server
let originBase = ''
const officialCalls: string[] = []

beforeAll(async () => {
  origin = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://origin')
    officialCalls.push(url.pathname)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok', data: [{ id: 9, name: '官方行', city: '北京' }], total: 1, total_capped: false, served_by: 'origin', data_version: { delta_seq: 1 } }))
  })
  await new Promise<void>(resolve => origin.listen(0, '127.0.0.1', resolve))
  originBase = `http://127.0.0.1:${(origin.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => { origin.close(() =>{  resolve() }) })
})

interface Harness {
  home: string
  ctx: Context
  service: BigDataService
  secrets: Map<string, string>
  shardPath: string
}

async function harness(): Promise<Harness> {
  const home = await mkdtemp(join(tmpdir(), 'bigdata-service-'))
  process.env.DSH_HOME = home
  const base = join(home, 'awbotdsh-intelligent-work', 'bigdata')
  await mkdir(join(base, 'shards', 'demo', 'city', 'aaaa'), { recursive: true })
  const shardPath = join(base, 'shards', 'demo', 'city', 'aaaa', 'r1.sqlite')
  const db = new DatabaseSync(shardPath)
  db.exec('CREATE TABLE data (id INTEGER PRIMARY KEY, name TEXT, city TEXT, prov_type TEXT, prov_ts INTEGER)')
  const insert = db.prepare('INSERT INTO data (id, name, city, prov_type, prov_ts) VALUES (?,?,?,?,?)')
  insert.run(1, '广州机械五金厂', '广州', 'public_web', 1)
  insert.run(2, '北京五金门店', '北京', 'public_web', 2)
  db.close()
  const bytes = await readFile(shardPath)
  const pieces = [sha256Hex(bytes)]

  const shard: ManifestSnapshot['shards'][number] = {
    shard_id: 'demo/city/aaaa/r1', dataset: 'demo', dim_key: 'city', dim_value: '广州', dim_hash: 'aaaa',
    schema_version: '1.0', revision: 1, rows: 2, bytes: bytes.length, sqlite_sha256: sha256Hex(bytes),
    piece_size: 1048576, merkle_root: merkleRoot(pieces), pieces, parent_shard_id: '', replaced_by: [],
    status: 'active', created_at: new Date().toISOString(),
  }
  const registry: RegistrySnapshot = {
    registry_version: 1,
    datasets: [
      {
        dataset: 'demo', schema_version: '1.0', label: '演示', value_language: 'zh',
        columns: [{ key: 'name', label: '名称', type: 'text' }, { key: 'city', label: '城市', type: 'text' }],
        filter_fields: [{ key: 'city', label: '城市', value_type: 'text' }],
        shard_dimensions: ['city'], max_rows_per_shard: 1000, api_path: '/api/demo/query', p2p_status: 'active', freshness_strict: false,
      },
      {
        dataset: 'strict', schema_version: '1.0', label: '严格', value_language: 'zh',
        columns: [{ key: 'name', label: '名称', type: 'text' }],
        filter_fields: [{ key: 'name', label: '名称', value_type: 'text' }],
        shard_dimensions: [], max_rows_per_shard: 1000, api_path: '/api/strict/query', p2p_status: 'active', freshness_strict: true,
      },
    ],
    removed: [], unchanged: false, fetched_at: new Date().toISOString(),
  }
  const manifest: ManifestSnapshot = {
    dataset: 'demo', manifest_version: 3, shards: [shard], deltas: [],
    watermarks: [{ dataset: 'demo', delta_seq: 1, last_base_revision: 1 }],
    removed_shards: [], owner_node: '', owner_endpoint: '',
    signature: 's', key_id: 'k', canonical: '', verified: true, fetched_at: new Date().toISOString(), raw: {},
  }
  await mkdir(base, { recursive: true })
  await writeFile(join(base, 'registry.json'), JSON.stringify(registry))
  await writeFile(join(base, 'manifest.json'), JSON.stringify({ version: 1, datasets: { demo: manifest } }))
  await writeFile(join(base, 'settings.json'), JSON.stringify({
    enabled: true, originBase, originPubkey: PUBKEY, bootstrap: [originBase], peerPort: 47998, peerBind: '127.0.0.1',
    diskBytes: 8 * 1024 * 1024, queryQps: 5, queryConcurrency: 2, initialShards: 1, contributeBack: true,
  }))

  const state = await BigdataState.open(join(base, 'state.db'))
  state.run(
    `INSERT INTO shards (shard_id, dataset, dim_key, dim_value, dim_hash, revision, row_count, bytes, path, sqlite_sha256, merkle_root, piece_size, piece_count, status, declared, last_verified_at, last_queried_at, created_at)
     VALUES (?, ?, ?, ?, ?, 1, 2, ?, ?, ?, ?, 1048576, 1, 'active', 1, ?, '', ?)`,
    shard.shard_id, 'demo', 'city', '广州', 'aaaa', bytes.length, shardPath, shard.sqlite_sha256, shard.merkle_root,
    new Date().toISOString(), new Date().toISOString(),
  )
  state.setLicense('peer_id', 'p2p_self')
  state.setLicense('joined_at', new Date().toISOString())
  state.setLicense('token', mintToken({ sub: 'p2p_self', scope: ['query', 'download', 'ingest', 'seed'], verified: 'self', iat: 1, exp: 9_999_999_999, jti: 'j' }).replace(/\.[^.]+$/, '.'))
  state.setMeta('listen_ok', '1')
  state.setLicense('last_heartbeat_at', new Date().toISOString())
  state.close()

  const secrets = new Map<string, string>([['AIPDD_API_KEY', 'sk-platform']])
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async (ref: string) => (secrets.has(ref) ? { value: secrets.get(ref), source: 'test' } : undefined),
    set: async (ref: string, value: string) => { secrets.set(ref, value) },
    unset: async (ref: string) => { secrets.delete(ref) },
    describe: async () => ({ configured: false }),
  } as never)
  const service = await BigDataService.create(ctx)
  return { home, ctx, service, secrets, shardPath }
}

async function dispose(h: Harness): Promise<void> {
  h.service.dispose()
  delete process.env.DSH_HOME
  await rm(h.home, { recursive: true, force: true })
}

function request(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const source = method === 'POST' ? Readable.from([typeof body === 'string' ? body : JSON.stringify(body ?? {})]) : Readable.from([])
  return Object.assign(source, { method, url, headers }) as IncomingMessage
}

function reply(): { res: ServerResponse; status: () => number; text: () => string } {
  let status = 0
  let text = ''
  const res = {
    writeHead(code: number) { status = code; return this },
    end(chunk?: string) { text += chunk ?? ''; return this },
  } as ServerResponse
  return { res, status: () => status, text: () => text }
}

function captureRoutes(service: BigDataService): WebRoute[] {
  const ctx = new Context()
  Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
  const captured: WebRoute[] = []
  ctx.provide('webServer', { register(route: WebRoute) { captured.push(route); return () => {} } } as never)
  registerBigdataRoutes(ctx, service)
  registerBigdataMcp(ctx, service)
  return captured
}

const ownerPeer = { principal: { kind: 'owner' } } as never

describe('bigdata service surface', () => {
  it('reports status, datasets, shards and network aggregates', async () => {
    const h = await harness()
    try {
      const status = h.service.status()
      expect(status.enabled).toBe(true)
      expect(status.node).toMatchObject({ role: 'partial' })
      expect(status.dht).toBeDefined()
      expect(status.holdings).toBeDefined()
      expect(h.service.datasets().datasets).toHaveLength(2)
      const shards = h.service.shardStatus()
      expect(shards.holdings).toHaveLength(1)
      expect(h.service.networkStats().registry_version).toBe(1)
      expect(h.service.inbox().rows).toEqual([])
    } finally {
      await dispose(h)
    }
  })

  it('queries locally with the storage obligation, enforces quota and falls back to the official channel', async () => {
    const h = await harness()
    try {
      const local = await h.service.query({ dataset: 'demo', filters: { city: '广州' }, limit: 5 })
      expect(local.served_by).toBe('local')
      expect(local.data[0]?.name).toBe('广州机械五金厂')

      // 未持有维度 → 官方兜底
      const fallback = await h.service.query({ dataset: 'demo', filters: { city: '北京' }, limit: 5, scene: 'x' })
      expect(fallback.served_by).toBe('origin')
      expect(officialCalls).toContain('/api/demo/query')

      // freshness_strict 数据集直连官方
      const strict = await h.service.query({ dataset: 'strict', filters: { name: 'x' }, limit: 5, scene: 'x' })
      expect(strict.served_by).toBe('origin')
      expect(officialCalls).toContain('/api/strict/query')

      await h.service.updateSettings({ queryQps: 1, queryConcurrency: 1 })
      await new Promise(resolve => setTimeout(resolve, 1100))
      await h.service.query({ dataset: 'demo', filters: { city: '广州' }, limit: 1 })
      await expect(h.service.query({ dataset: 'demo', filters: { city: '广州' }, limit: 1 })).rejects.toMatchObject({ code: 'P2P_QUOTA_EXCEEDED' })
    } finally {
      await dispose(h)
    }
  })

  it('validates queries, manages settings and exposes the self-signed identity', async () => {
    const h = await harness()
    try {
      await expect(h.service.query({ filters: {} })).rejects.toMatchObject({ code: 'P2P_DECLARATION_MISSING' })
      const settings = await h.service.updateSettings({ contributeBack: false, diskBytes: 4 * 1024 * 1024 })
      expect((settings as { contributeBack?: boolean }).contributeBack).toBe(false)
      expect(h.service.identity.peerId).toMatch(/^[0-9a-f]{40}$/)
      expect(h.service.acceptsToken('bad')).toBe(false)

      const report = await h.service.report({
        dataset: 'demo', payload: { name: 'x' },
        provenance: { source_type: 'public_web', collection_method: 't', legal_confirm: true },
      })
      expect((report.inbox as { status: string }).status).toBe('queued')
      expect((await h.service.flushIngest()).skipped).toBeDefined()
      expect(await h.service.traces({ requester: 'x' })).toEqual([])
    } finally {
      await dispose(h)
    }
  })

  it('leaves the network with keep and delete modes', async () => {
    const h = await harness()
    try {
      const kept = await h.service.leave('keep')
      expect((kept.status as { enabled: boolean }).enabled).toBe(false)
      await expect(h.service.query({ dataset: 'demo', filters: {} })).rejects.toMatchObject({ code: 'P2P_NO_LICENSE' })
      const deleted = await h.service.leave('delete')
      expect((deleted.status as { holdings: unknown[] }).holdings).toEqual([])
    } finally {
      await dispose(h)
    }
  })
})

describe('bigdata routes and mcp', () => {
  it('serves owner routes and OEM pairing endpoints', async () => {
    const h = await harness()
    try {
      const routes = captureRoutes(h.service)
      const api = routes.find(route => route.path === '/api/intelligent-work/bigdata')
      if (!api) throw new Error('missing api route')
      const call = async (method: string, action: string, body?: unknown, peer = ownerPeer) => {
        const r = reply()
        await api.handler(request(method, `/api/intelligent-work/bigdata${action}`, body), r.res, peer)
        return r
      }
      expect((await call('GET', '/state')).status()).toBe(200)
      expect((await call('GET', '/datasets')).status()).toBe(200)
      expect((await call('GET', '/shards')).status()).toBe(200)
      expect((await call('GET', '/network')).status()).toBe(200)
      expect((await call('GET', '/settings')).status()).toBe(200)
      expect((await call('GET', '/sync/last')).status()).toBe(200)
      expect((await call('GET', '/traces?requester=x')).status()).toBe(200)
      expect((await call('GET', '/pairing')).status()).toBe(404)
      expect((await call('POST', '/settings', { contributeBack: false })).status()).toBe(200)
      expect((await call('POST', '/query', { dataset: 'demo', filters: { city: '广州' }, limit: 1 })).status()).toBe(200)
      expect((await call('POST', '/report', { dataset: 'demo', payload: { a: 1 }, provenance: { source_type: 'public_web', collection_method: 't', legal_confirm: true } })).status()).toBe(200)
      expect((await call('POST', '/flush')).status()).toBe(200)
      expect((await call('GET', '/nope')).status()).toBe(404)
      expect((await call('PUT', '/state')).status()).toBe(405)
      expect((await call('GET', '/state', undefined, { principal: { kind: 'peer' } } as never)).status()).toBe(403)
      // 入参非法时应返回结构化错误
      const bad = await call('POST', '/query', { dataset: 'demo', filters: { nope: 1 } })
      expect(bad.status()).toBe(400)
      expect(bad.text()).toContain('error_code')

      // 配对密钥面已移除：OEM 后端改走 DHT/自签身份
      expect(routes.find(route => route.path === '/bigdata/status')).toBeUndefined()
      expect(routes.find(route => route.path === '/bigdata/query')).toBeUndefined()
    } finally {
      await dispose(h)
    }
  })

  it('speaks minimal MCP over the loopback route', async () => {
    const h = await harness()
    try {
      const routes = captureRoutes(h.service)
      const mcp = routes.find(route => route.path === '/intelligent-work/mcp')
      if (!mcp) throw new Error('missing mcp route')
      const token = h.service.selfToken()
      const call = async (method: string, body: unknown, headers: Record<string, string> = { authorization: `Bearer ${token}` }) => {
        const r = reply()
        await mcp.handler(request(method, '/intelligent-work/mcp', body, headers), r.res, ownerPeer)
        return r
      }
      expect((await call('GET', {})).status()).toBe(405)
      expect((await call('POST', {}, {})).status()).toBe(401)
      expect((await call('POST', 'not-json')).status()).toBe(400)
      const init = await call('POST', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
      expect(init.status()).toBe(200)
      expect(init.text()).toContain('protocolVersion')
      expect((await call('POST', { jsonrpc: '2.0', method: 'notifications/initialized' })).status()).toBe(202)
      expect((await call('POST', { jsonrpc: '2.0', id: 2, method: 'ping' })).status()).toBe(200)
      expect((await call('POST', { jsonrpc: '2.0', id: 3, method: 'tools/list' })).text()).toContain('bigdata_query')
      const listed = await call('POST', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'bigdata_datasets', arguments: {} } })
      expect(listed.text()).toContain('isError')
      const queried = await call('POST', { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'bigdata_query', arguments: { dataset: 'demo', filters: { city: '广州' }, limit: 1, scene: 'mcp' } } })
      expect(queried.text()).toContain('广州机械五金厂')
      const report = await call('POST', { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'bigdata_report', arguments: { dataset: 'demo', payload: { a: 1 }, provenance: { source_type: 'public_web', collection_method: 't', legal_confirm: true } } } })
      expect(report.text()).toContain('inbox')
      expect((await call('POST', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'bigdata_network_stats', arguments: {} } })).text()).toContain('registry_version')
      expect((await call('POST', { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'nope', arguments: {} } })).text()).toContain('未知工具')
      expect((await call('POST', { jsonrpc: '2.0', id: 9, method: 'unknown' })).text()).toContain('-32601')
    } finally {
      await dispose(h)
    }
  })

  it('exposes bigdata tools with actionable failures', async () => {
    const h = await harness()
    try {
      const tools = bigdataTools(h.service)
      expect(tools.map(tool => tool.name)).toEqual([
        'bigdata_datasets', 'bigdata_query', 'bigdata_shard_status', 'bigdata_report', 'bigdata_network_stats',
      ])
      const byName = new Map(tools.map(tool => [tool.name, tool]))
      const datasets = await byName.get('bigdata_datasets')?.execute({}, {} as never) as { datasets: unknown[] }
      expect(datasets.datasets).toHaveLength(2)
      const queried = await byName.get('bigdata_query')?.execute({ dataset: 'demo', filters: { city: '广州' }, limit: 1 }, {} as never) as { served_by: string }
      expect(queried.served_by).toBe('local')
      const failed = await byName.get('bigdata_query')?.execute({ dataset: 'demo', filters: { nope: 1 }, limit: 1 }, {} as never) as { ok: boolean; error_code: string }
      expect(failed.ok).toBe(false)
      expect(failed.error_code).toBe('P2P_DECLARATION_MISSING')
      const report = await byName.get('bigdata_report')?.execute({ dataset: 'demo', payload: { a: 1 }, provenance: { source_type: 'public_web', collection_method: 't', legal_confirm: true } }, {} as never) as { inbox: { status: string } }
      expect(report.inbox.status).toBe('queued')
      expect(byName.get('bigdata_shard_status')).toBeDefined()
      expect(byName.get('bigdata_network_stats')).toBeDefined()
      const deniedReport = await byName.get('bigdata_report')?.execute({ dataset: 'demo', payload: { a: 1 }, provenance: {} }, {} as never) as { ok: boolean; error_code: string }
      expect(deniedReport.ok).toBe(false)
      expect(deniedReport.error_code).toBe('P2P_DECLARATION_MISSING')
    } finally {
      await dispose(h)
    }
  })
})
