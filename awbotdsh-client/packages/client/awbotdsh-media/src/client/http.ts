/**
 * 创作插件浏览器侧的 HTTP 封装，也是浏览器侧唯一的 fetch 出口（`api/` 只调用这里）。
 *
 * - 非 2xx 响应抛出 {@link HttpError}，优先取服务端 `{ error }` 文本，否则取响应文本，
 *   最后兜底 `HTTP <status>`；错误码/请求 ID 的契约映射在 `api/errors.ts`。
 * - 空响应体解析为 `{}`，避免调用方在 204/空 body 上抛 JSON 解析错误。
 * 需要“200 里带 error 也算失败”的接口（state/settings）显式传 `failOnBodyError`。
 */

/** 判断 JSON 对象（排除 null 与数组）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 非 2xx（或 `failOnBodyError`）响应抛出的传输错误。
 *
 * 只带传输事实（状态码、请求 ID 头、已解析的响应体）；错误码与可重试性由
 * `api/errors.ts#toApiError` 按契约补齐，`message` 保持旧的错误文案。
 */
export class HttpError extends Error {
  readonly status: number
  readonly requestId: string
  /** 已解析的响应体；非 JSON 或空响应为 `undefined`。 */
  readonly body: unknown

  constructor(message: string, status: number, body?: unknown, requestId = '') {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.requestId = requestId
    this.body = body
  }
}

/** 读取响应上的请求 ID 头（宿主没发时为 `''`）。 */
export function responseRequestId(response: Response): string {
  return response.headers.get('x-request-id') ?? ''
}

/**
 * 解析一个 JSON 响应。
 * @param response - fetch 的响应。
 * @returns 解析后的响应体；空响应体返回 `{}`。
 * @throws 非 2xx 时抛出带服务端错误文本的 Error。
 */
export async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text()
  const requestId = responseRequestId(response)
  if (!response.ok) {
    let detail = text.trim().slice(0, 400)
    let body: unknown
    try {
      body = JSON.parse(text)
      if (isRecord(body) && typeof body.error === 'string') detail = body.error
    } catch {
      // 保留原始文本
    }
    throw new HttpError(detail || `HTTP ${response.status}`, response.status, body, requestId)
  }
  if (!text.trim()) return {} as T
  return JSON.parse(text) as T
}

/** 同源 JSON 请求选项。 */
export interface JsonRequestInit extends Omit<RequestInit, 'body' | 'method'> {
  readonly method?: 'GET' | 'POST'
  /** JSON 请求体；`undefined` 表示不发送请求体。 */
  readonly body?: unknown
  /** 2xx 响应体带 `error` 时也按失败处理（state/settings 等接口在 200 里报错）。 */
  readonly failOnBodyError?: boolean
  /** 失败且服务端没有给出 `error` 文本时的兜底消息。 */
  readonly fallbackError?: string
}

/**
 * 发出同源 JSON 请求并解析响应。
 * @param path - 相对路径。
 * @param init - 请求选项；存在 `body` 时按 POST + `application/json` 发送。
 * @returns 解析后的响应体。
 */
export async function requestJson<T>(path: string, init: JsonRequestInit = {}): Promise<T> {
  const { body, method = 'GET', failOnBodyError = false, fallbackError = '请求失败', headers, ...rest } = init
  const jsonHeaders = new Headers(headers)
  if (body !== undefined) jsonHeaders.set('content-type', 'application/json')
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...rest,
    method: body === undefined ? method : 'POST',
    headers: jsonHeaders,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const data = await readJson<T>(response)
  if (failOnBodyError && isRecord(data) && data.error) {
    throw new HttpError(
      typeof data.error === 'string' && data.error ? data.error : fallbackError,
      response.status,
      data,
      responseRequestId(response),
    )
  }
  return data
}

/** GET 一个 JSON 接口。 */
export function getJson<T>(path: string, init: Omit<JsonRequestInit, 'body' | 'method'> = {}): Promise<T> {
  return requestJson<T>(path, { ...init, method: 'GET' })
}

/** POST 一个 JSON 请求体并解析响应。 */
export function postJson<T>(path: string, body: unknown, init: Omit<JsonRequestInit, 'body' | 'method'> = {}): Promise<T> {
  return requestJson<T>(path, { ...init, method: 'POST', body })
}

/**
 * POST 原始二进制（文件上传），响应仍按 JSON 解析。
 * @param path - 上传地址。
 * @param body - 文件或 Blob。
 * @param headers - 需要显式补充的请求头（如文件类型与文件名）。
 */
export async function postBinary<T>(path: string, body: Blob, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers, body })
  return readJson<T>(response)
}
