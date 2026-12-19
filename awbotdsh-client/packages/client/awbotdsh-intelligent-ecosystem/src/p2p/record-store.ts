import { canonicalJson } from './crypto.ts'
import type { NodeIdentity } from './identity.ts'

/**
 * DHT 记录：键是 sha256(recordKey)，值是发布者签名的不可变信封。
 * `registry` / `manifest` 属于大数据母机目录；`asset` 是数字资产的分片地址记录，不需要母机；
 * `asset-name` 是资产的分词索引记录（dataset 为分词），同样自签、无母机；
 * `knowledge` 是知识中心的知识包记录（dataset 为知识包 ID），条目正文在 payload 里；
 * `knowledge-name` 是知识包的检索索引记录（dataset 为分词），用于目录与关键词发现。
 *
 * 生态域新增（设计 §5.2）：
 * `world` 是世界/站点目录（dataset 为 worldId）；`world-name` 是世界名称分词索引（dataset 为分词）；`app` 是应用中心条目（dataset 为 appId+版本）；
 * `app-name` 是应用名称分词索引（dataset 为分词）；`room` 是联机房间 rendezvous（dataset 为 roomId）；
 * `invite` 是邀请票据登记（dataset 为 inviteId，可选只放本地，不公开）。
 * 新增 kind 沿用同一签名与 TTL 机制，只在写入/读取前多一层字段与体积校验。
 */
export type RecordKind =
  | 'registry' | 'manifest' | 'asset' | 'asset-name' | 'knowledge' | 'knowledge-name'
  | 'world' | 'world-name' | 'app' | 'app-name' | 'room' | 'invite'

/** 生态域新增的记录种类：字段约束与 32KB 上限只作用于这些 kind。 */
export type EcosystemRecordKind = 'world' | 'world-name' | 'app' | 'app-name' | 'room' | 'invite'

/** 全部合法 kind；验签与写入共用这一份清单。 */
export const RECORD_KINDS: readonly RecordKind[] = [
  'registry', 'manifest', 'asset', 'asset-name', 'knowledge', 'knowledge-name',
  'world', 'world-name', 'app', 'app-name', 'room', 'invite',
]

/** 生态记录上限（设计 §13.2-8、§14.3）：32KB。 */
export const MAX_RECORD_BYTES = 32 * 1024

/**
 * 记录类错误：沿用 `P2PError` 的形态（`code` + `code: detail` 文案），
 * 让桥接层与面板能按码分支，不必解析文案。
 */
export type RecordErrorCode =
  | 'P2P_RECORD_KIND_INVALID'
  | 'P2P_RECORD_FIELD_INVALID'
  | 'P2P_RECORD_TOO_LARGE'

export class RecordError extends Error {
  readonly code: RecordErrorCode

  constructor(code: RecordErrorCode, detail = '') {
    super(`${code}${detail ? `: ${detail}` : ''}`)
    this.name = 'RecordError'
    this.code = code
  }
}

/** DHT 记录：键是 sha256(recordKey)，值是发布者签名的不可变信封。 */
export type SignedRecord = {
  recordKey: string
  kind: RecordKind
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
const KINDS = new Set<RecordKind>(RECORD_KINDS)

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
  if (typeof row.kind !== 'string' || !KINDS.has(row.kind as RecordKind)) return false
  if (!Number.isInteger(row.version) || (row.version as number) < 1) return false
  if (typeof row.publisher !== 'string' || typeof row.signature !== 'string') return false
  if (typeof row.expiresAt !== 'number' || row.expiresAt <= Date.now()) return false
  if (row.payload && JSON.stringify(row.payload).length > MAX_PAYLOAD_BYTES) return false
  if (!row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) return false
  if (row.recordKey !== recordKeyOf(row.kind as SignedRecord['kind'], row.dataset)) return false
  const body = signedBody(row as Omit<SignedRecord, 'signature'>)
  return verify(canonicalJson(body), row.signature, publicKey)
}

type FieldRule = { field: string; ok: (value: unknown) => boolean }

const nonEmptyText = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0
const oneOf = (allowed: readonly string[]) => (value: unknown): boolean => nonEmptyText(value) && allowed.includes(value as string)
const positiveStamp = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value) && value > 0
const tokenList = (value: unknown): boolean => Array.isArray(value)
  && value.length > 0
  && value.length <= 32
  && value.every(item => nonEmptyText(item))

/**
 * 新增 kind 的最小字段约束（设计 §5.2）：只约束存在性与类型，不约束业务取值。
 * 顺序即报错顺序，`validateRecordFields` 返回第一个不满足的 `kind.field`。
 */
