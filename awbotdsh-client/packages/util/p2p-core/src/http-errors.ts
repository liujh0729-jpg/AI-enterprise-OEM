/**
 * P2P HTTP 面的错误信封：对远端只回稳定错误码 + 通用说明。
 *
 * 异常原文不进入响应体：文件系统异常可能携带本机绝对路径，请求参数也可能被
 * 拼进 message。细节只写本机日志（见 {@link peerErrorLogLine}）。
 */

/** 对远端可见的错误码：只保留协议层语义，不细分本机实现原因。 */
export type PeerErrorCode =
  | 'P2P_NO_LICENSE'
  | 'P2P_DECLARATION_MISSING'
  | 'P2P_QUOTA_EXCEEDED'
  | 'P2P_SHARD_NOT_HELD'
  | 'P2P_DELTA_MISSING'
  | 'P2P_UPSTREAM_UNAVAILABLE'

/** 通用说明：不含请求方可控内容、路径或存在性信息。 */
const GENERIC_MESSAGE: Record<PeerErrorCode, string> = {
  P2P_NO_LICENSE: '缺少或无效的成员令牌',
  P2P_DECLARATION_MISSING: '请求缺少必要的来源声明',
  P2P_QUOTA_EXCEEDED: '已触发并发或速率配额，请稍后重试',
  P2P_SHARD_NOT_HELD: '请求的资源不可用',
  P2P_DELTA_MISSING: '请求的资源不可用',
  P2P_UPSTREAM_UNAVAILABLE: '服务暂不可用，请稍后重试',
}

/**
 * 未找到统一用这一条：不区分「不存在」与「存在但无权」，
 * 响应体也不得回显 shardId / dataset 等标识。
 */
export const PEER_NOT_FOUND_CODE: PeerErrorCode = 'P2P_UPSTREAM_UNAVAILABLE'

export interface PeerErrorBody {
  status: 'error'
  error_code: PeerErrorCode
  error_message: string
}

export function isPeerErrorCode(value: string): value is PeerErrorCode {
  return Object.prototype.hasOwnProperty.call(GENERIC_MESSAGE, value)
}

/** 任意异常收敛为对远端可见的稳定码；未知异常一律折叠为上游客不可用。 */
export function peerErrorCodeOf(error: unknown): PeerErrorCode {
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined
  return typeof code === 'string' && isPeerErrorCode(code) ? code : 'P2P_UPSTREAM_UNAVAILABLE'
}

/** HTTP 状态与错误码一一对应，调用方不再自行猜测。 */
export function peerErrorStatus(code: PeerErrorCode): number {
  if (code === 'P2P_NO_LICENSE') return 401
  if (code === 'P2P_QUOTA_EXCEEDED') return 429
  if (code === 'P2P_SHARD_NOT_HELD' || code === 'P2P_DELTA_MISSING') return 404
  return 400
}

/** 响应体：只用通用说明，绝不拼接异常 message。 */
export function peerErrorBody(error: unknown): PeerErrorBody {
  const code = peerErrorCodeOf(error)
  return { status: 'error', error_code: code, error_message: GENERIC_MESSAGE[code] }
}

/** 未找到的统一响应体：同一条文案，不泄露资源是否存在。 */
export function peerNotFoundBody(): PeerErrorBody {
  return { status: 'error', error_code: PEER_NOT_FOUND_CODE, error_message: GENERIC_MESSAGE[PEER_NOT_FOUND_CODE] }
}

/**
 * 本机日志行：只留错误码与错误类别名，不含异常原文与请求内容。
 * 写入日志前调用，保证可排查但不落请求方可控数据。
 */
export function peerErrorLogLine(scope: string, error: unknown): string {
  const code = peerErrorCodeOf(error)
  const kind = error instanceof Error ? error.name : typeof error
  return `[p2p:${scope}] ${code} ${kind}`
}

/** 公开健康检查的最小载荷：只表示进程在服务，不含 peer_id、持有数等身份信息。 */
export function peerHealthBody(): { status: 'ok' } {
  return { status: 'ok' }
}
