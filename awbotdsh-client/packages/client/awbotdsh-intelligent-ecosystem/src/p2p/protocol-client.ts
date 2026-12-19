import { canonicalJson, decodeRawPublicKey, verifyEd25519 } from './crypto.ts'
import { endpointAllowed } from './endpoint.ts'
import { P2PError, toP2PError } from './errors.ts'
import { P2P_LIMITS } from './limits.ts'
import { ORIGIN_PATHS, PROTOCOL_VERSION, deltaPath, piecePath } from './protocol.ts'
import type {
  Envelope,
  IngestEvent,
  ManifestDelta,
  ManifestShard,
  ManifestSnapshot,
  ManifestWatermark,
  PeerAssignment,
  PeerChallenge,
  PeerHeartbeatRequest,
  PeerHeartbeatResponse,
  PeerRegisterResponse,
  QueryRequest,
  QueryResult,
  RegistryColumn,
  RegistryDataset,
  RegistryFilterField,
  RegistrySnapshot,
  P2PColumnKind,
} from './protocol.ts'

export interface ProtocolOptions {
  baseUrl: () => string
  /** 成员令牌（/p2p/* 用）；未入网时为空串。 */
  token: () => string
  /** 平台 Key（官方业务 API 用）；与供需插件共用一个凭据名。 */
  platformKey?: () => string
  originPubkey: () => string
  /** 用本机节点私钥签署自签令牌的签名函数。 */
  sign?: (message: string) => string
  /** 本机节点公钥（base64 raw 32B）：写进令牌 header 的 pk，供接收方验签。 */
  nodePublicKey?: () => string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

/** ingest 的母机回执（accepted/staging/rejected）原样返回给调用方写回执表。 */
interface IngestReceipt {
  accepted?: number
  staging?: number
  rejected?: Array<{ event_id?: string; reason?: string }>
  note?: string | null
}

const SELF_TOKEN_SECONDS = 24 * 3600

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** 分片 id 约定 `dataset/dim_key/dim_hash/r<rev>`；不合法返回空。 */
export function parseShardId(shardId: string): { dataset: string; dimKey: string; dimHash: string; revision: number } | null {
  const parts = shardId.split('/')
  if (parts.length !== 4) return null
  const [dataset, dimKey, dimHash, suffix] = parts
  const revision = /^r(\d+)$/.exec(suffix ?? '')
  if (!dataset || !dimKey || !dimHash || !revision) return null
  return { dataset, dimKey, dimHash, revision: Number(revision[1]) }
}

function statusOf(value: unknown): RegistryDataset['p2p_status'] {
  if (value === 'removed') return 'removed'
  if (value === 'deprecating') return 'deprecating'
  if (value === 'unregistered') return 'unregistered'
  return 'active'
}

function normalizeDataset(key: string, value: unknown): RegistryDataset {
  const row = recordOf(value)
  return {
    dataset: key,
    schema_version: str(row.schema_version) || '1',
    label: str(row.label) || key,
    value_language: str(row.value_language) || 'zh',
    columns: Array.isArray(row.columns)
      ? row.columns.map((column): RegistryColumn => {
        const item = recordOf(column)
        const type: P2PColumnKind = str(item.type) === 'number' ? 'number' : str(item.type) === 'date' ? 'date' : 'text'
        return { key: str(item.key), label: str(item.label) || str(item.key), type }
      }).filter(column => !!column.key)
      : [],
    filter_fields: Array.isArray(row.filter_fields)
      ? row.filter_fields.map((field): RegistryFilterField => {
        const item = recordOf(field)
        const type: P2PColumnKind = str(item.value_type) === 'number' ? 'number' : str(item.value_type) === 'date' ? 'date' : 'text'
        return { key: str(item.key), label: str(item.label) || str(item.key), value_type: type }
      }).filter(field => !!field.key)
      : [],
    shard_dimensions: stringArray(row.shard_dimensions),
    max_rows_per_shard: num(row.max_rows_per_shard, 500000),
    api_path: str(row.api_path),
    p2p_status: statusOf(row.p2p_status),
    freshness_strict: row.freshness_strict === true,
  }
}

export function normalizeRegistry(raw: unknown, fetchedAt = new Date().toISOString()): RegistrySnapshot {
  const root = recordOf(raw)
  // 兼容两种形态：{datasets: {key: row}}（网络）与 [{dataset, ...}]（本地快照回放）
  const datasets = Array.isArray(root.datasets) ? root.datasets : recordOf(root.datasets)
  const entries = Array.isArray(datasets)
    ? datasets.map((item) => {
      const row = recordOf(item)
      return [str(row.dataset), row] as const
    }).filter(([key]) => !!key)
    : Object.keys(datasets).map(key => [key, datasets[key]] as const)
  return {
    registry_version: num(root.registry_version),
    datasets: entries.map(([key, value]) => normalizeDataset(key, value)),
    removed: stringArray(root.removed),
    unchanged: root.unchanged === true,
    fetched_at: fetchedAt,
    ...(typeof root.publisher_signature === 'string' && root.publisher_signature ? { signature: root.publisher_signature } : {}),
    ...(typeof root.publisher_key_id === 'string' && root.publisher_key_id ? { key_id: root.publisher_key_id } : {}),
  }
}

function normalizeShard(raw: unknown, datasetHint: string): ManifestShard | null {
  const row = recordOf(raw)
  const shardId = str(row.shard_id)
  const parsed = parseShardId(shardId)
  if (!parsed) return null
  const dim = recordOf(row.dim)
  const pieces = stringArray(row.pieces).map(piece => piece.toLowerCase())
  return {
    shard_id: shardId,
    dataset: str(row.dataset) || parsed.dataset || datasetHint,
    dim_key: str(dim.key) || parsed.dimKey,
    dim_value: str(dim.value),
    dim_hash: parsed.dimHash,
    schema_version: str(row.schema_version) || '1',
    revision: num(row.revision, parsed.revision),
    rows: num(row.rows),
    bytes: num(row.bytes),
    sqlite_sha256: str(row.sqlite_sha256).toLowerCase(),
    piece_size: num(row.piece_size, 1048576) || 1048576,
    merkle_root: str(row.merkle_root).toLowerCase(),
    pieces,
    parent_shard_id: str(recordOf(row.lineage).parent),
    replaced_by: stringArray(row.replaced_by),
    status: str(row.status) === 'superseded' ? 'superseded' : 'active',
    created_at: str(row.created_at),
  }
}

function normalizeDelta(raw: unknown): ManifestDelta | null {
  const row = recordOf(raw)
  const id = str(row.delta_id)
  if (!id) return null
  return {
    delta_id: id,
    dataset: str(row.dataset),
    seq: num(row.seq),
    rows: num(row.rows),
    bytes: num(row.bytes),
    sha256: str(row.sha256).toLowerCase(),
    created_at: str(row.created_at),
  }
}

function normalizeWatermarks(raw: unknown): ManifestWatermark[] {
  const root = recordOf(raw)
  return Object.keys(root).map((dataset) => {
    const row = recordOf(root[dataset])
    return { dataset, delta_seq: num(row.delta_seq), last_base_revision: num(row.last_base_revision) }
  })
}

/** 验签覆盖除 signature/key_id 以外的清单正文，序列化口径与 Origin 共用 canonicalJson。 */
export function normalizeManifest(raw: unknown, dataset: string, pubkey: string, fetchedAt = new Date().toISOString()): ManifestSnapshot {
  const root = recordOf(raw)
  const deltas = Array.isArray(root.deltas) ? root.deltas.map(normalizeDelta).filter((item): item is ManifestDelta => item !== null) : []
  const shardItems = Array.isArray(root.shards) ? root.shards : []
  const shards = shardItems
    .map(item => normalizeShard(item, dataset))
    .filter((item): item is ManifestShard => item !== null)
  const watermarks = normalizeWatermarks(root.watermarks)
  // 母机把 owner 放在 owners{dataset: {...}}；也兼容单数据集的扁平 owner 字段
  const owner = recordOf(root.owner)
  const owners = recordOf(root.owners)
  const ownerRow = recordOf(owners[dataset])
  const signature = str(root.signature)
  const keyId = str(root.key_id)
  // 验签覆盖发布者实际签名的原始正文（只去掉 signature/key_id），
  // 不能拿归一化后的对象重算：watermarks 之类字段线上是对象、归一化后是数组
  const signedRoot: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(root)) {
    if (key !== 'signature' && key !== 'key_id') signedRoot[key] = value
  }
  const canonical = canonicalJson(signedRoot)
  const key = decodeRawPublicKey(pubkey)
  const verified = !!key && !!signature && verifyEd25519(canonical, signature, key)
  return {
    dataset,
    manifest_version: num(root.manifest_version),
    shards,
    deltas,
    watermarks,
    // 母机的 superseded 行也是下架信号：与 removed_shards 合并后统一处理
    removed_shards: [...new Set([
      ...stringArray(root.removed_shards),
      ...(Array.isArray(root.superseded)
        ? root.superseded.map(item => str(recordOf(item).shard_id)).filter(Boolean)
        : []),
    ])],
    owner_node: str(root.owner_node) || str(ownerRow.owner_node) || str(owner.node),
    owner_endpoint: str(root.owner_endpoint) || str(ownerRow.owner_endpoint) || str(owner.endpoint),
    raw: root,
    signature,
    key_id: keyId,
    canonical,
    verified,
    fetched_at: fetchedAt,
  }
}

