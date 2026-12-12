import { canonicalJson } from './crypto.ts'
import type { NodeIdentity } from './identity.ts'

/** DHT 记录：键是 sha256(recordKey)，值是发布者签名的不可变信封。 */
export type SignedRecord = {
  recordKey: string
  kind: 'registry' | 'manifest'
  dataset: string
  /** 单调递增版本；同键只接受更高版本。 */
  version: number
  payload: Record<string, unknown>
  publisher: string
  /** 发布者的 Ed25519 公钥（base64 raw 32B）；publisher 必须是它的哈希。 */
  publicKey?: string
  signature: string
  /** 过期时间（毫秒时间戳），过期即从 DHT 移除。 */
  expiresAt: number
}

const MAX_PAYLOAD_BYTES = 256 * 1024
const KINDS = new Set(['registry', 'manifest'])

export function recordKeyOf(kind: SignedRecord['kind'], dataset: string): string {
  return `${kind}:${dataset}`
}

/** 记录正文（不含签名）：签名与验签都覆盖这个规范化对象。 */
export function signedBody(record: Omit<SignedRecord, 'signature'>): Record<string, unknown> {
  return {
    recordKey: record.recordKey,
    kind: record.kind,
    dataset: record.dataset,
    version: record.version,
    payload: record.payload,
    publisher: record.publisher,
    expiresAt: record.expiresAt,
  }
}

export function signRecord(identity: NodeIdentity, input: Omit<SignedRecord, 'publisher' | 'signature' | 'publicKey'>): SignedRecord {
  const body = signedBody({ ...input, publisher: identity.peerId })
  // 公钥随记录发出：接收方据此验签并核对 publisher = sha256(公钥)
  return { ...input, publisher: identity.peerId, publicKey: identity.publicKeyBase64, signature: identity.sign(canonicalJson(body)) }
}

/** 结构校验 + 签名校验；任何一项不满足都拒收，绝不放行未验签记录。 */
export function verifyRecord(
  record: unknown,
  verify: (message: string, signature: string, publicKey: string) => boolean,
  publicKey: string,
): record is SignedRecord {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false
  const row = record as Record<string, unknown>
  if (typeof row.recordKey !== 'string' || typeof row.dataset !== 'string') return false
  if (!KINDS.has(String(row.kind))) return false
  if (!Number.isInteger(row.version) || (row.version as number) < 1) return false
  if (typeof row.publisher !== 'string' || typeof row.signature !== 'string') return false
  if (typeof row.expiresAt !== 'number' || row.expiresAt <= Date.now()) return false
  if (row.payload && JSON.stringify(row.payload).length > MAX_PAYLOAD_BYTES) return false
  if (!row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) return false
  if (row.recordKey !== recordKeyOf(row.kind as SignedRecord['kind'], row.dataset)) return false
  const body = signedBody(row as Omit<SignedRecord, 'signature'>)
  return verify(canonicalJson(body), row.signature, publicKey)
}

/** 内存记录表：每个发布者只保存其验签通过的最高版本，供 DHT 应答与本地查询使用。 */
export class RecordStore {
  private readonly records = new Map<string, SignedRecord>()

  /** 不指定发布者时返回版本最高的一份；多母机下同一键可有多份。 */
  get(recordKey: string, publisher = ''): SignedRecord | null {
    const now = Date.now()
    for (const [key, record] of this.records) {
      if (record.expiresAt <= now) this.records.delete(key)
    }
    return [...this.records.values()]
      .filter(record => record.recordKey === recordKey && (!publisher || record.publisher === publisher))
      .sort((a, b) => b.version - a.version)[0] ?? null
  }

  /** 同一键的全部记录（每个发布者一份）。 */
  all(recordKey: string): SignedRecord[] {
    this.get(recordKey)
    return [...this.records.values()].filter(record => record.recordKey === recordKey)
  }

  /**
   * 同一发布者的同键记录只接受更高版本；重复版本忽略。
   * `fromNetwork` 时同版本也覆盖：发布者的版本号不一定随每次内容变化递增，
   * 本地缓存若坚持旧版本就会永远落后于发布者。返回是否被接受。
   */
  put(record: SignedRecord, fromNetwork = false): boolean {
    const existing = this.get(record.recordKey, record.publisher)
    if (!fromNetwork && existing && existing.version >= record.version) return false
    // 内部键含发布者：多母机各存各的，互不覆盖
    this.records.set(`${record.recordKey}\u0000${record.publisher}`, structuredClone(record))
    return true
  }

  list(kind?: SignedRecord['kind']): SignedRecord[] {
    const now = Date.now()
    for (const [key, record] of this.records) {
      if (record.expiresAt <= now) this.records.delete(key)
    }
    return [...this.records.values()].filter(record => !kind || record.kind === kind)
  }

  prune(now = Date.now()): number {
    let removed = 0
    for (const [key, record] of this.records) {
      if (record.expiresAt <= now) {
        this.records.delete(key)
        removed += 1
      }
    }
    return removed
  }
}
