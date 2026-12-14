/**
 * 公共层向业务方索取的最小运行时能力（端口）。
 *
 * P2P 传输/服务组件只声明自己真正用到的这几件事：状态库、分片库存、成员闸门、
 * 查询引擎、节点设置与数据目录。业务实现以构造参数注入，公共层不读任何业务的设置函数，
 * 也不 import 任何业务模块。
 */
import type { LocalShard, ManifestShard, QueryRequest, QueryResult, TokenState } from './protocol.ts'

/** 状态库：SQL 执行、事务与今日接收量统计。 */
export interface P2PSqlState {
  run(sql: string, ...values: unknown[]): void
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- SQL 行类型由调用方显式指定，无法从参数推断。
  get<T extends object>(sql: string, ...values: unknown[]): T | null
  all<T extends object>(sql: string, ...values: unknown[]): T[]
  tx<T>(work: () => T): T
  todayStats(): { recv_bytes: number }
}

/** 分片库存：路径换算、入库、状态与做种出口用到的部分。 */
export interface P2PShardStore {
  get(shardId: string): LocalShard | null
  pathOf(input: { dataset: string; dim_key: string; dim_hash: string; revision: number }): string
  ensureParent(path: string): Promise<void>
  upsert(input: { shard: ManifestShard; path: string; status: LocalShard['status']; declared?: boolean }): void
  setStatus(shardId: string, status: LocalShard['status']): void
  declaredHolds(): Array<{ shard_id: string; revision: number }>
  readPiece(
    shard: LocalShard,
    piece: number,
    range?: { start: number; end: number },
  ): Promise<{ body: Buffer; sha256: string; total: number } | null>
}

/** 成员闸门：本机身份、做种监听登记与联机义务判定。 */
export interface P2PLicenseGate {
  peerId(): string
  setListening(ok: boolean): void
  evaluate(requesterToken?: TokenState): { network_allowed: boolean }
}

/** 查询引擎：只暴露 peer 面需要的应答入口。 */
export interface P2PQueryEngine {
  query(request: QueryRequest, options: { shardFilter?: (shard: LocalShard) => boolean }): Promise<QueryResult>
}

/** 做种监听的设置项：绑定地址、端口、配额与上传限速。 */
export interface P2PPeerSettings {
  peerBind: string
  peerPort: number
  pieceConcurrency: number
  queryConcurrency: number
  queryQps: number
  uploadBytesPerSec: number
}

/** 数据目录：Delta 文件所在的绝对目录。 */
export interface P2PDirs {
  deltasDir: () => string
}
