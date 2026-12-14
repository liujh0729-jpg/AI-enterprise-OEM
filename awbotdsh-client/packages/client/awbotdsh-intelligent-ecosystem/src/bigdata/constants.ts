import type { ProvenanceSourceType } from '../p2p/public.ts'
import { P2P_LIMITS, TOKEN_RENEW_SECONDS } from '../p2p/public.ts'

/**
 * 协议契约（版本、路径、分片/Delta 布局、查询限额、令牌权限）与错误码已下沉到
 * p2p 域公共面 `../p2p/public.ts`；这里只保留向后兼容的再导出，
 * 以及大数据业务自己的部署配置、状态库结构与业务阈值。
 */
export {
  PROTOCOL_VERSION,
  ORIGIN_PATHS,
  QUERY_LIMITS,
  SHARD_FILE_SUFFIX,
  TOKEN_SCOPES,
  deltaPath,
  piecePath,
  shardPathOf,
} from '../p2p/public.ts'
export { ERROR_CODES, errorGuidance, isP2PErrorCode } from '../p2p/public.ts'
export type { P2PErrorCode } from '../p2p/public.ts'

/**
 * 不内置任何平台域名：Bootstrap 种子必须由部署方配置，或由局域网发现自动补充。
 * Origin 即便存在也只是普通 DHT 种子，不再承担注册/签名/分配。
 */
export const DEFAULT_ORIGIN_BASE = ''

export const DEFAULT_BOOTSTRAP: readonly string[] = []

/** 局域网发现：节点在局域网内用 UDP 广播自签宣告，无需任何中心服务器。 */
export const LAN_DISCOVERY_PORT = 47660
export const LAN_ANNOUNCE_MS = 60_000
/** 宣告时效：超过该偏差的包直接丢弃，防止重放。 */
export const LAN_ANNOUNCE_TTL_MS = 5 * 60_000

/** 凭据名：与供需插件复用同一 AIPDD Key，用户只需配置一次。 */
export const ORIGIN_KEY_REF = 'AIPDD_API_KEY'
export const PEER_KEY_REF = 'AWBOTDSH_INSIGHT_P2P_PEER_KEY'
/** Origin 成员令牌只存宿主凭据服务；状态库里的同名行只用于旧版本迁移。 */
export const ORIGIN_TOKEN_REF = 'AWBOTDSH_INSIGHT_ORIGIN_TOKEN'
export const NODE_KEY_REF = 'AWBOTDSH_INSIGHT_DHT_NODE_KEY'

/** 待决参数（方案 §10）：全部取默认并留配置位。传输层的上限取自公共层 P2P_LIMITS。 */
export const BIGDATA_DEFAULTS = {
  peerPort: 47654,
  diskBytes: 2 * 1024 * 1024 * 1024,
  pieceConcurrency: 4,
  pieceConcurrencyLimit: P2P_LIMITS.pieceConcurrencyLimit,
  pieceRetries: P2P_LIMITS.pieceRetries,
  queryConcurrency: 2,
  queryQps: 5,
  uploadBytesPerSec: 512 * 1024,
  /** 每日接收上限（字节）：下载分片与 Delta 共用，超限硬拒绝到次日。 */
  dailyReceiveBytes: P2P_LIMITS.dailyReceiveBytes,
  heartbeatMs: 60_000,
  initialShards: 3,
  initialShardsMax: 8,
  ingestBatchSize: 200,
  manifestTtlMs: 5 * 60_000,
  registryTtlMs: 30 * 60_000,
  /**
   * 母机兜底的概率：目录在 DHT 上取不到时，每次同步只有该概率去问母机。
   * 分片本身只从邻居取；母机只做增补通知，避免每轮同步都打母机。
   */
  originSyncProbability: 0.25,
  integrityTtlMs: 10 * 60_000,
  peerQueryTimeoutMs: 4000,
  originTimeoutMs: P2P_LIMITS.originTimeoutMs,
  supersedeGraceDays: 30,
  releaseGraceDays: 7,
  /** 单轮最多追赶的 Delta 数：剩余下一轮继续，避免一次拉爆。 */
  deltaBatch: 50,
  /** 单个 Delta 的重试上限；超过后面板展示可行动错误并允许手动重试。 */
  deltaRetryMax: 5,
  /** Delta 重试的指数退避：基数与上限。 */
  deltaRetryBaseMs: P2P_LIMITS.deltaRetryBaseMs,
  deltaRetryMaxMs: P2P_LIMITS.deltaRetryMaxMs,
  /** 单次上报事件数，与母机的单批上限（500）留出余量。 */
  outboxBatch: 200,
} as const

/**
 * 义务阈值：分片的存储与运营由成员自己承担，未达阈值不得索取网络数据。
 * 阈值只允许下调负担（配额），不允许关闭做种义务本身。
 */
export const OBLIGATION = {
  minShardsHeld: 1,
  /** 心跳超过该秒数视为不在线，等同未履行运营义务。 */
  heartbeatStaleSeconds: 180,
  /** 做种端口必须处于监听状态；离线（休眠/断网）不算违规但会暂停权限。 */
  requireListening: true,
  /** 令牌临期阈值：小于该秒数时心跳会带回新 token。 */
  tokenRenewSeconds: TOKEN_RENEW_SECONDS,
  /** 整片完整性复验的最低间隔由 BIGDATA_DEFAULTS.integrityTtlMs 控制。 */
} as const

/** 状态库结构版本：2 增加 Delta 重试退避、应用水位与上报回执列；旧客户端会拒绝打开更高版本。 */
export const BIGDATA_SCHEMA_VERSION = 2
/** 'BDSH' —— 拒绝非本插件创建的状态库。 */
export const BIGDATA_APPLICATION_ID = 0x42445348

export const PROVENANCE_SOURCE_TYPES: readonly ProvenanceSourceType[] = [
  'self_operated',
  'public_web',
  'user_consented',
  'licensed_db',
  'own_business',
]
export const PROVENANCE_SOURCE_LABELS: Record<ProvenanceSourceType, string> = {
  self_operated: '自营采集',
  public_web: '公开网页',
  user_consented: '用户授权',
  licensed_db: '授权库',
  own_business: '自有业务',
}

/** 数据目录内的相对布局；绝对路径由 settings.ts 拼接。 */
export const WATERMARK_FILE_PREFIX = 'wm_'
export const MANIFEST_CACHE_FILE = 'manifest.json'
export const REGISTRY_CACHE_FILE = 'registry.json'
export const STATE_DB_FILE = 'state.db'
export const BOOTSTRAP_FILE = 'bootstrap.json'
export const DEPRECATED_GRACE_MS = BIGDATA_DEFAULTS.supersedeGraceDays * 24 * 3600_000
