import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IngestQueue } from '../src/bigdata/ingest.ts'
import { P2PError } from '../src/bigdata/errors.ts'
import { RegistryCache } from '../src/bigdata/registry.ts'
import { SyncLoop } from '../src/bigdata/sync.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { defaultBigdataSettings, type BigdataSettings } from '../src/bigdata/settings.ts'
import { registerBigdataRoutes } from '../src/bigdata/routes.ts'
import { LicenseGate } from '../src/bigdata/license.ts'
import { makeDht, makeIdentity, seedRecord } from './helpers/dht-harness.host.ts'
import { canonicalJson } from '../src/p2p/crypto.ts'

let home = ''
let state: BigdataState
let store: ShardStore
let settings: BigdataSettings

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-edges2-'))
  process.env.DSH_HOME = home
  settings = { ...defaultBigdataSettings(), enabled: true, originPubkey: 'k' }
  state = await BigdataState.open(join(home, 'state.db'))
  store = await ShardStore.create(state, join(home, 'shards'), 8 * 1024 * 1024)
})
afterEach(async () => {
  store.close()
  state.close()
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

function reply(): { res: never; status: () => number; text: () => string } {
  let status = 0
  let text = ''
  const res = { writeHead(code: number) { status = code; return this }, end(chunk?: string) { text += chunk ?? '' } }
  return { res: res as never, status: () => status, text: () => text }
}

function request(method: string, url: string, body?: string, headers: Record<string, string> = {}): never {
  return Object.assign(Readable.from(body === undefined ? [] : [body]), { method, url, headers }) as never
}

describe('ingest validation edges', () => {
  function queue(): IngestQueue {
    return new IngestQueue({
      state,
      client: { ingest: async () => undefined } as never,
      license: { evaluate: () => ({ network_allowed: false, token_scopes: [] }) } as never,
      contributeBack: () => true,
    })
  }

  it('rejects every declaration defect with the protocol code', () => {
    const q = queue()
    const base = {
      dataset: 'd',
      payload: { a: 1 },
      provenance: { source_type: 'public_web', collection_method: 'x', source_urls: [], legal_confirm: true, declared_at: 0 },
    }
    expect(() => q.enqueue({ ...base, payload: [] as never })).toThrow(/payload/)
    expect(() => q.enqueue({ ...base, provenance: { ...base.provenance, collection_method: ' ' } })).toThrow(/collection_method/)
    expect(() => q.enqueue({ ...base, provenance: { ...base.provenance, source_urls: ['ftp://x'] } })).toThrow(/http/)
    expect(() => q.enqueue({ ...base, provenance: { ...base.provenance, declared_at: 'soon' } })).not.toThrow()
    expect(() => q.get(9999)).toThrow(/不存在/)
    expect(q.list('sent')).toEqual([])
    expect(q.stats()).toEqual({ queued: 1, sent: 0, failed: 0, total: 1 })
  })

  it('skips uploads when the network gate is closed', async () => {
    const q = queue()
    q.enqueue({
      dataset: 'd', payload: { a: 1 },
      provenance: { source_type: 'public_web', collection_method: 'x', source_urls: [], legal_confirm: true },
    })
    expect(await q.flush()).toEqual({ sent: 0, failed: 0, skipped: true })
  })
})

describe('registry cache edges', () => {
  it('recovers from corrupt caches and merges incremental removals', async () => {
    await writeFile(join(home, 'r.json'), '{bad')
    await writeFile(join(home, 'm.json'), '{bad')
    let now = Date.now()
    const dht = makeDht()
    seedRecord(dht, 'registry', 'all', 5, { registry_version: 5, datasets: { a: { label: 'a' }, b: { label: 'b' } }, removed: [] })
    const cache = new RegistryCache(dht, () => dht.info().publicKey, { registry: join(home, 'r.json'), manifests: join(home, 'm.json') }, () => now)
    await cache.load()
    await cache.refresh(true)
    seedRecord(dht, 'registry', 'all', 6, { registry_version: 6, datasets: { c: { label: 'c' } }, removed: ['b'] })
    now += 31 * 60_000
    const merged = await cache.refresh()
    expect(merged.datasets.map(dataset => dataset.dataset).sort()).toEqual(['a', 'c'])
    expect(cache.dataset('missing')).toBeNull()
    expect(cache.manifestSnapshot('missing')).toBeNull()
    expect(cache.coerceFilter({ filter_fields: [{ key: 'n', label: 'n', value_type: 'number' }] } as never, 'n', '42')).toBe(42)
    expect(cache.coerceFilter({ filter_fields: [{ key: 'n', label: 'n', value_type: 'number' }] } as never, 'n', 'x')).toBeNull()
    expect(cache.coerceFilter({ filter_fields: [{ key: 't', label: 't', value_type: 'text' }] } as never, 't', ' v ')).toBe('v')
    expect(cache.coerceFilter({ filter_fields: [] } as never, 't', 'v')).toBeNull()
  })
})

describe('sync loop edges', () => {
  function makeSync(clients: Record<string, unknown>, extra: Partial<ConstructorParameters<typeof SyncLoop>[0]> = {}): SyncLoop {
    const license = new LicenseGate(state, store, () => settings)
    return new SyncLoop({
      state, store, license,
      registry: {
        refresh: async () => ({ registry_version: 1, datasets: [], removed: [], unchanged: false, fetched_at: '' }),
        snapshot: () => ({ datasets: [] }),
        manifest: async () => { throw new Error('no') },
        manifestSnapshot: () => null,
      } as never,
      downloader: {
        enqueue: () => true,
        runOnce: async () => ({ downloaded: [], failed: [], skipped: [] }),
        downloadDelta: async () => false,
        dueDeltaFailures: () => [],
      } as never,
      dht: { bootstrap: async () => 0, routing: { size: () => 0 }, store: async () => 0, selfId: 'a'.repeat(40), info: () => ({ peerId: 'a'.repeat(40), endpoint: '', publicKey: 'k' }) } as never,
      client: clients as never,
      settings: () => settings,
      readPeerKey: async () => '',
      writePeerKey: async () => undefined,
      publisherPubkey: () => settings.originPubkey,
      ...extra,
    })
  }

  it('self-registers with a signed identity and skips when disabled', async () => {
    const sync = makeSync({
      registerLocal: () => ({ peer_id: 'p', peer_key: 'k', token: 't', expires_at: '' }),
      heartbeatLocal: () => ({ registry_version: 1, watermarks: {}, revocations: [], revocation_seq: 0, assign: [], token: '', expires_at: '', revoked: false, challenge: null, challenge_required: false }),
    })
    const report = await sync.tick()
    expect(report.error).toBe('')
    expect(report.registered).toBe(true)
    expect(state.licenseValue('peer_id')).toBe('p')
    settings.enabled = false
    expect((await sync.tick()).registered).toBe(false)
  }, 20_000)

  it('throttles heartbeats by heartbeatMs', async () => {
    settings.heartbeatMs = 60_000
    let heartbeats = 0
    state.setLicense('peer_id', 'p')
    const sync = makeSync({
      heartbeatLocal: () => { heartbeats += 1; return { registry_version: 1, watermarks: {}, revocations: [], revocation_seq: 0, assign: [], token: '', expires_at: '', revoked: false, challenge: null, challenge_required: false } },
    })
    await sync.tick()
    await sync.tick()
    expect(heartbeats).toBe(1)
  })

  it('keeps the local identity when the heartbeat renews the token', async () => {
    state.setLicense('peer_id', 'p')
    state.setLicense('token', 't')
    const sync = makeSync({
      heartbeatLocal: () => ({ registry_version: 1, watermarks: { d: { delta_seq: 1 } }, revocations: [], revocation_seq: 0, assign: [], token: 'new', expires_at: '', revoked: false, challenge: null, challenge_required: false }),
    })
    const report = await sync.tick()
    expect(report.heartbeat).toBe(true)
    expect(state.licenseValue('token')).toBe('new')
  })
})

describe('routes edges', () => {
  function routes(service: unknown): WebRoute[] {
    const ctx = new Context()
    Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
    const captured: WebRoute[] = []
    ctx.provide('webServer', { register(route: WebRoute) { captured.push(route); return () => {} } } as never)
    registerBigdataRoutes(ctx, service as never)
    return captured
  }

  it('returns structured errors for malformed bodies', async () => {
    const service = {
      status: () => ({}), datasets: () => ({}), shardStatus: () => ({}), networkStats: () => ({}),
      inbox: () => ({ rows: [] }), settings: () => ({}), traces: async () => [],
      updateSettings: async () => ({}), join: async () => ({}), leave: async () => ({}),
      query: async (body: { error?: boolean }) => {
        if (body?.error) throw new P2PError('P2P_DECLARATION_MISSING', 'bad')
        throw new Error('boom')
      },
      report: async () => ({}), flushIngest: async () => ({}), syncNow: async () => ({}),
    }
    const captured = routes(service)
    const api = captured.find(route => route.path === '/api/intelligent-work/bigdata')
    if (!api) throw new Error('missing routes')
    const owner = { principal: { kind: 'owner' } } as never

    const invalid = reply()
    await api.handler(request('POST', '/api/intelligent-work/bigdata/query', '{bad'), invalid.res, owner)
    expect(invalid.status()).toBe(400)
    expect(JSON.parse(invalid.text())).toEqual({ error: '请求 JSON 无效' })

    const r = reply()
    await api.handler(request('POST', '/api/intelligent-work/bigdata/query', '{}'), r.res, owner)
    expect(r.status()).toBe(500)
    expect(r.text()).toContain('BIGDATA_ERROR')
  })
})

describe('misc file coverage helpers', () => {
  it('reads existing registry cache files', async () => {
    await writeFile(join(home, 'r.json'), JSON.stringify({ registry_version: 2, datasets: [{ dataset: 'x' }], removed: [], unchanged: false, fetched_at: '' }))
    const cache = new RegistryCache(makeDht(), () => '', { registry: join(home, 'r.json'), manifests: join(home, 'm.json') })
    expect((await cache.load()).datasets).toHaveLength(1)
    expect(await readFile(join(home, 'r.json'), 'utf8')).toContain('x')
  })
})

describe('信任硬化（fail-closed）', () => {
  /** 一份由 publisher 自签的数据集目录记录（母机发布口径：publisher_signature + publisher_key_id）。 */
  function seedSignedRegistry(dht: ReturnType<typeof makeDht>, publisher: ReturnType<typeof makeIdentity>, version = 3): void {
    const body = { registry_version: version, datasets: { kol: { label: 'kol' } }, removed: [] }
    const signature = publisher.sign(canonicalJson(body))
    seedRecord(dht, 'registry', 'all', version, { ...body, publisher_signature: signature, publisher_key_id: publisher.publicKeyBase64 })
  }

  it('未配置公钥时只登记待确认公钥，目录既不可用也不落盘', async () => {
    const publisher = makeIdentity()
    const dht = makeDht()
    seedSignedRegistry(dht, publisher)
    const pending: string[] = []
    const cache = new RegistryCache(
      dht, () => '',
      { registry: join(home, 'r.json'), manifests: join(home, 'm.json') },
      () => Date.now(), () => '', Math.random,
      (keys) => { pending.push(...keys) },
    )
    const snapshot = await cache.refresh(true)
    // 首发布者不自动信任：目录本次不可用
    expect(snapshot.datasets).toEqual([])
    expect(cache.dataset('kol')).toBeNull()
    // 待确认公钥仍然上报，供界面确认后再写入配置
    expect(pending).toEqual([publisher.publicKeyBase64])
    // 没有可信目录就不写目录缓存
    await expect(readFile(join(home, 'r.json'), 'utf8')).rejects.toThrow()
    // 同一进程内再次同步也不会因为「上报过」而自动采信
    expect((await cache.refresh(true)).datasets).toEqual([])
    expect(pending).toEqual([publisher.publicKeyBase64])
  })

  it('配置了正确公钥后同一份目录可以加载并缓存', async () => {
    const publisher = makeIdentity()
    const dht = makeDht()
    seedSignedRegistry(dht, publisher)
    const cache = new RegistryCache(
      dht, () => publisher.publicKeyBase64,
      { registry: join(home, 'r.json'), manifests: join(home, 'm.json') },
    )
    const snapshot = await cache.refresh(true)
    expect(snapshot.datasets.map(dataset => dataset.dataset)).toEqual(['kol'])
    expect(await readFile(join(home, 'r.json'), 'utf8')).toContain('kol')
  })

  it('配置了别的公钥或签名与自报公钥不符时仍然拒绝', async () => {
    const publisher = makeIdentity()
    const dht = makeDht()
    seedSignedRegistry(dht, publisher)
    const other = new RegistryCache(dht, () => makeIdentity().publicKeyBase64, { registry: join(home, 'r1.json'), manifests: join(home, 'm1.json') })
    expect((await other.refresh(true)).datasets).toEqual([])

    // 自报公钥是某个真实的发布者，但正文签名来自另一个私钥：既不能验签，也不该登记待确认
    const impostor = makeIdentity()
    const body = { registry_version: 4, datasets: { kol: { label: 'kol' } }, removed: [] }
    const forged = makeDht()
    seedRecord(forged, 'registry', 'all', 4, {
      ...body,
      publisher_signature: impostor.sign(canonicalJson(body)),
      publisher_key_id: publisher.publicKeyBase64,
    })
    const pending: string[] = []
    const forgedCache = new RegistryCache(
      forged, () => '',
      { registry: join(home, 'r2.json'), manifests: join(home, 'm2.json') },
      () => Date.now(), () => '', Math.random,
      (keys) => { pending.push(...keys) },
    )
    expect((await forgedCache.refresh(true)).datasets).toEqual([])
    expect(pending).toEqual([])
  })
})
