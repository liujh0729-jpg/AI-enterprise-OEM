/**
 * 分布式大数据（P2P 数据分片）类型：与 Origin 侧「协议契约 v1」逐字段对齐的协议类型
 * 已下沉到 p2p 域公共面 `../p2p/public.ts`，这里再导出以保持既有 import 不变；
 * 下方只保留大数据业务自己的状态行与义务核算类型。
 */
export type {
  P2PStatus,
  P2PColumnKind,
  ManifestShardStatus,
  LocalShardStatus,
  ProvenanceSourceType,
  IngestOp,
  TokenScope,
  ServedBy,
  DownloadState,
  Envelope,
  RegistryColumn,
  RegistryFilterField,
  RegistryDataset,
  RegistrySnapshot,
  ManifestShard,
  ManifestDelta,
  ManifestWatermark,
  ManifestSnapshot,
  LicenseClaims,
  TokenVerdict,
  TokenState,
  PeerRegisterResponse,
  PeerHeartbeatRequest,
  PeerAssignment,
  PeerHeartbeatResponse,
  PeerChallenge,
  IngestProvenance,
  IngestEvent,
  QueryRequest,
  QueryRow,
  QueryResult,
  LocalShard,
  DownloadTask,
} from '../p2p/public.ts'

import type { IngestOp, TokenScope, TokenVerdict } from '../p2p/public.ts'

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
