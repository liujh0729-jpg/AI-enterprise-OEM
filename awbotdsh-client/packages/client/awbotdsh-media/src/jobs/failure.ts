/**
 * 失败分类（ARCHITECTURE §6）：可重试 / 不可重试 / 未知。
 *
 * 只读结构化信号：错误对象上的 `status` / `code` / `retryable`，以及
 * HTTP 状态码记号；不把业务文案当作唯一判据，无法判定时如实返回 `unknown`
 * （未知允许一次重试，但不会伪装成可重试）。
 */
import type { FailureClass } from '../contract/job.js'

/** 网络/限流/超时等临时故障的文本记号（供应商适配器抛出的英文机器码）。 */
const RETRYABLE_TEXT = new RegExp(
  String.raw`(?:\bECONNRESET\b|\bECONNREFUSED\b|\bETIMEDOUT\b|\bEAI_AGAIN\b|\bENOTFOUND\b|\bEPIPE\b`
  + String.raw`|socket hang up|fetch failed|network error|timed? ?out|超时|网络异常|请求过于频繁)`,
  'iu',
)

/** 参数/鉴权/内容拒绝等确定性故障的文本记号。 */
const FATAL_TEXT = /(?:unauthori[sz]ed|forbidden|invalid[_ ]request|缺少|不合法|不支持|只支持|未设置|未指定|鉴权|无权限|内容拒绝|参数错误)/iu

function numericStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 100 && value <= 599 ? value : undefined
}

/** 供应商把状态码写进文案时按同一规则判定（`HTTP 429` 可重试，`HTTP 400` 不可重试）。 */
function statusClassOf(status: number): FailureClass {
  if (status === 408 || status === 425 || status === 429 || status >= 500) return 'retryable'
  if (status >= 400) return 'not_retryable'
  return 'unknown'
}

/**
 * 一次失败的分类。
 * @param error - 适配器/管道抛出的错误；可以是任意值。
 * @returns 三类之一，绝不抛出。
 */
export function classifyFailure(error: unknown): FailureClass {
  if (typeof error === 'object' && error !== null) {
    const row = error as Record<string, unknown>
    if (row.retryable === true) return 'retryable'
    if (row.retryable === false) return 'not_retryable'
    const status = numericStatus(row.status) ?? numericStatus(row.statusCode)
    if (status !== undefined) return statusClassOf(status)
  }
  const message = error instanceof Error ? error.message : String(error)
  const mentioned = /\bHTTP (\d{3})\b/u.exec(message)
  if (mentioned !== null) {
    const status = Number(mentioned[1])
    const classified = statusClassOf(status)
    if (classified !== 'unknown') return classified
  }
  if (RETRYABLE_TEXT.test(message)) return 'retryable'
  if (FATAL_TEXT.test(message)) return 'not_retryable'
  return 'unknown'
}

/** 失败是否允许再一次尝试：不可重试的 Step 原地失败，不再消耗配额。 */
export function isRetryableFailure(value: FailureClass): boolean {
  return value !== 'not_retryable'
}
