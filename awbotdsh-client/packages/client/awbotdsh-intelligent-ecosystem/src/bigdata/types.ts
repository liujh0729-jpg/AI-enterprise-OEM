/**
 * 分布式大数据（P2P 数据分片）的协议类型，与 Origin 侧「协议契约 v1」逐字段对齐。
 * 线上结构一律 snake_case，避免与 Origin 产生二次映射漂移；解析入口统一走 normalize*。
 */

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

export interface InboxRow {
  id: number
  event_id: string
  dataset: string
  op: IngestOp
  natural_key: string
  payload_json: string
  provenance_json: string
  status: 'queued' | 'sending' | 'sent' | 'failed'
  error: string
  created_at: string
  sent_at: string
  /** 退避后的下次重试时间（ISO）；空串表示立即可发。 */
  next_at: string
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

/* -------------------------------------------------------------- 本地状态行 */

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

export interface PeerRecord {
  peer_id: string
  endpoint: string
  /** 节点类型：全量数据节点是数据母机，部分数据节点只持分片。 */
  role?: 'master' | 'partial'
  health: number
  last_seen: string
  queryable: number
  relay_only: number
}

export interface WatermarkRow {
  dataset: string
  registry_version: number
  manifest_version: number
  delta_seq: number
  last_base_revision: number
  updated_at: string
}

export interface DailyStats {
  day: string
  served_q: number
  sent_bytes: number
  recv_bytes: number
  challenges_ok: number
  challenges_fail: number
  online_s: number
  denials_no_license: number
  denials_quota: number
}

/* -------------------------------------------------------- 权利与义务核算 */

/**
 * 闸门依据：分片的存储与运营由成员自己承担，因此解锁条件必须是本机可验证的事实，
 * 而不是「Origin 发了 token」这一单点信任。
 */
export interface ObligationFact {
  key: 'shards_held' | 'integrity_verified' | 'seeding_online' | 'heartbeat_fresh' | 'declared_scope'
  satisfied: boolean
  detail: string
}

export interface ContributionState {
  joined: boolean
  peer_id: string
  token_verdict: TokenVerdict
  token_seconds_left: number
  token_scopes: TokenScope[]
  shards_held: number
  shards_verified: number
  held_bytes: number
  stale_shards: number
  seeding_online: boolean
  listen_port: number
  last_heartbeat_age_s: number
  served_q: number
  uptime_s: number
  facts: ObligationFact[]
  /** 本机查询权限：只要完成存储（持有并通过完整性复核）即成立；被吊销也保留。 */
  allowed: boolean
  error_code: string
  /** 联机权限：另有令牌有效、未被吊销、做种在线与心跳新鲜的要求。 */
  network_allowed: boolean
  network_error_code: string
  /** 面板与工具共用的可行动指引（locale 化由调用方决定语言）。 */
  guidance_zh: string
  guidance_en: string
}
