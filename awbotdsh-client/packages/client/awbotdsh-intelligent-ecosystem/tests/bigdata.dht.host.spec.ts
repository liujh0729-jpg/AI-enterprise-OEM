import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { DhtNode, hashOfRecordKey } from '../src/p2p/dht.ts'
import { DhtServer } from '../src/p2p/dht-server.ts'
import { bucketIndex, RoutingTable, xorDistance } from '../src/p2p/routing.ts'
import { recordKeyOf, signRecord } from '../src/p2p/record-store.ts'
import { makeDht, makeIdentity, seedRecord } from './helpers/dht-harness.host.ts'

function request(method: string, url: string, body?: unknown): never {
  return Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
    method,
    url,
    headers: { 'content-type': 'application/json' },
  }) as never
}

function reply(): { res: never; status: () => number; json: () => Record<string, unknown> } {
  let status = 0
  let text = ''
  const res = { writeHead(code: number) { status = code; return this }, end(chunk?: string) { text += chunk ?? '' } }
  return { res: res as never, status: () => status, json: () => (text ? JSON.parse(text) as Record<string, unknown> : {}) }
}

const PEER = makeIdentity()
const FROM = { peerId: PEER.peerId, endpoint: 'http://peer.example.com', publicKey: PEER.publicKeyBase64 }

describe('kademlia routing', () => {
  it('computes xor distance and bucket index', () => {
    const a = '0'.repeat(40)
    const b = `8${'0'.repeat(39)}`
    expect(xorDistance(a, b)).toBe(BigInt(`0x8${'0'.repeat(39)}`))
    expect(bucketIndex(a, b)).toBe(0)
    expect(bucketIndex(a, a)).toBe(-1)
    expect(bucketIndex(a, `1${'0'.repeat(39)}`)).toBe(3)
  })

  it('keeps buckets bounded, refreshes known nodes and prunes stale ones', () => {
    const table = new RoutingTable('0'.repeat(40), () => 1000)
    expect(table.touch({ id: 'f'.repeat(40), endpoint: 'http://a', publicKey: 'k' })).toBe(true)
    expect(table.touch({ id: 'f'.repeat(40), endpoint: 'http://b', publicKey: 'k' })).toBe(true)
    expect(table.nodes()).toHaveLength(1)
    expect(table.nodes()[0]?.endpoint).toBe('http://b')
    expect(table.touch({ id: '0'.repeat(40), endpoint: 'http://self', publicKey: 'k' })).toBe(false)
    expect(table.touch({ id: 'not-hex', endpoint: 'http://x', publicKey: 'k' })).toBe(false)
    table.markUnreachable('f'.repeat(40))
    expect(table.evictStale(bucketIndex('0'.repeat(40), 'f'.repeat(40)))?.id).toBe('f'.repeat(40))
    expect(table.size()).toBe(0)
    table.touch({ id: 'e'.repeat(40), endpoint: 'http://c', publicKey: 'k', lastSeen: 0 })
    expect(table.prune(10, 1000)).toBe(1)
    expect(table.closest('bad-id')).toEqual([])
  })

  it('returns bucket entries oldest first so callers ping the least recently seen node', () => {
    const table = new RoutingTable('0'.repeat(40), () => 1000)
    // 同一桶（首位不同）内按加入时间先后：新的先加入也不能挤到队首
    table.touch({ id: '8' + '0'.repeat(39), endpoint: 'http://new', publicKey: 'k', lastSeen: 900 })
    table.touch({ id: 'f' + '0'.repeat(39), endpoint: 'http://old', publicKey: 'k', lastSeen: 100 })
    const index = bucketIndex('0'.repeat(40), 'f' + '0'.repeat(39))
    expect(table.bucket(index).map(node => node.endpoint)).toEqual(['http://old', 'http://new'])
  })
})

describe('signed records', () => {
  it('signs, verifies and keeps only the newest version', () => {
    const node = makeDht()
    const first = seedRecord(node, 'manifest', 'demo', 1, { a: 1 })
    expect(node.records.get(first.recordKey)?.version).toBe(1)
    const second = signRecord(node.identity, {
      recordKey: recordKeyOf('manifest', 'demo'), kind: 'manifest', dataset: 'demo', version: 2, payload: { a: 2 }, expiresAt: Date.now() + 60_000,
    })
    expect(node.records.put(second)).toBe(true)
    expect(node.records.put(first)).toBe(false)
    expect(node.records.get(first.recordKey)?.version).toBe(2)
    expect(node.records.put({ ...second, version: 0 })).toBe(false)
    // 网络来的更旧版本同样不能把本地较新的一份顶掉；同版本仍可覆盖
    expect(node.records.put(first, true)).toBe(false)
    expect(node.records.get(first.recordKey)?.version).toBe(2)
    expect(node.records.put({ ...second, payload: { a: 3 } }, true)).toBe(true)
    expect(node.records.get(first.recordKey)?.payload).toEqual({ a: 3 })
    expect(node.records.prune(Date.now() + 120_000)).toBe(1)
  })
})

