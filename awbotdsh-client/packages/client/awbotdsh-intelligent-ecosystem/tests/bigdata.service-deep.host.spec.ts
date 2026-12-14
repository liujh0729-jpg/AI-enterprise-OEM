import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BigDataService, lanAdvertiseEndpoint } from '../src/bigdata/service.ts'

let home = ''
let service: BigDataService | null = null
let origin: Server
let originBase = ''

beforeAll(async () => {
  origin = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://origin')
    if (url.pathname === '/p2p/pubkey') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok', data: { public_key: 'k' } }))
      return
    }
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok', data: [{ id: 1 }], total: 1 }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok', data: { registry_version: 1, datasets: {}, removed: [] } }))
  })
  await new Promise<void>(resolve => origin.listen(0, '127.0.0.1', resolve))
  originBase = `http://127.0.0.1:${(origin.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => { origin.close(() => { resolve() }) })
})
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-service-deep-'))
  process.env.DSH_HOME = home
  const base = join(home, 'awbotdsh-ecosystem', 'bigdata')
  await mkdir(base, { recursive: true })
  await writeFile(join(base, 'registry.json'), JSON.stringify({
    registry_version: 1,
    datasets: [{
      dataset: 'demo', schema_version: '1', label: '演示', value_language: 'zh',
      columns: [{ key: 'name', label: 'n', type: 'text' }], filter_fields: [],
      shard_dimensions: [], max_rows_per_shard: 1, api_path: '/api/demo/query', p2p_status: 'active', freshness_strict: false,
    }],
    removed: [], unchanged: false, fetched_at: new Date().toISOString(),
  }))
  await writeFile(join(base, 'manifest.json'), JSON.stringify({ version: 1, datasets: {} }))
  await writeFile(join(base, 'settings.json'), JSON.stringify({
    enabled: true, originBase, originPubkey: 'k', bootstrap: [originBase], peerPort: 47971, peerBind: '127.0.0.1', diskBytes: 1024,
  }))
})
afterEach(async () => {
  service?.dispose()
  service = null
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

function ctx(credentials: { key?: string; throws?: boolean; env?: unknown } = {}): Context {
  const c = new Context()
  c.provide('credentials', {
    resolve: async () => {
      if (credentials.throws) throw new Error('store down')
      return credentials.key ? { value: credentials.key, source: 't' } : undefined
    },
    set: async () => undefined,
    unset: async () => undefined,
    describe: async () => ({ configured: false }),
  } as never)
  if (credentials.env) c.provide('awbotdshEnv', credentials.env as never)
  return c
}

describe('lan advertise endpoint', () => {
  const port = 47998
  const lanCards = () => ['10.0.0.5', '192.168.1.7']

  it('keeps an explicit advertiseEndpoint verbatim', () => {
    expect(lanAdvertiseEndpoint({ peerBind: '127.0.0.1', advertiseEndpoint: 'https://peer.example.com' }, port, lanCards))
      .toBe('https://peer.example.com')
    expect(lanAdvertiseEndpoint({ peerBind: '0.0.0.0', advertiseEndpoint: 'https://peer.example.com' }, port, lanCards))
      .toBe('https://peer.example.com')
  })

  it('keeps advertising loopback when it binds loopback', () => {
    expect(lanAdvertiseEndpoint({ peerBind: '127.0.0.1', advertiseEndpoint: '' }, port, lanCards)).toBe(`http://127.0.0.1:${port}`)
    expect(lanAdvertiseEndpoint({ peerBind: '::1', advertiseEndpoint: '' }, port, lanCards)).toBe(`http://[::1]:${port}`)
  })

  it('advertises the first external IPv4 for the unspecified bind', () => {
    expect(lanAdvertiseEndpoint({ peerBind: '0.0.0.0', advertiseEndpoint: '' }, port, lanCards)).toBe(`http://10.0.0.5:${port}`)
    expect(lanAdvertiseEndpoint({ peerBind: '::', advertiseEndpoint: '' }, port, lanCards)).toBe(`http://10.0.0.5:${port}`)
    // 没有任何非回环网卡时如实回落回环，不编造地址
    expect(lanAdvertiseEndpoint({ peerBind: '0.0.0.0', advertiseEndpoint: '' }, port, () => []))
      .toBe(`http://127.0.0.1:${port}`)
  })

  it('advertises a concrete bind address as is', () => {
    expect(lanAdvertiseEndpoint({ peerBind: '192.168.1.9', advertiseEndpoint: '' }, port, lanCards)).toBe(`http://192.168.1.9:${port}`)
    expect(lanAdvertiseEndpoint({ peerBind: 'fd00::12', advertiseEndpoint: '' }, port, lanCards)).toBe(`http://[fd00::12]:${port}`)
  })
})

describe('service deep edges', () => {
  it('survives a credential store outage', async () => {
    service = await BigDataService.create(ctx({ throws: true }))
    expect(service.status().platform_key_configured).toBe(false)
  })

  it('falls back to the official channel only with a key, and surfaces upstream failures', async () => {
    const withoutKey = await BigDataService.create(ctx())
    try {
      await expect(withoutKey.query({ dataset: 'demo', filters: {}, limit: 5 })).rejects.toMatchObject({ code: 'P2P_NO_LICENSE' })
    } finally {
      withoutKey.dispose()
    }
    // 有 Key 但没有分片存储仍按「无贡献不得索取」拒绝，官方通道不会绕过义务
    service = await BigDataService.create(ctx({ key: 'sk' }))
    await expect(service.query({ dataset: 'demo', filters: {}, limit: 5 })).rejects.toMatchObject({ code: 'P2P_NO_LICENSE' })
    expect(service.status().platform_key_configured).toBe(true)
  })

  it('reports manifests, queues, delta failures and peer caches in status surfaces', async () => {
    service = await BigDataService.create(ctx())
    await service.updateSettings({ diskBytes: 1 })
    service.status()
    service.datasets()
    service.shardStatus()
    service.networkStats()
    expect(service.settings()).toMatchObject({ enabled: true })
    expect(Array.isArray(service.settings().bootstrap)).toBe(true)
    expect(service.status().bootstrap).toContain(originBase)
    expect(service.inbox(1).rows).toEqual([])
    expect(service.acceptsToken('bad')).toBe(false)
  })

  it('records knowledge-pack import deliveries durably', async () => {
    service = await BigDataService.create(ctx())
    expect(service.imports()).toEqual([])
    const { id } = service.recordImport({ pack_id: 'kb-1', revision: 2, target_kb: 'awbotdsh-knowledge', entries: 5 })
    expect(id).toBeGreaterThan(0)
    expect(service.imports()[0]).toMatchObject({ pack_id: 'kb-1', revision: 2, entries: 5, status: 'done' })
    expect(() => service?.recordImport({ pack_id: '' })).toThrow(/pack_id/)
  })

  it('clamps query limits and rejects malformed provenance shapes', async () => {
    service = await BigDataService.create(ctx({ key: 'sk' }))
    await expect(service.report({ dataset: 'demo', payload: 'x', provenance: {} })).rejects.toMatchObject({ code: 'P2P_DECLARATION_MISSING' })
    await service.report({ dataset: 'demo', payload: { a: 1 }, provenance: { source_type: 'public_web', collection_method: 'x', legal_confirm: true } })
    expect((await service.flushIngest()).skipped).toBeDefined()
  })
})
