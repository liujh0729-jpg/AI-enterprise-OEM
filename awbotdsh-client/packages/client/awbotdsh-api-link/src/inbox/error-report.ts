/**
 * Forward client-side runtime errors to the platform admin backend
 * (`POST /enterprise/client-errors`), the automatic counterpart of
 * {@link FeedbackClient}. Errors that arrive before the device is bound are
 * kept in a bounded queue and flushed once a binding exists.
 */
import type { AccountStore } from '../account/store.ts'
import { recordOf, stringOf } from '../core/json.ts'
import { apiRoot } from '../core/platform-url.ts'

/** 单条待上报错误的规范形态：模块 + 一行摘要 + 可选堆栈与详情 JSON。 */
export interface ErrorReportInput {
  module: string
  content: string
  clientRequestId?: string
  clientVersion?: string
  platform?: string
  stack?: string
  detail?: string
}

/** 队列里保留的上限：未绑定期间错误可能很多，只留最近的这些条。 */
const MAX_QUEUE = 50

const MODULE_MAX = 80
const CONTENT_MAX = 500
const STACK_MAX = 8000
const DETAIL_MAX = 16000
const REQUEST_ID_MAX = 64
const VERSION_MAX = 64
const PLATFORM_MAX = 200

/**
 * Read one bounded text field.
 * @param value - raw field value.
 * @param max - character limit.
 * @returns trimmed text, or empty when not a string.
 */
function textOf(value: unknown, max: number): string {
  return stringOf(value).trim().slice(0, max)
}

/**
 * Normalize a report from an untyped request body.
 * @param raw - request body or constructed input.
 * @returns bounded fields with required module/content.
 * @throws when module or content is empty.
 */
export function normalizeErrorReport(raw: unknown): ErrorReportInput {
  const body = recordOf(raw)
  const moduleValue = textOf(body.module, MODULE_MAX)
  const contentValue = textOf(body.content, CONTENT_MAX)
  if (!moduleValue) throw new Error('请填写错误所在模块')
  if (!contentValue) throw new Error('请填写错误内容')
  const requestId = textOf(body.clientRequestId, REQUEST_ID_MAX)
  const clientVersion = textOf(body.clientVersion, VERSION_MAX)
  const platform = textOf(body.platform, PLATFORM_MAX)
  const stack = textOf(body.stack, STACK_MAX)
  const detail = typeof body.detail === 'string'
    ? body.detail.trim().slice(0, DETAIL_MAX)
    : body.detail === undefined || body.detail === null
      ? ''
      : JSON.stringify(body.detail).slice(0, DETAIL_MAX)
  return {
    module: moduleValue,
    content: contentValue,
    ...(requestId ? { clientRequestId: requestId } : {}),
    ...(clientVersion ? { clientVersion } : {}),
    ...(platform ? { platform } : {}),
    ...(stack ? { stack } : {}),
    ...(detail ? { detail } : {}),
  }
}

/** One queue entry: the normalized report plus the platform URL it was queued for, if known. */
interface QueuedReport {
  report: ErrorReportInput
  queuedAt: string
}

/**
 * Whether the report can be sent right now: the device has a platform
 * address and a user session token (device binding).
 */
export interface ErrorReportBinding {
  bound: boolean
  baseUrl: string
  userToken: string
}

export class ErrorReportClient {
  /** 未绑定期间缓存的报告，按到达顺序发送。 */
  private queue: QueuedReport[] = []
  /** 串行化发送：并发 flush 不重复发送同一条。 */
  private sending: Promise<void> = Promise.resolve()

  constructor(private readonly account: AccountStore) {}

  /** 当前绑定状态（只读投影，不含令牌以外字段）。 */
  binding(): ErrorReportBinding {
    const session = this.account.session()
    return {
      bound: Boolean(session.baseUrl && session.userToken),
      baseUrl: session.baseUrl,
      userToken: session.userToken,
    }
  }

  /** 本地队列里的待上报条目数。 */
  pendingCount(): number {
    return this.queue.length
  }

  /** 本地队列快照（最多 MAX_QUEUE 条，不含令牌）。 */
  pending(): ErrorReportInput[] {
    return this.queue.map(entry => ({ ...entry.report }))
  }

  /**
   * Report one client error. When the device is bound the report is POSTed
   * immediately; when unbound it is queued (bounded, oldest dropped) and
   * flushed by a later call once a binding exists.
   * @param input - raw error report fields.
   * @returns `{ delivered, queued, pending }` describing what happened.
   */
  async report(input: unknown): Promise<{ delivered: boolean; queued: boolean; pending: number }> {
    const report = normalizeErrorReport(input)
    if (!this.binding().bound) {
      this.enqueue(report)
      return { delivered: false, queued: true, pending: this.queue.length }
    }
    await this.flush()
    try {
      await this.send(report)
      return { delivered: true, queued: false, pending: this.queue.length }
    } catch (error) {
      // 网络/平台失败的报告同样保留在队列里，等下次绑定或手动重试时再送。
      this.enqueue(report)
      throw error
    }
  }

  /**
   * Send every queued report in order. Stops at the first failure so order is
   * kept and nothing is lost; the failing report stays at the head of the queue.
   * @returns number of reports delivered.
   */
  async flush(): Promise<number> {
    const run = this.sending.then(async () => {
      let delivered = 0
      while (this.queue.length > 0) {
        const head = this.queue[0]
        if (!head) break
        if (!this.binding().bound) break
        try {
          await this.send(head.report)
        } catch {
          break
        }
        this.queue.shift()
        delivered += 1
      }
      return delivered
    })
    this.sending = run.then(() => undefined, () => undefined)
    return run
  }

  /** Append to the bounded queue, dropping the oldest entry when full. */
  private enqueue(report: ErrorReportInput): void {
    this.queue.push({ report, queuedAt: new Date().toISOString() })
    while (this.queue.length > MAX_QUEUE) this.queue.shift()
  }

  /** POST one normalized report to the platform with the user session token. */
  private async send(report: ErrorReportInput): Promise<void> {
    const session = this.account.session()
    if (!session.baseUrl || !session.userToken) {
      throw new Error('请先在「设置 → 账号与余额」完成设备绑定后再上报错误')
    }
    const response = await fetch(`${apiRoot(session.baseUrl)}/enterprise/client-errors`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${session.userToken}`,
      },
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(20_000),
    })
    const payload = recordOf(await response.json().catch((): null => null))
    if (response.status === 401) {
      await this.account.invalidateProfile()
      throw new Error('平台配对已失效，身份已清除：请到「设置 → 账号与余额」重新完成设备绑定')
    }
    if (!response.ok || payload.code !== 0) {
      throw new Error(stringOf(payload.message) || `平台返回 HTTP ${response.status}`)
    }
  }
}