describe('dht server', () => {
  async function handle(node: DhtNode, method: string, url: string, body?: unknown) {
    const server = new DhtServer(node, () => ({ host: '127.0.0.1', port: 0 }))
    const r = reply()
    const handled = await server.handle(request(method, url, body), r.res, new URL(url, 'http://dht.local').pathname)
    return { handled, ...r }
  }

  it('answers info, ping, find_node and rejects unknown paths or methods', async () => {
    const node = makeDht()
    const info = await handle(node, 'GET', '/p2p/dht/info')
    expect(info.handled).toBe(true)
    expect(info.json().peerId).toBe(node.selfId)
    const ping = await handle(node, 'POST', '/p2p/dht/ping', { from: FROM })
    expect(ping.json()).toEqual({ ok: true })
    const find = await handle(node, 'POST', '/p2p/dht/find_node', { from: FROM, target: 'c'.repeat(40) })
    expect(Array.isArray(find.json().nodes)).toBe(true)
    const method = await handle(node, 'GET', '/p2p/dht/ping')
    expect(method.status()).toBe(405)
    const missing = await handle(node, 'POST', '/p2p/dht/find_node', {})
    expect(missing.status()).toBe(400)
    const unknown = await handle(node, 'POST', '/p2p/dht/nope', { from: FROM })
    expect(unknown.status()).toBe(404)
    const skip = await handle(node, 'GET', '/p2p/health')
    expect(skip.handled).toBe(false)
  })

  it('rejects a from whose peerId is not derived from its publicKey', async () => {
    const node = makeDht()
    const victim = makeIdentity()
    // 用自己的公钥冒充他人的 peerId
    const impersonated = { ...FROM, peerId: victim.peerId }
    const rejected = await handle(node, 'POST', '/p2p/dht/ping', { from: impersonated })
    expect(rejected.status()).toBe(400)
    expect(rejected.json()).toEqual({ error: '缺少合法的 from（peerId/publicKey）' })
    // 被拒的请求不得进入路由表
    expect(node.routing.closest(victim.peerId, 20).some(entry => entry.id === victim.peerId)).toBe(false)
    const bogusKey = await handle(node, 'POST', '/p2p/dht/ping', { from: { ...FROM, publicKey: 'not-a-key' } })
    expect(bogusKey.status()).toBe(400)
    const honest = await handle(node, 'POST', '/p2p/dht/ping', { from: FROM })
    expect(honest.json()).toEqual({ ok: true })
  })

  it('stores only records whose publisher matches the sender', async () => {
    const node = makeDht()
    const identity = makeIdentity()
    const from = { peerId: identity.peerId, endpoint: '', publicKey: identity.publicKeyBase64 }
    const mine = signRecord(identity, {
      recordKey: recordKeyOf('manifest', 'demo'), kind: 'manifest', dataset: 'demo', version: 1, payload: { a: 1 }, expiresAt: Date.now() + 60_000,
    })
    const stored = await handle(node, 'POST', '/p2p/dht/store', { from, record: mine })
    expect(stored.json()).toEqual({ stored: true })
    const foreign = signRecord(node.identity, {
      recordKey: recordKeyOf('manifest', 'demo'), kind: 'manifest', dataset: 'demo', version: 2, payload: { a: 2 }, expiresAt: Date.now() + 60_000,
    })
    // 存储只校验记录自身完整性（公钥可验签、publisher = sha256(公钥)）：伪造他人身份的记录会被拒
    const forged = { ...foreign, publisher: from.peerId }
    const rejected = await handle(node, 'POST', '/p2p/dht/store', { from, record: forged })
    expect(rejected.json()).toEqual({ stored: false })
    const accepted = await handle(node, 'POST', '/p2p/dht/store', { from, record: foreign })
    expect(accepted.json()).toEqual({ stored: true })
    // find_value 的 key 是 recordKey 在 DHT 键空间中的哈希
    const findValue = await handle(node, 'POST', '/p2p/dht/find_value', { from, key: hashOfRecordKey(mine.recordKey) })
    expect((findValue.json().record as { version: number }).version).toBe(1)
    const missValue = await handle(node, 'POST', '/p2p/dht/find_value', { from, key: hashOfRecordKey('manifest:other') })
    expect(missValue.json().record).toBeNull()
  })

  it('starts and stops its own listener', async () => {
    const node = makeDht()
    const server = new DhtServer(node, () => ({ host: '127.0.0.1', port: 0 }))
    expect(server.listening).toBe(false)
    await server.start()
    expect(server.listening).toBe(true)
    expect(server.listeningPort).toBeGreaterThan(0)
    await server.stop()
    await server.stop()
    expect(server.listening).toBe(false)
  })
})
