import { describe, expect, it } from 'vitest'
import {
  ProtocolClient,
  normalizeManifest,
  normalizeRegistry,
} from '../src/p2p/protocol-client.ts'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

function client(fetchImpl: typeof fetch, extra: { token?: string; key?: string } = {}): ProtocolClient {
  return new ProtocolClient({
    baseUrl: () => 'http://origin.test',
    token: () => extra.token ?? 'T',
    platformKey: () => extra.key ?? '',
    originPubkey: () => '',
    fetchImpl,
    timeoutMs: 1000,
  })
}

describe('protocol normalization edges', () => {
  it('fills dataset defaults and maps every p2p status', () => {
    const snapshot = normalizeRegistry({
      registry_version: 1,
      datasets: {
        a: {
          columns: [{ key: 'n', type: 'number' }, { key: 'd', type: 'date' }, { key: 'x' }, {}],
          filter_fields: [{ key: 'c', value_type: 'number' }, { key: 'e', value_type: 'date' }, {}],
          p2p_status: 'deprecating',
        },
        b: { p2p_status: 'unregistered' },
        c: { p2p_status: 'removed' },
        d: { p2p_status: 'weird', columns: 'not-array', filter_fields: null },
      },
    })
    const byKey = Object.fromEntries(snapshot.datasets.map(dataset => [dataset.dataset, dataset]))
    expect(byKey.a?.schema_version).toBe('1')
    expect(byKey.a?.label).toBe('a')
    expect(byKey.a?.value_language).toBe('zh')
    expect(byKey.a?.columns.map(column => column.type)).toEqual(['number', 'date', 'text'])
    expect(byKey.a?.columns[2]?.label).toBe('x')
    expect(byKey.a?.filter_fields.map(field => field.value_type)).toEqual(['number', 'date'])
    expect(byKey.a?.p2p_status).toBe('deprecating')
    expect(byKey.b?.p2p_status).toBe('unregistered')
    expect(byKey.c?.p2p_status).toBe('removed')
    expect(byKey.d?.p2p_status).toBe('active')
    expect(byKey.d?.columns).toEqual([])
    expect(byKey.d?.filter_fields).toEqual([])
  })

  it('normalizes shard fallbacks and drops invalid entries', () => {
    const manifest = normalizeManifest({
      manifest_version: 2,
      shards: [
        { shard_id: 'bad-id' },
        {
          shard_id: 'ds/city/ab12/r5',
          dim: { key: 'city', value: '广州' },
          revision: 5,
          pieces: ['AA', 'BB'],
          status: 'superseded',
          replaced_by: ['x'],
          lineage: { parent: 'ds/city/ab12/r4' },
          created_at: 't',
        },
        {
          shard_id: 'ds/city/cd34/r9',
          dataset: 'explicit',
          dim: {},
          schema_version: '2',
          pieces: 'bad',
        },
      ],
      deltas: [{ delta_id: '' }, { delta_id: 'd/1', seq: 1, sha256: 'FF' }],
      watermarks: { ds: { delta_seq: 1 } },
      signature: 's',
      key_id: 'k',
    }, 'hint', '')
    expect(manifest.shards).toHaveLength(2)
    const first = manifest.shards[0]
    expect(first?.dataset).toBe('ds')
    expect(first?.dim_key).toBe('city')
    expect(first?.dim_value).toBe('广州')
    expect(first?.schema_version).toBe('1')
    expect(first?.revision).toBe(5)
    expect(first?.piece_size).toBe(1048576)
    expect(first?.pieces).toEqual(['aa', 'bb'])
    expect(first?.status).toBe('superseded')
    expect(first?.parent_shard_id).toBe('ds/city/ab12/r4')
    expect(first?.replaced_by).toEqual(['x'])
    const second = manifest.shards[1]
    expect(second?.dataset).toBe('explicit')
    expect(second?.dim_key).toBe('city')
    expect(second?.schema_version).toBe('2')
    expect(second?.pieces).toEqual([])
    expect(manifest.deltas).toHaveLength(1)
    expect(manifest.deltas[0]?.sha256).toBe('ff')
    expect(manifest.verified).toBe(false)
  })

  it('normalizes manifests without shards/deltas arrays', () => {
    const manifest = normalizeManifest({}, 'ds', '')
    expect(manifest.shards).toEqual([])
    expect(manifest.deltas).toEqual([])
    expect(manifest.watermarks).toEqual([])
    expect(manifest.signature).toBe('')
    expect(manifest.key_id).toBe('')
  })
})