function watermarksOf(value: unknown): Record<string, { delta_seq: number }> {
  const out: Record<string, { delta_seq: number }> = {}
  for (const [dataset, entry] of Object.entries(recordOf(value))) {
    out[dataset] = { delta_seq: num(recordOf(entry).delta_seq) }
  }
  return out
}

async function errorFromResponse(response: Response, fallback: string): Promise<P2PError> {
  let code = response.headers.get('x-p2p-error') ?? ''
  let message = ''
  try {
    const root = recordOf(await response.json())
    const detail = root.detail
    if (detail && typeof detail === 'object') {
      const row = recordOf(detail)
      code = code || str(row.error_code)
      message = str(row.error_message)
    } else if (typeof detail === 'string') {
      message = detail
    }
  } catch (error) {
    // 非 JSON 错误体：只用状态码与兜底文案
    void error
  }
  return toP2PError(code, message || fallback, response.status >= 500)
}

/**
 * 网络通道客户端：清单/分片/上报/官方查询按 Origin HTTP 契约访问；
 * 注册与心跳不再向 Origin 请求，而是本地自签（registerLocal / heartbeatLocal），
 * 因为节点身份由 Ed25519 自签、发现由 DHT 完成。统一信封解析 + 错误码映射。
 */
export class ProtocolClient {
  private readonly fetchImpl: typeof fetch
  private watermarks: () => Record<string, { delta_seq: number }> = () => ({})

