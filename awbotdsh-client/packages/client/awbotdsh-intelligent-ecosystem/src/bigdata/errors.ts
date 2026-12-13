import { errorGuidance, isP2PErrorCode, type P2PErrorCode } from './constants.ts'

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
