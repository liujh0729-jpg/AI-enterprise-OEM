/**
 * P2P 协议契约：与 Origin 侧「协议契约 v1」逐字段对齐的类型、路径与协议常量。
 *
 * 这是公共层自有的模块：任何业务（大数据分片、知识行业包、数字资产）都从这里取契约，
 * 公共层不反向依赖任何具体业务实现。线上结构一律 snake_case，避免与 Origin 产生二次映射漂移。
 */

/* -------------------------------------------------------------- 基础枚举 */

export type P2PStatus = 'active' | 'deprecating' | 'unregistered' | 'removed'
export type P2PColumnKind = 'text' | 'number' | 'date'
export type ManifestShardStatus = 'active' | 'superseded'
/** 本地库存状态：swapping 表示正在原子换版，deprecated 表示已让位但仍在宽限期。 */
export type LocalShardStatus = 'holding' | 'active' | 'swapping' | 'deprecated'
export type ProvenanceSourceType = 'self_operated' | 'public_web' | 'user_consented' | 'licensed_db' | 'own_business'
export type IngestOp = 'insert' | 'upsert'
export type TokenScope = 'query' | 'download' | 'ingest' | 'seed'
/** origin 保留旧值；master 表示由全量数据节点（数据母机）应答。 */
export type ServedBy = 'local' | 'peer' | 'origin' | 'master'
export type DownloadState = 'queued' | 'running' | 'failed' | 'done'

/** 所有 `/p2p/*` 应答的统一信封。 */
export interface Envelope<T> {
  status: 'ok' | 'error'
  data?: T
  error_code?: string
  error_message?: string
}

/* ---------------------------------------------------------------- Registry */

export interface RegistryColumn {
  key: string
  label: string
  type: P2PColumnKind
}

export interface RegistryFilterField {
  key: string
  label: string
  value_type: P2PColumnKind
}

export interface RegistryDataset {
  dataset: string
  schema_version: string
  label: string
  value_language: string
  columns: RegistryColumn[]
  filter_fields: RegistryFilterField[]
  shard_dimensions: string[]
  max_rows_per_shard: number
  api_path: string
  p2p_status: P2PStatus
  /** 查询该数据集是否要求新鲜度直连官方（strict 时本机/对端应答不足以放行）。 */
  freshness_strict: boolean
}

export interface RegistrySnapshot {
  registry_version: number
  datasets: RegistryDataset[]
  removed: string[]
  /** Origin 增量接口在版本未变时回 unchanged，客户端应保留既有目录。 */
  unchanged: boolean
  fetched_at: string
  /** 数据母机对目录正文的 Ed25519 签名（DHT 记录内的 payload 携带）。 */
  signature?: string
  key_id?: string
}

/* ---------------------------------------------------------------- Manifest */

export interface ManifestShard {
  shard_id: string
  dataset: string
  dim_key: string
  dim_value: string
  dim_hash: string
  schema_version: string
  revision: number
  rows: number
  bytes: number
  sqlite_sha256: string
  piece_size: number
  merkle_root: string
  pieces: string[]
  parent_shard_id: string
  replaced_by: string[]
  status: ManifestShardStatus
  created_at: string
}

export interface ManifestDelta {
  delta_id: string
  dataset: string
  seq: number
  rows: number
  bytes: number
  sha256: string
  created_at: string
}

export interface ManifestWatermark {
  dataset: string
  delta_seq: number
  last_base_revision: number
}

export interface ManifestSnapshot {
  dataset: string
  manifest_version: number
  shards: ManifestShard[]
  deltas: ManifestDelta[]
  watermarks: ManifestWatermark[]
  /** 自 since_version 起被母机下架的分片 id：本地持有者应停止声明做种。 */
  removed_shards: string[]
  /** 增量序列的维护节点（数据母机）；母机清单携带时用于决定上报地址。 */
  owner_node: string
  owner_endpoint: string
  signature: string
  key_id: string
  canonical: string
  verified: boolean
  fetched_at: string
  /**
   * 原始记录正文（含 signature/key_id）。再次发布清单时必须原样使用：
   * 签名覆盖完整正文，任何字段裁剪或补充都会导致对端验签失败。
   */
  raw: Record<string, unknown>
}

/* ------------------------------------------------------------------- Token */

export interface LicenseClaims {
  sub: string
  scope: TokenScope[]
  verified: string
  iat: number
  exp: number
  jti: string
}

/** 自签身份没有中心签发者：self_signed 表示本机 Ed25519 身份有效且未被本地吊销。 */
export type TokenVerdict = 'valid' | 'missing' | 'malformed' | 'bad_signature' | 'expired' | 'revoked' | 'self_signed'

export interface TokenState {
  verdict: TokenVerdict
  claims: LicenseClaims | null
  /** 距离过期还剩多少秒；无有效 token 时为 0。 */
  seconds_left: number
}

/* ---------------------------------------------------------------- Peer 面 */

export interface PeerRegisterResponse {
  peer_id: string
  peer_key: string
  token: string
  expires_at: string
}

export interface PeerHeartbeatRequest {
  peer_id: string
  token: string
  endpoint: string
  holds: Array<{ shard_id: string; revision: number }>
  watermark: Record<string, number>
  stats: { uptime_s: number; served_q: number; sent_bytes: number; avg_latency_ms: number }
  /** Origin 据此做增量吊销下发。 */
  revocation_seq: number
}