  constructor(private readonly options: ProtocolOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  private url(path: string): string {
    const base = this.options.baseUrl().replace(/\/+$/, '')
    return `${base}${path}`
  }

  private headers(withAuth: boolean, keySource: 'license' | 'platform' = 'license'): Record<string, string> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-awbotdsh-protocol': PROTOCOL_VERSION,
    }
    const token = withAuth ? (keySource === 'platform' ? this.options.platformKey?.() ?? '' : this.options.token()) : ''
    if (token) headers.authorization = `Bearer ${token}`
    return headers
  }

  private async json<T>(method: 'GET' | 'POST', path: string, options: { body?: unknown; withAuth?: boolean; keySource?: 'license' | 'platform'; timeoutMs?: number } = {}): Promise<T> {
    const timeout = options.timeoutMs ?? this.options.timeoutMs ?? P2P_LIMITS.originTimeoutMs
    const init: RequestInit = {
      method,
      headers: { ...this.headers(options.withAuth === true, options.keySource), ...(options.body === undefined ? {} : { 'content-type': 'application/json' }) },
      signal: AbortSignal.timeout(timeout),
    }
    if (options.body !== undefined) init.body = JSON.stringify(options.body)
    let response: Response
    try {
      response = await this.fetchImpl(this.url(path), init)
    } catch (error) {
      throw new P2PError('P2P_UPSTREAM_UNAVAILABLE', error instanceof Error ? error.message : String(error), { retryable: true })
    }
    let payload: Envelope<T>
    try {
      payload = await response.json() as Envelope<T>
    } catch (error) {
      // 非 JSON 响应（网关错误页等）按上游不可用处理，不泄露响应正文
      void error
      throw new P2PError('P2P_UPSTREAM_UNAVAILABLE', `HTTP ${response.status}`, { retryable: response.status >= 500 })
    }
    if (!response.ok || payload.status === 'error') {
      // Origin 用 FastAPI 的 detail 承载协议错误；两种信封都收敛到同一个错误码
      const detail = recordOf(recordOf(payload).detail ?? payload)
      const code = str(detail.error_code) || str(payload.error_code)
      const message = str(detail.error_message) || str(payload.error_message) || `HTTP ${response.status}`
      throw toP2PError(code, message, response.status >= 500)
    }
    return (payload.data ?? ({} as T))
  }

  async pubkey(): Promise<string> {
    const data = await this.json<{ public_key?: string; key_id?: string }>('GET', ORIGIN_PATHS.pubkey)
    return str(data.public_key)
  }

  async registry(sinceVersion = 0): Promise<RegistrySnapshot> {
    const data = await this.json<unknown>('GET', `${ORIGIN_PATHS.registry}?since_version=${sinceVersion}`)
    return normalizeRegistry(data)
  }

  async manifest(dataset: string, sinceVersion = 0): Promise<ManifestSnapshot> {
    const data = await this.json<unknown>('GET', `${ORIGIN_PATHS.manifest}?dataset=${encodeURIComponent(dataset)}&since_version=${sinceVersion}`)
    return normalizeManifest(data, dataset, this.options.originPubkey())
  }

  /**
   * 本地注册：身份来自自签 Ed25519（peer_id = sha256(公钥) 前 20 字节），
   * 不向任何服务器申请账号，也不需要中心签发令牌。
   */
  registerLocal(input: { peerId: string; publicKey: string }): PeerRegisterResponse {
    const now = Math.floor(Date.now() / 1000)
    return {
      peer_id: input.peerId,
      peer_key: input.publicKey,
      token: this.selfToken(input.peerId, now, now + SELF_TOKEN_SECONDS),
      expires_at: new Date((now + SELF_TOKEN_SECONDS) * 1000).toISOString(),
    }
  }

  /**
   * 本地心跳：用自己保存的配置与库存生成心跳应答（无中心指派）。
   * assign 为空：补种由 DHT 覆盖度计算决定，而不是中心分配。
   */
  heartbeatLocal(input: {
    body: PeerHeartbeatRequest
    registryVersion: number
    assignments?: PeerAssignment[]
    challenge?: PeerChallenge | null
  }): PeerHeartbeatResponse {
    const now = Math.floor(Date.now() / 1000)
    return {
      registry_version: input.registryVersion,
      watermarks: watermarksOf(this.watermarks()),
      revocations: [],
      revocation_seq: input.body.revocation_seq,
      assign: input.assignments ?? [],
      token: this.selfToken(input.body.peer_id, now, now + SELF_TOKEN_SECONDS),
      expires_at: new Date((now + SELF_TOKEN_SECONDS) * 1000).toISOString(),
      revoked: false,
      challenge: input.challenge ?? null,
      challenge_required: !!input.challenge,
    }
  }

  /** 由同步循环注入水位读取（数据集 → delta_seq）。 */
  setWatermarks(reader: () => Record<string, { delta_seq: number }>): void {
    this.watermarks = reader
  }

  /**
   * 自签令牌：header 带本机节点公钥（pk）与 alg，sub = 本机 peer_id，签名覆盖 header.payload。
   * 接收方据此本地验签并核对 sub = sha256(pk)，无法只改 sub 冒充他人。
   */
  private selfToken(peerId: string, iat: number, exp: number): string {
    const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', pk: this.options.nodePublicKey?.() ?? '' })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({
      sub: peerId,
      scope: ['query', 'download', 'ingest', 'seed'],
      verified: 'self',
      iat,
      exp,
      jti: `${peerId}:${iat}`,
    })).toString('base64url')
    const signature = this.options.sign ? this.options.sign(`${header}.${payload}`) : ''
    return `${header}.${payload}.${signature}`
  }

  /**
   * 从某个对等节点（含数据母机）取分片 piece；服务端声明不参与校验，
   * 调用方仍以清单哈希为准。
   */
  async pieceFrom(
    endpoint: string,
    shard: { dataset: string; dim_key: string; dim_hash: string; revision: number },
    index: number,
  ): Promise<{ body: Buffer; sha256: string }> {
    if (!endpointAllowed(endpoint)) throw new P2PError('P2P_PEER_UNREACHABLE', `分片源地址不被允许：${endpoint}`)
    const base = endpoint.replace(/\/+$/, '')
    const timeout = this.options.timeoutMs ?? P2P_LIMITS.originTimeoutMs
    let response: Response
    try {
      response = await this.fetchImpl(`${base}${piecePath(shard.dataset, shard.dim_key, shard.dim_hash, shard.revision, index)}`, {
        method: 'GET',
        headers: this.headers(true),
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      })
    } catch (error) {
      throw new P2PError('P2P_UPSTREAM_UNAVAILABLE', error instanceof Error ? error.message : String(error), { retryable: true })
    }
    if (!response.ok) throw await errorFromResponse(response, `piece ${index} HTTP ${response.status}`)
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > P2P_LIMITS.pieceBytesMax) throw new P2PError('P2P_QUOTA_EXCEEDED', `piece ${index} 声明 ${declared} 字节`)
    const body = Buffer.from(await response.arrayBuffer())
    if (body.length > P2P_LIMITS.pieceBytesMax) throw new P2PError('P2P_QUOTA_EXCEEDED', `piece ${index} 返回 ${body.length} 字节`)
    return { body, sha256: (response.headers.get('x-piece-sha256') ?? '').toLowerCase() }
  }

  /** Delta 二进制：从指定节点按数据集+序号取，摘要由清单核对（调用方负责）。 */
  async deltaFrom(endpoint: string, dataset: string, seq: number): Promise<{ body: Buffer; sha256: string }> {
    const base = endpoint.replace(/\/+$/, '')
    const timeout = this.options.timeoutMs ?? P2P_LIMITS.originTimeoutMs
    let response: Response
    try {
      response = await this.fetchImpl(`${base}${deltaPath(dataset, seq)}`, {
        method: 'GET',
        headers: this.headers(true),
        signal: AbortSignal.timeout(timeout),
      })
    } catch (error) {
      throw new P2PError('P2P_UPSTREAM_UNAVAILABLE', error instanceof Error ? error.message : String(error), { retryable: true })
    }
    if (!response.ok) throw await errorFromResponse(response, `delta ${seq} HTTP ${response.status}`)
    // 与 piece 同一硬上限：对端返回巨型 Delta 时拒绝，而不是整块读进内存。
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > P2P_LIMITS.pieceBytesMax) throw new P2PError('P2P_QUOTA_EXCEEDED', `delta ${seq} 声明 ${declared} 字节`)
    const body = Buffer.from(await response.arrayBuffer())
    if (body.length > P2P_LIMITS.pieceBytesMax) throw new P2PError('P2P_QUOTA_EXCEEDED', `delta ${seq} 返回 ${body.length} 字节`)
    return { body, sha256: (response.headers.get('x-delta-sha256') ?? '').toLowerCase() }
  }

  /** 提交增长事件；母机回执（accepted/staging/rejected）原样返回给调用方写回执表。 */
  async ingest(events: IngestEvent[]): Promise<IngestReceipt> {
    return this.json('POST', ORIGIN_PATHS.ingest, { body: { events }, withAuth: true }) as Promise<IngestReceipt>
  }

  /**
   * 官方通道查询：数据集各自的 `/api/{dataset}/query` 接收扁平筛选字段 + page/page_size/limit，
   * 响应是扁平信封（data 即行数组），与 /p2p/* 的嵌套信封不同。
   */
  async queryOfficial(request: QueryRequest, apiPath: string): Promise<QueryResult> {
    const path = apiPath || `/api/${request.dataset}/query`
    const body: Record<string, unknown> = {
      ...request.filters,
      page: 1,
      page_size: Math.min(200, Math.max(1, request.limit)),
      limit: request.limit,
    }
    const timeout = this.options.timeoutMs ?? P2P_LIMITS.originTimeoutMs
    let response: Response
    try {
      response = await this.fetchImpl(this.url(path), {
        method: 'POST',
        headers: { ...this.headers(true, 'platform'), 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      })
    } catch (error) {
      throw new P2PError('P2P_UPSTREAM_UNAVAILABLE', error instanceof Error ? error.message : String(error), { retryable: true })
    }
    let payload: Record<string, unknown>
    try {
      payload = recordOf(await response.json())
    } catch (error) {
      // 网关错误页不是 JSON：按上游不可用处理
      void error
      throw new P2PError('P2P_UPSTREAM_UNAVAILABLE', `HTTP ${response.status}`, { retryable: response.status >= 500 })
    }
    if (!response.ok || payload.status === 'error') {
      throw toP2PError(str(payload.error_code), str(payload.error_message) || `HTTP ${response.status}`, response.status >= 500)
    }
    const rows = Array.isArray(payload.data) ? payload.data : []
    return {
      status: 'ok',
      data: rows.map(row => recordOf(row) as QueryResult['data'][number]),
      total: num(payload.total),
      total_capped: payload.total_capped === true,
      served_by: 'origin',
      data_version: { delta_seq: num(recordOf(payload.data_version).delta_seq) },
      dataset: str(payload.dataset) || request.dataset,
    }
  }
}
