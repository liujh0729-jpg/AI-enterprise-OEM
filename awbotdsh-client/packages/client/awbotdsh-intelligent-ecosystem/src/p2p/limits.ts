/**
 * P2P 传输层默认上限：分片与增量的并发、重试、超时与接收配额。
 *
 * 这里只放公共层自己会执行的上限；业务侧的默认设置从这些值取（不重复写字面量），
 * 面板展示的默认值因此仍然只有一个来源。
 */
export const P2P_LIMITS = {
  /** 单个分片下载的 piece 并发上限（用户设置只能在其内调低）。 */
  pieceConcurrencyLimit: 8,
  /** 同一坏源的容忍次数：超过即换源。 */
  pieceRetries: 3,
  /** 单个 piece/delta 响应体的硬上限，防止被控节点返回巨型响应。 */
  pieceBytesMax: 32 * 1024 * 1024,
  /** 每日接收上限（字节）：下载分片与 Delta 共用，超限硬拒绝到次日。 */
  dailyReceiveBytes: 10 * 1024 * 1024 * 1024,
  /** 与 Origin 节点交互的默认超时。 */
  originTimeoutMs: 15_000,
  /** Delta 重试的指数退避：基数与上限。 */
  deltaRetryBaseMs: 30_000,
  deltaRetryMaxMs: 10 * 60_000,
} as const