export interface PeerAssignment {
  shard_id: string
  revision: number
  action: 'seed'
}

export interface PeerHeartbeatResponse {
  registry_version: number
  watermarks: Record<string, { delta_seq: number }>
  revocations: string[]
  revocation_seq: number
  assign: PeerAssignment[]
  token: string
  expires_at: string
  revoked: boolean
  /** Origin 存储挑战：应答该片的 sha256，连续失败会被吊销。 */
  challenge: PeerChallenge | null
  challenge_required: boolean
}

export interface PeerChallenge {
  shard_id: string
  piece_index: number
  nonce: string
}

/* ---------------------------------------------------------------- Ingest */

export interface IngestProvenance {
  source_type: ProvenanceSourceType
  collection_method: string
  source_urls: string[]
  legal_confirm: boolean
  declared_at: number
}

export interface IngestEvent {
  event_id: string
  dataset: string
  op: IngestOp
  natural_key: string
  payload: Record<string, unknown>
  ts: number
  provenance: IngestProvenance
}

/* ----------------------------------------------------------------- 查询 DSL */

export interface QueryRequest {
  dataset: string
  filters: Record<string, string | number>
  limit: number
  scene: string
}

export interface QueryRow {
  id: string
  [column: string]: unknown
}

export interface QueryResult {
  status: 'ok'
  data: QueryRow[]
  total: number
  total_capped: boolean
  served_by: ServedBy
  data_version: { delta_seq: number }
  dataset: string
  /** 结果来自被取代的旧分片（新片尚未就绪）：数据可用但可能不是最新。 */
  stale?: boolean
}

/* -------------------------------------------------------------- 本地库存行 */

export interface LocalShard {
  shard_id: string
  dataset: string
  dim_key: string
  dim_value: string
  dim_hash: string
  revision: number
  rows: number
  bytes: number
  path: string
  sqlite_sha256: string
  merkle_root: string
  piece_size: number
  piece_count: number
  status: LocalShardStatus
  declared: number
  last_verified_at: string
  last_queried_at: string
  created_at: string
}

export interface DownloadTask {
  shard_id: string
  dataset: string
  revision: number
  bytes: number
  piece_bitmap: Uint8Array
  piece_count: number
  sources: string[]
  priority: number
  state: DownloadState
  attempts: number
  last_error: string
  updated_at: string
}

/* ------------------------------------------------------------ 协议常量 */

/** 协议版本；与 Origin 侧 p2p 契约一同演进。 */
export const PROTOCOL_VERSION = 'v1'

/** Origin 侧接口路径；节点与母机共用同一套面。 */
export const ORIGIN_PATHS = {
  pubkey: '/p2p/pubkey',
  registry: '/p2p/registry',
  manifest: '/p2p/manifest',
  register: '/p2p/peer/register',
  heartbeat: '/p2p/peer/heartbeat',
  licenseRefresh: '/p2p/license/refresh',
  relay: '/p2p/relay',
  ingest: '/p2p/ingest/events',
  delta: '/p2p/delta',
  challenge: '/p2p/peer/challenge',
  overlay: '/p2p/overlay',
} as const

/** 分片 piece 的下载路径（由持有该片的节点提供）。 */
export function piecePath(dataset: string, dimKey: string, dimHash: string, revision: number, piece: number): string {
  return `/p2p/piece/${encodeURIComponent(dataset)}/${encodeURIComponent(dimKey)}/${encodeURIComponent(dimHash)}/r${revision}/${piece}`
}

/** Delta 文件按数据集与序号取的相对路径（由持有该文件的节点提供）。 */
export function deltaPath(dataset: string, seq: number): string {
  return `${ORIGIN_PATHS.delta}/${encodeURIComponent(dataset)}/${seq}`
}

/** 分片 id 约定 `dataset/dim_key/dim_hash/r<rev>`；与路径布局、DHT 记录键共用同一口径。 */
export function shardIdOf(dataset: string, dimKey: string, dimHash: string, revision: number): string {
  return `${dataset}/${dimKey}/${dimHash}/r${revision}`
}

/** 分片在数据目录内的相对布局；绝对路径由调用方的目录设置拼接。 */
export const SHARD_FILE_SUFFIX = '.sqlite'

export function shardPathOf(dataset: string, dimKey: string, dimHash: string, revision: number): string {
  return [dataset, dimKey, dimHash, `r${revision}${SHARD_FILE_SUFFIX}`].join('/')
}

/** Delta 文件名（位于数据集目录内）。 */
export function deltaFileName(seq: number): string {
  return `d${seq}.sqlite`
}

export const QUERY_LIMITS = {
  min: 1,
  max: 2000,
  default: 200,
  /** 联机查询禁止深翻页枚举：offset+limit 上限。 */
  maxScannedRows: 5000,
} as const

export const TOKEN_SCOPES: readonly TokenScope[] = ['query', 'download', 'ingest', 'seed']

/** 令牌临期阈值：小于该秒数时心跳应带回新 token。 */
export const TOKEN_RENEW_SECONDS = 24 * 3600
