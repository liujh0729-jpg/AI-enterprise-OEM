import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { P2PError } from '../src/bigdata/errors.ts'
import { ProtocolClient } from '../src/p2p/protocol-client.ts'
import { canonicalJson } from '../src/p2p/crypto.ts'
import { RegistryCache } from '../src/bigdata/registry.ts'
import type { ManifestSnapshot } from '../src/bigdata/types.ts'
import { recordKeyOf, signRecord } from '../src/p2p/record-store.ts'
import { makeDht, makeIdentity, seedRecord } from './helpers/dht-harness.host.ts'

interface Captured {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

function capture(payload: unknown, options: { status?: number; captured: Captured[] }): typeof fetch {
  return (async (url: URL | string, init?: RequestInit) => {
    options.captured.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === 'string' ? init.body : '',
    })
    return new Response(JSON.stringify(payload), { status: options.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

let root = ''
async function tempRoot(): Promise<string> {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-origin-'))
  return root
}
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
  root = ''
})

describe('origin protocol compatibility', () => {
  it('builds local heartbeat responses with nested watermarks and self-signed token', () => {
    const client = new ProtocolClient({
      baseUrl: () => 'http://origin.test',
      token: () => 'T',
      originPubkey: () => '',
      sign: () => 'sig',
    })
    client.setWatermarks(() => ({ kol: { delta_seq: 7 } }))
    const result = client.heartbeatLocal({
      body: {
        peer_id: 'p1', token: 'T', endpoint: '', holds: [], watermark: {},
        stats: { uptime_s: 0, served_q: 0, sent_bytes: 0, avg_latency_ms: 0 }, revocation_seq: 5,
      },
      registryVersion: 3,
      assignments: [{ shard_id: 'kol/channel/a/r1', revision: 1, action: 'seed' }],
      challenge: { shard_id: 'kol/channel/a/r1', piece_index: 2, nonce: 'n1' },
    })
    expect(result.watermarks.kol?.delta_seq).toBe(7)
    expect(result.assign).toHaveLength(1)
    expect(result.challenge).toEqual({ shard_id: 'kol/channel/a/r1', piece_index: 2, nonce: 'n1' })
    expect(result.revoked).toBe(false)
    expect(result.token.split('.')).toHaveLength(3)
    expect(result.token.endsWith('.sig')).toBe(true)
  })

  it('registers a local identity without any network call', () => {
    let calls = 0
    const client = new ProtocolClient({
      baseUrl: () => 'http://origin.test',
      token: () => '',
      originPubkey: () => '',
      fetchImpl: (async () => { calls += 1; return new Response('{}') }),
    })
    const result = client.registerLocal({ peerId: 'a'.repeat(40), publicKey: 'k' })
    expect(result.peer_id).toBe('a'.repeat(40))
    expect(result.token.split('.')[1]).toBeTruthy()
    expect(calls).toBe(0)
  })

  it('turns FastAPI detail envelopes into protocol errors', async () => {
    const client = new ProtocolClient({
      baseUrl: () => 'http://origin.test',
      token: () => 'T',
      originPubkey: () => '',
      fetchImpl: (async () => new Response(JSON.stringify({
        detail: { status: 'error', error_code: 'P2P_SHARD_UNKNOWN', error_message: '未知分片' },
      }), { status: 404 })),
    })
    await expect(client.pieceFrom('http://peer.test', { dataset: 'kol', dim_key: 'channel', dim_hash: 'a', revision: 1 }, 0)).rejects.toMatchObject({ code: 'P2P_SHARD_UNKNOWN' })
  })

  it('flattens official query bodies and parses the flat envelope', async () => {
    const captured: Captured[] = []
    const client = new ProtocolClient({
      baseUrl: () => 'http://origin.test',
      token: () => 'T',
      platformKey: () => 'K',
      originPubkey: () => '',
      fetchImpl: capture({ status: 'ok', data: [{ id: 1 }], total: 1, total_capped: false, served_by: 'origin', data_version: { delta_seq: 2 } }, { captured }),
    })
    const result = await client.queryOfficial({ dataset: 'kol', filters: { channel: 'MCN' }, limit: 3, scene: 'x' }, '')
    const body: unknown = JSON.parse(captured[0]?.body ?? '{}')
    expect(body).toEqual({ channel: 'MCN', page: 1, page_size: 3, limit: 3 })
    expect(captured[0]?.headers.authorization).toBe('Bearer K')
    expect(captured[0]?.url).toContain('/api/kol/query')
    expect(result.data[0]?.id).toBe(1)
    expect(result.total).toBe(1)
  })

  it('keeps the dataset catalog when the DHT has no newer registry record', async () => {
    const dir = await tempRoot()
    const dht = makeDht()
    seedRecord(dht, 'registry', 'all', 3, { registry_version: 3, datasets: { kol: { label: 'kol' } }, removed: [] })
    const registry = new RegistryCache(dht, () => dht.info().publicKey, { registry: join(dir, 'registry.json'), manifests: join(dir, 'manifest.json') })
    await registry.refresh(true)
    dht.records.prune(0)
    const again = await registry.refresh(true)
    expect(again.datasets).toHaveLength(1)
  })

  it('merges incremental manifests without dropping unchanged shards', async () => {
    const dir = await tempRoot()
    const manifestOf = (version: number, shardId: string, verified = true): ManifestSnapshot => ({
      dataset: 'kol', manifest_version: version,
      shards: [{
        shard_id: shardId, dataset: 'kol', dim_key: 'channel', dim_value: 'MCN', dim_hash: shardId.split('/')[2] ?? 'x',
        schema_version: '1.0', revision: 1, rows: 1, bytes: 1, sqlite_sha256: '', piece_size: 1, merkle_root: '',
        pieces: [], parent_shard_id: '', replaced_by: [], status: 'active', created_at: '',
      }],
      deltas: [], watermarks: [{ dataset: 'kol', delta_seq: 1, last_base_revision: 1 }],
      removed_shards: [], owner_node: '', owner_endpoint: '',
      signature: 's', key_id: 'k', canonical: '', verified, fetched_at: new Date().toISOString(), raw: {},
    })
    let now = Date.now()
    const dht = makeDht()
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const der = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
    const pubkey = der.subarray(der.length - 32).toString('base64')
    const publish = (version: number, shardId: string): void => {
      const { signature: _signature, key_id: _keyId, ...signed } = manifestOf(version, shardId)
      const signature = sign(null, Buffer.from(canonicalJson(signed)), privateKey).toString('base64')
      dht.records.put(signRecord(dht.identity, {
        recordKey: recordKeyOf('manifest', 'kol'), kind: 'manifest', dataset: 'kol', version,
        payload: { ...signed, signature, key_id: 'k' }, expiresAt: Date.now() + 60 * 60_000,
      }))
    }
    publish(18, 'kol/channel/aaaa/r1')
    const registry = new RegistryCache(dht, () => pubkey, { registry: join(dir, 'registry.json'), manifests: join(dir, 'manifest.json') }, () => now)
    const first = await registry.manifest('kol', true)
    expect(first.shards).toHaveLength(1)
    now += 6 * 60_000
    publish(21, 'kol/channel/bbbb/r1')
    const merged = await registry.manifest('kol')
    expect(merged.shards.map(shard => shard.shard_id).sort()).toEqual(['kol/channel/aaaa/r1', 'kol/channel/bbbb/r1'])
    expect(merged.manifest_version).toBe(21)
  })

  it('does not merge unverified manifests into the cache', async () => {
    const dir = await tempRoot()
    const dht = makeDht()
    dht.records.put(signRecord(dht.identity, {
      recordKey: recordKeyOf('manifest', 'kol'), kind: 'manifest', dataset: 'kol', version: 1,
      payload: { manifest_version: 1, shards: [] }, expiresAt: Date.now() + 60 * 60_000,
    }))
    // 公钥不是发布者的：验签失败，清单不得进缓存
    const registry = new RegistryCache(dht, () => makeIdentity().publicKeyBase64, { registry: join(dir, 'registry.json'), manifests: join(dir, 'manifest.json') })
    const result = await registry.manifest('kol', true)
    expect(result.verified).toBe(false)
    expect(registry.manifestSnapshot('kol')?.verified).toBe(false)
  })

  it('verifies publisher-signed manifests with the published public key', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const der = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
    const pubkey = der.subarray(der.length - 32).toString('base64')
    const payload = {
      manifest_version: 21, since_version: 0, deltas: [],
      shards: [{
        shard_id: 'kol/channel/d5463fc8/r1', dataset: 'kol', dim: { key: 'channel', value: 'MCN' },
        schema_version: '1.0', revision: 1, rows: 2061, bytes: 675840,
        sqlite_sha256: createHash('sha256').update('x').digest('hex'), piece_size: 1048576,
        merkle_root: createHash('sha256').update('x').digest('hex'),
        pieces: [createHash('sha256').update('x').digest('hex')],
        lineage: { parent: null }, status: 'active', replaced_by: [], created_at: '2026-12-03T19:28:51',
      }],
      watermarks: { kol: { delta_seq: 0, last_base_revision: 1 } },
    }
    const signature = sign(null, Buffer.from(canonicalJson(payload)), privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64')
    const dir = await tempRoot()
    const dht = makeDht()
    dht.records.put(signRecord(dht.identity, {
      recordKey: recordKeyOf('manifest', 'kol'), kind: 'manifest', dataset: 'kol', version: 21,
      payload: { ...payload, signature, key_id: 'k' }, expiresAt: Date.now() + 60 * 60_000,
    }))
    const registry = new RegistryCache(dht, () => pubkey, { registry: join(dir, 'registry.json'), manifests: join(dir, 'manifest.json') })
    const manifest = await registry.manifest('kol', true)
    expect(manifest.verified).toBe(true)
    expect(manifest.shards[0]?.dim_value).toBe('MCN')
    expect(() => new P2PError('P2P_QUOTA_EXCEEDED')).not.toThrow()
  })

  it('falls back to the configured origin only when its registry is publisher-signed', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const der = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
    const pubkey = der.subarray(der.length - 32).toString('base64')
    const body = { registry_version: 7, datasets: { demo: { label: '演示', p2p_status: 'active' } }, removed: [] }
    const signed = { ...body, signature: sign(null, Buffer.from(canonicalJson(body)), privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'), key_id: 'k' }
    const fetchImpl = (async () => new Response(JSON.stringify({ status: 'ok', data: signed }))) as typeof fetch
    const dir = await tempRoot()
    const original = globalThis.fetch
    globalThis.fetch = fetchImpl
    try {
      // DHT 无任何记录，才会触发源头回退
      const trusted = new RegistryCache(makeDht(), () => pubkey, { registry: join(dir, 'registry.json'), manifests: join(dir, 'manifest.json') }, Date.now, () => 'http://origin.test', () => 0)
      const snapshot = await trusted.refresh(true)
      expect(snapshot.datasets.map(dataset => dataset.dataset)).toEqual(['demo'])

      const untrusted = new RegistryCache(makeDht(), () => makeIdentity().publicKeyBase64, { registry: join(dir, 'registry2.json'), manifests: join(dir, 'manifest2.json') }, Date.now, () => 'http://origin.test', () => 0)
      expect((await untrusted.refresh(true)).datasets).toEqual([])
    } finally {
      globalThis.fetch = original
    }
  })

  it('discovers the origin key from /p2p/pubkey when none is configured', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const der = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
    const pubkey = der.subarray(der.length - 32).toString('base64')
    const body = { registry_version: 3, datasets: { demo: { label: '演示', p2p_status: 'active' } }, removed: [] }
    const signed = { ...body, signature: sign(null, Buffer.from(canonicalJson(body)), privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'), key_id: 'k' }
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url
      if (url.endsWith('/p2p/pubkey')) return new Response(JSON.stringify({ status: 'ok', data: { public_key: pubkey } }))
      return new Response(JSON.stringify({ status: 'ok', data: signed }))
    })
    const dir = await tempRoot()
    const original = globalThis.fetch
    globalThis.fetch = fetchImpl
    try {
      // 未配置任何公钥：端点自身发现的公钥完成验签
      const discovered = new RegistryCache(makeDht(), () => '', { registry: join(dir, 'registry3.json'), manifests: join(dir, 'manifest3.json') }, Date.now, () => 'http://origin.test', () => 0)
      expect((await discovered.refresh(true)).datasets.map(dataset => dataset.dataset)).toEqual(['demo'])
    } finally {
      globalThis.fetch = original
    }
  })
})
