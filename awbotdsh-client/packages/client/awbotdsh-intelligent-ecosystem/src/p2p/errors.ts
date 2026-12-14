/**
 * P2P 统一错误：错误码与双语指引。
 * 面板、工具、MCP 与 peer 面共用同一份文案，公共层不依赖任何业务模块。
 */

/** 错误码与双语指引：错误必须可行动。 */
export const ERROR_CODES = {
  P2P_NO_LICENSE: {
    code: 'P2P_NO_LICENSE',
    zh: '尚未履行分片存储与运营义务，无法使用大数据工具。请在「应用基础设置 → P2P 设置」完成入网：注册成员身份、下载并持有分片、保持做种在线与心跳。',
    en: 'Big-data tools require local shard storage and seeding operation. Join the network in App basic settings → P2P settings: register, hold verified shards, keep the seed listener and heartbeat alive.',
  },
  P2P_TOKEN_EXPIRED: {
    code: 'P2P_TOKEN_EXPIRED',
    zh: '成员令牌已过期，等待下一次心跳自动续发；可在「应用基础设置 → P2P 设置」点击「立即同步」。',
    en: 'Member token expired. The next heartbeat renews it, or trigger "Sync now" in App basic settings → P2P settings.',
  },
  P2P_REVOKED: {
    code: 'P2P_REVOKED',
    zh: '本机成员身份已被吊销，联机权限失效；本机已持有的数据仍可正常查询与导出。',
    en: 'This member identity was revoked; network privileges are off. Locally held data stays queryable and exportable.',
  },
  P2P_QUOTA_EXCEEDED: {
    code: 'P2P_QUOTA_EXCEEDED',
    zh: '已触发并发或速率配额，稍后重试或降低查询频率；配额属于合法服务上限，不影响成员状态。',
    en: 'Concurrency or rate quota reached. Retry later; quota limits are legitimate service ceilings and do not affect membership.',
  },
  P2P_SHARD_NOT_HELD: {
    code: 'P2P_SHARD_NOT_HELD',
    zh: '该分片未被本机持有（或已撤销声明），请先补种或改用官方通道查询。',
    en: 'Shard is not held locally (declaration withdrawn). Seed it first or use the official channel.',
  },
  P2P_FRESHNESS_REQUIRED: {
    code: 'P2P_FRESHNESS_REQUIRED',
    zh: '该数据集要求新鲜度或敏感补全，需走官方通道直查；请配置平台 Key 后重试。',
    en: 'This dataset requires freshness or sensitive completion; use the official channel with a configured platform key.',
  },
  P2P_UPSTREAM_UNAVAILABLE: {
    code: 'P2P_UPSTREAM_UNAVAILABLE',
    zh: '官方通道当前不可用；可稍后重试，或改用本机已持有分片做有界查询。',
    en: 'Official channel unavailable. Retry later or query locally held shards instead.',
  },
  P2P_DECLARATION_MISSING: {
    code: 'P2P_DECLARATION_MISSING',
    zh: '缺少来源声明：请填写 source_type、一句话采集说明与合规确认；查询请补 scene 用途。',
    en: 'Missing declaration: provide source_type, a one-line collection note and legal confirm; queries need a scene.',
  },
  P2P_IPV6_REQUIRED: {
    code: 'P2P_IPV6_REQUIRED',
    zh: '共享数据业务要求先开通 IPv6。请在「设置 → 环境监测」或本页签点击「开通 IPv6」，完成后重新检测；路由器或运营商未下发 IPv6 前缀时也需先开启。',
    en: 'Shared data requires IPv6. Enable it from Settings → Environment check or this tab, then rescan; also enable IPv6 on the router or ISP when no prefix is advertised.',
  },
  // Origin 侧实现的细分错误：保留原始语义，避免全部折叠成「上游不可用」
  P2P_SHARD_UNKNOWN: {
    code: 'P2P_SHARD_UNKNOWN',
    zh: 'Origin 清单里没有该分片（本机清单可能过期），请立即同步后重试。',
    en: 'Origin has no such shard (local manifest may be stale). Run sync and retry.',
  },
  P2P_SHARD_MISSING: {
    code: 'P2P_SHARD_MISSING',
    zh: 'Origin 侧分片文件缺失，请稍后重试或换用其它副本。',
    en: 'Origin shard file is missing; retry later or use another replica.',
  },
  P2P_PIECE_RANGE: {
    code: 'P2P_PIECE_RANGE',
    zh: 'piece 序号越界：清单与文件不一致，请重新同步 Manifest。',
    en: 'Piece index out of range: manifest and file disagree; re-sync the manifest.',
  },
  P2P_PIECE_HASH: {
    code: 'P2P_PIECE_HASH',
    zh: 'piece 哈希与清单不一致：已判定坏源并换源，持续失败请重新下载该片。',
    en: 'Piece hash mismatch: source marked bad and switched; if it persists, re-download the shard.',
  },
  P2P_DELTA_UNKNOWN: {
    code: 'P2P_DELTA_UNKNOWN',
    zh: 'Origin 尚无该增量：保持 Base 查询，等待下一次同步。',
    en: 'Origin has no such delta yet; keep querying the base and sync later.',
  },
  P2P_DELTA_MISSING: {
    code: 'P2P_DELTA_MISSING',
    zh: '增量文件缺失，稍后同步会重试拉取。',
    en: 'Delta file missing; the next sync retries the download.',
  },
  P2P_DELTA_HASH: {
    code: 'P2P_DELTA_HASH',
    zh: '增量文件哈希不一致，已拒收；稍后重试。',
    en: 'Delta hash mismatch; rejected. Retry later.',
  },
  P2P_DELTA_GAP: {
    code: 'P2P_DELTA_GAP',
    zh: '增量序列缺少中间段：已暂停应用后续增量，正在自动补下载缺口；补齐前查询结果可能较旧。',
    en: 'A Delta is missing from the sequence: later Deltas are not applied, and the gap is being re-downloaded. Results may be stale until it is filled.',
  },
  P2P_SHARD_CORRUPT: {
    code: 'P2P_SHARD_CORRUPT',
    zh: '本地分片或增量文件校验失败：已隔离损坏文件并换源重下，做种声明同时撤销。',
    en: 'A local shard or Delta failed verification: the corrupt file was quarantined and will be re-downloaded from another source; its seeding declaration is withdrawn.',
  },
  P2P_NOT_DELTA_OWNER: {
    code: 'P2P_NOT_DELTA_OWNER',
    zh: '该数据集的增量序列由另一台母机维护：数据会保留在本机，直到连接上 owner 母机再提交。',
    en: 'Another master maintains this dataset Delta sequence: data stays local until the owner master is reachable.',
  },
  P2P_PEER_UNREACHABLE: {
    code: 'P2P_PEER_UNREACHABLE',
    zh: '目标成员不可达（离线或 NAT），改用 Origin/官方通道。',
    en: 'Target peer unreachable (offline/NAT); use Origin or the official channel.',
  },
  P2P_RELAY_FAILED: {
    code: 'P2P_RELAY_FAILED',
    zh: '经 Origin 中转失败，稍后重试或改用官方通道。',
    en: 'Origin relay failed; retry later or use the official channel.',
  },
  P2P_KEY_UNAVAILABLE: {
    code: 'P2P_KEY_UNAVAILABLE',
    zh: 'Origin 签名密钥未配置：网络暂不可用，请联系平台运维。',
    en: 'Origin signing key is not configured; the network is unavailable until ops fixes it.',
  },
} as const