const FIELD_RULES: Record<EcosystemRecordKind, readonly FieldRule[]> = {
  world: [
    { field: 'worldId', ok: nonEmptyText },
    { field: 'endpoint', ok: nonEmptyText },
    { field: 'visibility', ok: oneOf(['public', 'unlisted', 'private']) },
  ],
  'world-name': [
    { field: 'worldId', ok: nonEmptyText },
    { field: 'token', ok: nonEmptyText },
    { field: 'name', ok: nonEmptyText },
    { field: 'endpoint', ok: nonEmptyText },
    { field: 'visibility', ok: oneOf(['public', 'unlisted', 'private']) },
  ],
  app: [
    { field: 'appId', ok: nonEmptyText },
    { field: 'version', ok: nonEmptyText },
    { field: 'manifestSha256', ok: nonEmptyText },
    { field: 'runtime', ok: oneOf(['G0', 'G1', 'G2', 'G3']) },
  ],
  'app-name': [
    { field: 'appId', ok: nonEmptyText },
    { field: 'tokens', ok: tokenList },
  ],
  room: [
    { field: 'roomId', ok: nonEmptyText },
    { field: 'appId', ok: nonEmptyText },
    { field: 'versionHash', ok: nonEmptyText },
    { field: 'endpoint', ok: nonEmptyText },
    { field: 'expiresAt', ok: positiveStamp },
  ],
  invite: [
    { field: 'inviteId', ok: nonEmptyText },
    { field: 'roomId', ok: nonEmptyText },
    { field: 'nonce', ok: nonEmptyText },
    { field: 'expiresAt', ok: positiveStamp },
  ],
}

export function isEcosystemKind(kind: string): kind is EcosystemRecordKind {
  return Object.prototype.hasOwnProperty.call(FIELD_RULES, kind)
}

/** 记录字节数：按签名覆盖的完整信封规范化后的 UTF-8 字节计，与线上一份记录同口径。 */
export function recordSizeBytes(record: Record<string, unknown> | SignedRecord): number {
  return Buffer.byteLength(canonicalJson(record), 'utf8')
}

/** 首个不满足字段的说明（`kind.field`）；全部满足或非新增 kind 返回 null。 */
export function validateRecordFields(kind: string, payload: unknown): string | null {
  if (!isEcosystemKind(kind)) return null
  const row = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : null
  for (const rule of FIELD_RULES[kind]) {
    if (!row || !rule.ok(row[rule.field])) return `${kind}.${rule.field}`
  }
  return null
}

/**
 * 写入/读取前的统一校验，不合法即抛 `RecordError`（绝不放行半成品记录）：
 * kind 必须已登记；新增 kind 还要满足最小字段与 32KB 上限。
 * 既有 kind 的体积口径保持不变（验签侧的 256KB 正文上限，知识包正文另按自身上限计），
 * 因此这里不对它们另设 32KB 门槛。
 */
export function assertRecord(record: SignedRecord): void {
  if (!KINDS.has(record.kind)) throw new RecordError('P2P_RECORD_KIND_INVALID', record.kind)
  const invalid = validateRecordFields(record.kind, record.payload)
  if (invalid) throw new RecordError('P2P_RECORD_FIELD_INVALID', invalid)
  if (!isEcosystemKind(record.kind)) return
  const bytes = recordSizeBytes(record)
  if (bytes > MAX_RECORD_BYTES) throw new RecordError('P2P_RECORD_TOO_LARGE', `${bytes}/${MAX_RECORD_BYTES}`)
}

/** 内存记录表：每个发布者只保存其验签通过的最高版本，供 DHT 应答与本地查询使用。 */
export class RecordStore {
  private readonly records = new Map<string, SignedRecord>()

  /** 当前有效记录数（先清理过期记录）。 */
  size (): number {
    this.get('')
    return this.records.size
  }

  /** 单个发布者的有效记录数（先清理过期记录）。 */
  countPublisher (publisher: string): number {
    this.get('')
    let count = 0
    for (const record of this.records.values()) if (record.publisher === publisher) count += 1
    return count
  }

  /** 不指定发布者时返回版本最高的一份；多母机下同一键可有多份。 */
  get(recordKey: string, publisher = ''): SignedRecord | null {
    const now = Date.now()
    for (const [key, record] of this.records) {
      if (record.expiresAt <= now) this.records.delete(key)
    }
    const found = [...this.records.values()]
      .filter(record => record.recordKey === recordKey && (!publisher || record.publisher === publisher))
      .sort((a, b) => b.version - a.version)[0] ?? null
    // 读取前再校验一次：本地表可能被旧版本代码或外部镜像写入过不合规记录
    if (found) assertRecord(found)
    return found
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
    // 写入前校验：不合规的记录抛 RecordError，绝不落进本地表
    assertRecord(record)
    const existing = this.get(record.recordKey, record.publisher)
    // 版本只能前进：网络来的旧版本同样不得覆盖本地较新的一份（同版本仍允许覆盖）
    if (existing && (existing.version > record.version || (!fromNetwork && existing.version === record.version))) return false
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
