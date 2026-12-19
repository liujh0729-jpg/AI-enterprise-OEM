import { generateKeyPairSync } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NodeIdentity } from '../../src/p2p/identity.ts'
import { LanDiscovery, parseAnnouncement, signAnnouncement } from '../../src/p2p/lan-discovery.ts'

function makeIdentity(): NodeIdentity {
  const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  return NodeIdentity.fromPrivateKey(pem)
}

const identity = makeIdentity()
const TTL = 60_000

function packet(endpoint: string, at = Date.now()): Buffer {
  return Buffer.from(JSON.stringify(signAnnouncement(identity, endpoint, at)))
}

afterEach(() => {
  vi.useRealTimers()
})

describe('lan announcement', () => {
  it('accepts a signed announcement on an allowed endpoint', () => {
    const parsed = parseAnnouncement(packet('http://192.168.1.10:47000'), TTL)
    expect(parsed?.peerId).toBe(identity.peerId)
    expect(parsed?.endpoint).toBe('http://192.168.1.10:47000')
  })

  it('rejects replayed or stale announcements', () => {
    const at = Date.now()
    expect(parseAnnouncement(packet('http://192.168.1.10:47000', at), TTL, at + TTL + 1)).toBeNull()
    expect(parseAnnouncement(packet('http://192.168.1.10:47000', at), TTL, at - TTL - 1)).toBeNull()
  })

  it('rejects an endpoint outside the address allowlist even when correctly signed', () => {
    // 链路本地（云元数据）与 multicast 地址：签名合法也不能进路由表
    expect(parseAnnouncement(packet('http://169.254.169.254:80'), TTL)).toBeNull()
    expect(parseAnnouncement(packet('http://224.0.0.1:80'), TTL)).toBeNull()
    expect(parseAnnouncement(packet('http://192.168.1.10:47000'), TTL)).not.toBeNull()
  })
})

describe('lan discovery dedupe', () => {
  it('prunes out-of-window seen entries so a re-announce is delivered again', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const peers: string[] = []
    // 只驱动收包路径：不发广播，也不绑定端口
    const lan = new LanDiscovery({
      port: 0,
      endpoint: () => 'http://192.168.1.10:47000',
      identity: () => identity,
      onPeer: (peer) => peers.push(peer.endpoint),
      ttlMs: 1000,
      announceMs: 1000,
    })
    const receive = (message: Buffer): void => (lan as unknown as { receive: (m: Buffer) => void }).receive(message)

    receive(packet('http://192.168.1.10:47000'))
    receive(packet('http://192.168.1.10:47000'))
    expect(peers).toHaveLength(1)

    // 时效窗滑过后，旧去重条目必须被清掉，否则该地址永远不再被上报
    vi.setSystemTime(1_000_000 + 900)
    receive(packet('http://192.168.2.20:47000'))
    vi.setSystemTime(1_000_000 + 1_900)
    receive(packet('http://192.168.1.10:47000'))
    expect(peers).toEqual(['http://192.168.1.10:47000', 'http://192.168.2.20:47000', 'http://192.168.1.10:47000'])

    lan.stop()
    expect((lan as unknown as { seen: Map<string, number> }).seen.size).toBe(0)
  })
})