export type P2PErrorCode = keyof typeof ERROR_CODES

/** 校验错误码是否已登记，避免未定义码泄漏到面板与工具输出。 */
export function isP2PErrorCode(value: string): value is P2PErrorCode {
  return Object.prototype.hasOwnProperty.call(ERROR_CODES, value)
}

export function errorGuidance(code: string, locale: 'zh' | 'en' = 'zh'): string {
  const entry = isP2PErrorCode(code) ? ERROR_CODES[code] : null
  if (!entry) return code
  return locale === 'en' ? entry.en : entry.zh
}

/**
 * 大数据面的统一错误：带错误码与双语指引，面板/工具/MCP 三个出口共用同一份文案。
 * 闸门拒绝一律走这里，调用方不得 catch 后降级重试。
 */
export class P2PError extends Error {
  readonly code: P2PErrorCode
  readonly retryable: boolean

  constructor(code: P2PErrorCode, detail = '', options: { retryable?: boolean } = {}) {
    super(`${code}${detail ? `: ${detail}` : ''}`)
    this.name = 'P2PError'
    this.code = code
    this.retryable = options.retryable ?? false
  }

  guidance(locale: 'zh' | 'en' = 'zh'): string {
    return errorGuidance(this.code, locale)
  }

  toJSON(): { error_code: P2PErrorCode; error_message: string; guidance: string; retryable: boolean } {
    return {
      error_code: this.code,
      error_message: this.message,
      guidance: this.guidance('zh'),
      retryable: this.retryable,
    }
  }
}

/** 把远端信封里的错误码收敛为已知码，未知码保留原文但不伪装成本地码。 */
export function toP2PError(code: string, message: string, retryable = false): P2PError {
  if (isP2PErrorCode(code)) return new P2PError(code, message, { retryable })
  return new P2PError('P2P_UPSTREAM_UNAVAILABLE', `${code || 'UNKNOWN'} ${message}`.trim(), { retryable: true })
}

export function isP2PError(error: unknown): error is P2PError {
  return error instanceof P2PError
}

/** 非协议错误（本机 IO、SQL、参数）转成可读文本，不泄露堆栈。 */
export function failureMessage(error: unknown): string {
  if (isP2PError(error)) return error.message
  return error instanceof Error ? error.message : String(error)
}