describe('protocol client error and success paths', () => {
  it('maps network and non-JSON failures', async () => {
    const offline = client((async () => { throw 'down' }))
    await expect(offline.registry()).rejects.toMatchObject({ code: 'P2P_UPSTREAM_UNAVAILABLE' })
    const gateway = client((async () => new Response('<html>', { status: 502 })))
    await expect(gateway.registry()).rejects.toMatchObject({ code: 'P2P_UPSTREAM_UNAVAILABLE', retryable: true })
  })

  it('prefers header codes and handles detail variants', async () => {
    const withHeader = client((async () => new Response(JSON.stringify({ detail: { error_message: 'm' } }), {
      status: 404, headers: { 'x-p2p-error': 'P2P_NO_LICENSE' },
    })))
    await expect(withHeader.pieceFrom('http://peer.test', { dataset: 'd', dim_key: 'c', dim_hash: 'h', revision: 1 }, 0)).rejects.toMatchObject({ code: 'P2P_NO_LICENSE' })

    const stringDetail = client((async () => new Response(JSON.stringify({ detail: 'plain' }), { status: 400 })))
    await expect(stringDetail.deltaFrom('http://peer.test', 'd', 1)).rejects.toMatchObject({ code: 'P2P_UPSTREAM_UNAVAILABLE' })

    const notJson = client((async () => new Response('bad', { status: 500 })))
    await expect(notJson.ingest([])).rejects.toMatchObject({ code: 'P2P_UPSTREAM_UNAVAILABLE', retryable: true })
  })


  it('maps envelope errors and empty data', async () => {
    const envelopeError = client((async () => jsonResponse({ status: 'error', error_code: 'P2P_TOKEN_EXPIRED', error_message: 'e' })))
    await expect(envelopeError.registry()).rejects.toMatchObject({ code: 'P2P_TOKEN_EXPIRED' })
    const notOk = client((async () => jsonResponse({ status: 'ok', data: { hi: 1 } }, 503)))
    await expect(notOk.registry()).rejects.toMatchObject({ code: 'P2P_UPSTREAM_UNAVAILABLE' })
    const empty = client((async () => jsonResponse({ status: 'ok' })))
    expect(await empty.pubkey()).toBe('')
  })

  it('keeps local heartbeat payloads structurally complete', () => {
    const c = client((async () => jsonResponse({})))
    c.setWatermarks(() => ({ d: { delta_seq: 2 } }))
    const heartbeat = c.heartbeatLocal({
      body: {
        peer_id: 'p', token: 'T', endpoint: '', holds: [], watermark: {},
        stats: { uptime_s: 0, served_q: 0, sent_bytes: 0, avg_latency_ms: 0 }, revocation_seq: 0,
      },
      registryVersion: 1,
    })
    expect(heartbeat.assign).toEqual([])
    expect(heartbeat.challenge).toBeNull()
    expect(heartbeat.revoked).toBe(false)
    expect(heartbeat.watermarks).toEqual({ d: { delta_seq: 2 } })
  })

  it('covers piece, ingest and delta success shapes', async () => {
    const fetchImpl = (async (url: URL | string) => {
      const target = String(url)
      if (target.includes('/p2p/delta')) return new Response('delta', { headers: { 'x-delta-sha256': 'DEF' } })
      if (target.includes('/p2p/piece')) return new Response('piece', { headers: { 'x-piece-sha256': 'ABC' } })
      return jsonResponse({ status: 'ok', data: { ok: true } })
    }) as typeof fetch
    const c = client(fetchImpl)
    expect((await c.pieceFrom('http://peer.test', { dataset: 'd', dim_key: 'c', dim_hash: 'h', revision: 1 }, 2)).sha256).toBe('abc')
    expect((await c.deltaFrom('http://peer.test', 'd', 1)).sha256).toBe('def')
    // 上报回执体原样返回给发件箱，不再丢弃
    await expect(c.ingest([])).resolves.toEqual({ ok: true })
  })

  it('queries the official channel and rejects its error envelope', async () => {
    const ok = client((async () => jsonResponse({ status: 'ok', data: [], total: 0 })), { key: 'K' })
    const result = await ok.queryOfficial({ dataset: 'd', filters: { city: 'x' }, limit: 300, scene: 's' }, '')
    expect(result.dataset).toBe('d')
    expect(result.data).toEqual([])

    const failure = client((async () => jsonResponse({ status: 'error', error_code: 'X', error_message: 'bad' }, 500)), { key: 'K' })
    await expect(failure.queryOfficial({ dataset: 'd', filters: {}, limit: 1, scene: 's' }, '/api/d/query')).rejects.toMatchObject({ code: 'P2P_UPSTREAM_UNAVAILABLE' })

    const offline = client((async () => { throw new Error('down') }), { key: 'K' })
    await expect(offline.queryOfficial({ dataset: 'd', filters: {}, limit: 1, scene: 's' }, '')).rejects.toMatchObject({ code: 'P2P_UPSTREAM_UNAVAILABLE' })

    const notJson = client((async () => new Response('x', { status: 502 })), { key: 'K' })
    await expect(notJson.queryOfficial({ dataset: 'd', filters: {}, limit: 1, scene: 's' }, '')).rejects.toMatchObject({ code: 'P2P_UPSTREAM_UNAVAILABLE', retryable: true })
  })
})
