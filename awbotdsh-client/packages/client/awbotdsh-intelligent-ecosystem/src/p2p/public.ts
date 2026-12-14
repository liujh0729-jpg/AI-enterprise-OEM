/**
 * p2p 域公共面：跨域只能经由本文件取用 p2p 传输能力（DHT、分片下载、记录签名、令牌与协议契约），
 * 域内实现文件仍可自由拆分，不对外暴露。
 *
 * 这里只做再导出，不写编排逻辑；新增跨域符号时先确认有真实消费方。
 */

/** 协议契约：常量、路径拼装与查询限额。 */
export {
  ORIGIN_PATHS,
  PROTOCOL_VERSION,
  QUERY_LIMITS,
  SHARD_FILE_SUFFIX,
  TOKEN_RENEW_SECONDS,
  TOKEN_SCOPES,
  deltaPath,
  piecePath,
  shardPathOf,
} from './protocol.ts'

/** 协议契约：状态、清单、令牌与查询载荷类型。 */
export type {
  DownloadState,
  DownloadTask,
  Envelope,
  IngestEvent,
  IngestOp,
  IngestProvenance,
  LicenseClaims,
  LocalShard,
  LocalShardStatus,
  ManifestDelta,
  ManifestShard,
  ManifestShardStatus,
  ManifestSnapshot,
  ManifestWatermark,
  P2PColumnKind,
  P2PStatus,
  PeerAssignment,
  PeerChallenge,
  PeerHeartbeatRequest,
  PeerHeartbeatResponse,
  PeerRegisterResponse,
  ProvenanceSourceType,
  QueryRequest,
  QueryResult,
  QueryRow,
  RegistryColumn,
  RegistryDataset,
  RegistryFilterField,
  RegistrySnapshot,
  ServedBy,
  TokenScope,
  TokenState,
  TokenVerdict,
} from './protocol.ts'

/** 传输层上限。 */
export { P2P_LIMITS } from './limits.ts'

/** 错误码、错误类与分类工具。 */
export {
  ERROR_CODES,
  P2PError,
  errorGuidance,
  failureMessage,
  isP2PError,
  isP2PErrorCode,
  toP2PError,
} from './errors.ts'
export type { P2PErrorCode } from './errors.ts'

/** 哈希、规范化 JSON 与 Ed25519 验签。 */
export { canonicalJson, merkleRoot, sha256File, sha256Hex, verifyEd25519 } from './crypto.ts'

/** 节点身份：本机密钥、peerId 判定。 */
export { NodeIdentity, isPeerId, peerIdOf } from './identity.ts'

/** DHT：节点、服务端与 HTTP RPC 传输。 */
export { DhtNode } from './dht.ts'
export { DhtServer } from './dht-server.ts'
export { httpDhtRpc } from './dht-rpc.ts'

/** 记录：键推导、签名与记录类型。 */
export { recordKeyOf, signRecord } from './record-store.ts'
export type { RecordKind, SignedRecord } from './record-store.ts'

/** 协议客户端：注册表/清单归一化与端点调用。 */
export { ProtocolClient, normalizeManifest, normalizeRegistry } from './protocol-client.ts'

/** 令牌校验、端点准入与 IPv6 闸门。 */
export { verifyToken } from './token.ts'
export { endpointAllowed } from './endpoint.ts'
export { ipv6GateError } from './ipv6-gate.ts'
export type { Ipv6GateLike } from './ipv6-gate.ts'

/** 分片下载、做种服务、水印与增量压缩。 */
export { Downloader } from './downloader.ts'
export { PeerServer } from './server.ts'
export { Watermarker } from './watermark.ts'
export { compactDeltas, compactedPath } from './delta-compact.ts'

/** 局域网发现。 */
export { LanDiscovery } from './lan-discovery.ts'

/** P2P 公共服务实例类型。 */
export type { P2PService } from './service.ts'
