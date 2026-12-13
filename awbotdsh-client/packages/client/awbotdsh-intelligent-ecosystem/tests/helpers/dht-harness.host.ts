import { generateKeyPairSync } from 'node:crypto'
import { DhtNode } from '../../src/p2p/dht.ts'
import { NodeIdentity } from '../../src/p2p/identity.ts'
import { recordKeyOf, signRecord, type SignedRecord } from '../../src/p2p/record-store.ts'

export interface HarnessOptions {
  rpc?: (endpoint: string, method: string, body: unknown) => Promise<unknown>
  endpoint?: string
  privateKeyPem?: string
}

/** 每个测试一个独立节点；默认无网络（rpc 直接失败），需要联网时注入 rpc。 */
export function makeIdentity(privateKeyPem?: string): NodeIdentity {
  const pem = privateKeyPem ?? generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  return NodeIdentity.fromPrivateKey(pem)
}

export function makeDht(options: HarnessOptions = {}): DhtNode {
  return new DhtNode({
    identity: makeIdentity(options.privateKeyPem),
    endpoint: () => options.endpoint ?? 'http://127.0.0.1:9',
    rpc: options.rpc ?? (async () => { throw new Error('offline') }),
    bootstrap: [],
  })
}

/** 把一份目录/清单载荷作为签名记录放进节点本地表，模拟“DHT 里已有记录”。 */
export function seedRecord(node: DhtNode, kind: SignedRecord['kind'], dataset: string, version: number, payload: Record<string, unknown>): SignedRecord {
  const record = signRecord(node.identity, {
    recordKey: recordKeyOf(kind, dataset),
    kind,
    dataset,
    version,
    payload,
    expiresAt: Date.now() + 60 * 60_000,
  })
  node.records.put(record)
  return record
}

/**
 * 把记录镜像进另一个节点（只复制数据，不复制身份）。
 * 用于“发布者 DHT 子节点”与“查询方节点”共用一个监听端口的测试场景。
 */
export function mirrorRecords(source: DhtNode, target: DhtNode): void {
  for (const record of source.records.list()) target.records.put(structuredClone(record))
}
