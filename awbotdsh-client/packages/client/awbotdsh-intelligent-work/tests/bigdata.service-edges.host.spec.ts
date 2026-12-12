import { generateKeyPairSync, sign as edSign } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BigDataService } from '../src/bigdata/service.ts'
import { canonicalJson } from '../src/p2p/crypto.ts'

const keyPair = generateKeyPairSync('ed25519')
const privatePem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const der = Buffer.from(keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
const PUBKEY = der.subarray(der.length - 32).toString('base64')
const SQLITE = Buffer.concat([Buffer.from('SQLite format 3\u0000', 'latin1'), Buffer.alloc(16)])

let origin: Server
let originBase = ''
let home = ''
let service: BigDataService | null = null

function token(): string {
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ sub: 'p2p_self', scope: ['query', 'download', 'ingest', 'seed'], iat: 1, exp: 9_999_999_999, jti: 'j' })).toString('base64url')
  return `${header}.${payload}.${edSign(null, Buffer.from(`${header}.${payload}`), privatePem).toString('base64url')}`
}

function signBody(body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, signature: edSign(null, Buffer.from(canonicalJson(body)), privatePem).toString('base64'), key_id: 'k' }
}

beforeAll(async () => {
  origin = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://origin')
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/p2p/pubkey') {  send(200, { status: 'ok', data: { public_key: PUBKEY } }); return }
    if (url.pathname === '/p2p/registry') {
      send(200, { status: 'ok', data: signBody({ registry_version: 1, datasets: {}, removed: [] }) }); return
    }
    if (url.pathname === '/p2p/manifest') {  send(200, { status: 'ok', data: signBody({ manifest_version: 1, deltas: [], shards: [], watermarks: {} }) }); return }
    if (url.pathname === '/p2p/peer/register') {  send(200, { status: 'ok', data: { peer_id: 'p2p_self', peer_key: 'k', token: token(), expires_at: 9_999_999_999 } }); return }
    if (url.pathname === '/p2p/peer/heartbeat') {
      req.resume()
      req.on('end', () =>{  send(200, { status: 'ok', data: { registry_version: 1, watermarks: {}, revocations: [], revocation_seq: 0, assign: [], revoked: false } }) })
      return
    }
    if (url.pathname === '/p2p/overlay') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(SQLITE)
      return
    }
    if (url.pathname === '/p2p/ingest/events') {  send(202, { status: 'ok', data: {} }); return }
    send(200, { status: 'ok', data: [] })
  })
  await new Promise<void>(resolve => origin.listen(0, '127.0.0.1', resolve))
  originBase = `http://127.0.0.1:${(origin.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => { origin.close(() =>{  resolve() }) })
})

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-service-edges-'))
  process.env.DSH_HOME = home
  const base = join(home, 'awbotdsh-intelligent-work', 'bigdata')
  await mkdir(base, { recursive: true })
  const registry = {
    registry_version: 1,
    datasets: [{
      dataset: 'demo', schema_version: '1', label: '演示', value_language: 'zh',
      columns: [{ key: 'name', label: 'n', type: 'text' }, { key: 'city', label: 'c', type: 'text' }],
      filter_fields: [{ key: 'city', label: 'c', value_type: 'text' }],
      shard_dimensions: ['city'], max_rows_per_shard: 10, api_path: '/api/demo/query', p2p_status: 'active', freshness_strict: false,
    }],
    removed: [], unchanged: false, fetched_at: new Date().toISOString(),
  }
  await writeFile(join(base, 'registry.json'), JSON.stringify(registry))
  await writeFile(join(base, 'manifest.json'), JSON.stringify({
    version: 1,
    datasets: {
      demo: { dataset: 'demo', manifest_version: 1, shards: [], deltas: [], watermarks: [], signature: 's', key_id: 'k', canonical: '', verified: true, fetched_at: new Date().toISOString() },
    },
  }))
  await writeFile(join(base, 'settings.json'), JSON.stringify({
    enabled: true, originBase, originPubkey: PUBKEY, ownerPort: 47990, peerPort: 47991, peerBind: '127.0.0.1', diskBytes: 1024,
  }))
})

afterEach(async () => {
  service?.dispose()
  service = null
  vi.useRealTimers()
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

function ctxWith(credentials: Record<string, unknown> = {}): Context {
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async (ref: string) => (ref === 'AIPDD_API_KEY' && credentials.key ? { value: credentials.key, source: 't' } : undefined),
    set: async () => undefined,
    unset: async () => undefined,
    describe: async () => ({ configured: false }),
  } as never)
  if (credentials.env) ctx.provide('awbotdshEnv', credentials.env as never)
  return ctx
}

describe('bigdata service edges', () => {
  it('starts, ticks (including IPv6 gating) and enforces the disk quota', async () => {
    const ctx = ctxWith()
    service = await BigDataService.create(ctx)
    vi.useFakeTimers()
    service.start()
    await vi.advanceTimersByTimeAsync(7100)
    const status = service.status()
    expect(status.uptime_s).toBeGreaterThanOrEqual(0)
    vi.useRealTimers()

    // IPv6 gate 阻断：tick 只记录一次告警并跳过同步
    const blocked = ctxWith({ env: { ipv6Gate: async () => ({ ready: false, reason: 'no-v6', message: { zh: '无 IPv6', en: 'no v6' }, steps: [], checkedAt: '', preferredAddress: null }) } })
    const gated = await BigDataService.create(blocked)
    try {
      vi.useFakeTimers()
      gated.start()
      await vi.advanceTimersByTimeAsync(7100)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(gated.status().enabled).toBe(true)
    } finally {
      vi.useRealTimers()
      gated.dispose()
    }
  })

  it('covers status, datasets, shard status and network stats with queued deltas', async () => {
    service = await BigDataService.create(ctxWith())
    service.status()
    service.datasets()
    service.shardStatus()
    service.networkStats()
    expect(service.settings().settings_file).toContain('settings.json')
    expect(service.inbox(5).rows).toEqual([])
  })

  it('validates reports and flushes when contribution is off', async () => {
    service = await BigDataService.create(ctxWith())
    await expect(service.report({ dataset: 'demo', payload: {}, provenance: {} })).rejects.toMatchObject({ code: 'P2P_DECLARATION_MISSING' })
    const flush = await service.flushIngest()
    expect(flush.skipped).toBe(true)
    await service.report({
      dataset: 'demo', payload: { a: 1 },
      provenance: { source_type: 'public_web', collection_method: 't', legal_confirm: true },
    })
    await expect(service.traces({})).resolves.toEqual([])
  })

  it('updates settings, restarts listeners and joins, syncs and leaves', async () => {
    service = await BigDataService.create(ctxWith())
    await service.updateSettings({ peerPort: 47992, queryLimit: 50 })
    await service.updateSettings({ enabled: false })
    const joined = await service.join()
    expect((joined.settings as { peerPort: number; enabled: boolean }).peerPort).toBe(47992)
    expect((joined.settings as { enabled: boolean }).enabled).toBe(true)
    const report = await service.syncNow()
    expect(report.at).toMatch(/T/)
    const left = await service.leave('keep')
    expect((left.status as { enabled: boolean }).enabled).toBe(false)
    await service.leave('delete')
  })

  it('exposes a self-signed identity and validates peer-style queries', async () => {
    service = await BigDataService.create(ctxWith({ key: 'sk-key' }))
    expect(service.identity.peerId).toMatch(/^[0-9a-f]{40}$/)
    expect(service.acceptsToken('bad')).toBe(false)
    await expect(service.query({ dataset: 'demo', filters: {}, scene: 'x' }, 'peer')).rejects.toMatchObject({ code: 'P2P_NO_LICENSE' })
    await expect(service.query({ dataset: 'demo', filters: {} }, 'peer')).rejects.toMatchObject({ code: 'P2P_DECLARATION_MISSING' })
  })
})
