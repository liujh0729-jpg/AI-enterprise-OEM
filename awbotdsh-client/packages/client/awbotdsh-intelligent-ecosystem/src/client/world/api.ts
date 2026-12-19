/**
 * 小世界宿主接口：`/api/awbotdsh/small-world`。
 *
 * 读状态走 GET（返回 `status`），其余动作走 POST 的 `action` 分派（返回 `result`）。
 * 供需面板复用同一入口的 `supply:api` 约定；草稿正文可能超过默认 80KB，
 * 因此按宿主约定带上 `x-small-world-max-body: supply` 声明上限。
 *
 * 本包在浏览器侧没有统一的请求封装（各面板各自持有同源入口），所以这里就地收口：
 * 每次请求都有超时、失败统一成可读的错误文案，服务端的 `error` 会截断后再抛出。
 */
const API = '/api/awbotdsh/small-world'
/** 默认超时：备份 / 恢复这类动作也走同一入口，给足时间但不无限等待。 */
const TIMEOUT_MS = 120_000
/** 展示给用户的错误文案上限：服务端文字不可信，过长就截断。 */
const MAX_ERROR_LENGTH = 200

export type WorldStatus = {
  open?: boolean
  state?: string
  paired?: boolean
  ipv6?: string
  port?: number
  baseUrl?: string | null
  dataDir?: string
  lastError?: string
}

export type WorldResponse = { status?: WorldStatus; result?: unknown }

export type WorldRequest = (action?: string, input?: Record<string, unknown>) => Promise<WorldResponse>

/** 超时信号：环境不支持 `AbortSignal.timeout` 时退化为不限时，而不是让请求直接失败。 */
function timeoutSignal (): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(TIMEOUT_MS)
    : undefined
}

/** 错误文案收口：只在有内容时用服务端的 `error`，否则给状态码兜底，并统一截断。 */
function errorText (value: unknown, status: number): string {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : ''
  const message = text || `HTTP ${status}`
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message
}

export async function worldRequest(action?: string, input: Record<string, unknown> = {}): Promise<WorldResponse> {
  const signal = timeoutSignal()
  let response: Response
  try {
    response = await fetch(API, action
      ? {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(action === 'supply:api' ? { 'x-small-world-max-body': 'supply' } : {}),
        },
        body: JSON.stringify({ action, ...input }),
        ...(signal ? { signal } : {}),
      }
      : { cache: 'no-store', ...(signal ? { signal } : {}) })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') throw new Error(`请求超时（${TIMEOUT_MS / 1000} 秒）：小世界没有及时响应`)
    if (cause instanceof Error && cause.name === 'AbortError') throw new Error('请求已取消')
    throw new Error(`无法连接小世界：${cause instanceof Error ? cause.message : String(cause)}`)
  }
  const data = await response.json().catch(() => null) as (WorldResponse & { error?: unknown }) | null
  if (!response.ok) throw new Error(errorText(data?.error, response.status))
  if (!data || typeof data !== 'object') throw new Error(`小世界响应无效（HTTP ${response.status}）`)
  return data
}
