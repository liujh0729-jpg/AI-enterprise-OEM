/**
 * 出站 HTTP 的统一出口：https 校验、内网地址拦截、超时、响应大小与手动重定向都在这里做一次。
 *
 * 营销工具与媒体采集经这里发请求，不再各自直接 `fetch(`；本模块只导出纯函数，
 * 不持有全局状态，`fetchImpl` 可注入，测试无需连真实外网。
 */
import { fetchUrlIssue } from './shared/url-policy.ts'

/** 整次请求（含重定向）的默认时限。 */
const DEFAULT_TIMEOUT_MS = 15_000
/** 默认响应上限：2MB。超出直接失败，避免大响应拖垮本机。 */
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
/** 手动跟随的重定向次数上限。 */
const DEFAULT_MAX_REDIRECTS = 3

export type OutboundErrorKind =
  | 'url'
  | 'transport'
  | 'timeout'
  | 'too-large'
  | 'redirect'
  | 'status'
  | 'payload'

export interface OutboundErrorDetail {
  /** 已脱敏的地址：只保留 origin + path，查询串与账号信息不进错误文本。 */
  url: string
  status?: number | undefined
  contentType?: string | undefined
  /** 上游响应正文（可能为空）；调用方按需读取，不写日志。 */
  bodyText?: string | undefined
  /** 正文是 JSON 时的解析结果。 */
  payload?: unknown
  guidance?: string | undefined
}

/** 凭据类参数的兜底脱敏：错误文本可能来自上游或 fetch 实现，不能带出 Key。 */
function sanitize (text: string): string {
  return text
    .replace(/([?&](?:api_key|apikey|key|access_token|token|secret|password|authorization|signature)=)[^&\s"']+/gi, '$1***')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
}

/** 出站失败：`kind` 说明失败类别，`detail` 带状态码与正文供调用方映射成业务错误。 */
export class OutboundHttpError extends Error {
  constructor (
    readonly kind: OutboundErrorKind,
    message: string,
    readonly detail: OutboundErrorDetail,
  ) {
    super(sanitize(message))
    this.name = 'OutboundHttpError'
  }
}

export interface FetchTextOptions {
  method?: string | undefined
  headers?: Record<string, string> | undefined
  body?: string | Uint8Array | undefined
  /** 整次请求（含重定向）的时限，默认 15s。 */
  timeoutMs?: number | undefined
  /** 响应字节上限，默认 2MB。 */
  maxBytes?: number | undefined
  maxRedirects?: number | undefined
  signal?: AbortSignal | undefined
  /** 注入的 fetch；不传时用全局 fetch。 */
  fetchImpl?: typeof fetch | undefined
  /** 仅 NODE_ENV=test 生效：放行 http，便于本地测试桩。 */
  allowHttpForTest?: boolean | undefined
}

export interface FetchTextResult {
  /** 跟随重定向后的最终地址。 */
  url: string
  status: number
  contentType: string
  text: string
  redirects: number
}

/** fetch 返回值的最小结构：真实 Response 满足它，测试桩只需实现用到的成员。 */
interface ResponseLike {
  status?: number | undefined
  ok?: boolean | undefined
  headers?: { get?: ((name: string) => string | null) | undefined } | undefined
  body?: unknown
  text?: (() => Promise<string>) | undefined
  json?: (() => Promise<unknown>) | undefined
}

function redactUrl (value: string): string {
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname}`
  } catch {
    return '（无效地址）'
  }
}

function headerOf (response: ResponseLike, name: string): string {
  const value = response.headers?.get?.(name)
  return typeof value === 'string' ? value : ''
}

function statusOf (response: ResponseLike): number {
  if (typeof response.status === 'number') return response.status
  return response.ok === false ? 0 : 200
}

function parsePayload (bodyText: string | undefined): unknown {
  if (!bodyText) return undefined
  try {
    return JSON.parse(bodyText) as unknown
  } catch {
    return undefined
  }
}

/**
 * 出站地址策略：只允许 https（测试可放行 http）与公开可访问主机。
 * 每次重定向都重新调用，避免跳到内网。
 * @param value - 待校验的地址。
 * @param options - 只含测试放行开关。
 * @returns 解析后的 URL。
 */
export function assertOutboundUrl (value: string, options: { allowHttpForTest?: boolean | undefined } = {}): URL {
  const raw = value.trim()
  const allowHttp = options.allowHttpForTest === true && process.env.NODE_ENV === 'test'
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new OutboundHttpError('url', `出站地址不是合法链接：${redactUrl(raw)}`, {
      url: redactUrl(raw),
      guidance: '检查接口地址或站点域名配置后重试。',
    })
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new OutboundHttpError('url', `拒绝访问 ${redactUrl(raw)}：出站请求只允许 https`, {
      url: redactUrl(raw),
      guidance: '把接口地址改成 https 后重试。',
    })
  }
  // 与网页采集共用同一套主机判定：回环、私网、链路本地、CGNAT、保留地址与内部域名一律不发请求。
  const issue = fetchUrlIssue(raw)
  if (issue) {
    throw new OutboundHttpError('url', `拒绝访问 ${redactUrl(raw)}：${issue}`, {
      url: redactUrl(raw),
      guidance: '只允许公开可访问的 https 地址；本机、内网与内部域名的地址不会发出请求。',
    })
  }
  return url
}

function tooLarge (url: string, maxBytes: number): OutboundHttpError {
  return new OutboundHttpError('too-large', `响应超过 ${maxBytes} 字节上限：${redactUrl(url)}`, {
    url: redactUrl(url),
    guidance: '接口返回体过大：缩小查询范围后重试，或联系接口方分页返回。',
  })
}

function concatChunks (chunks: Uint8Array[], total: number): Uint8Array {
  const first = chunks[0]
  if (chunks.length === 1 && first) return first
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

/** 读取响应体并执行大小上限；真实 Response 走流式累计，测试桩退化为 text()/json()。 */
async function readBytes (response: ResponseLike, maxBytes: number, url: string): Promise<Uint8Array> {
  const declared = Number(headerOf(response, 'content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge(url, maxBytes)
  const body = response.body as { getReader?: () => ReadableStreamDefaultReader<Uint8Array> } | null | undefined
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined)
        throw tooLarge(url, maxBytes)
      }
      chunks.push(value)
    }
    return concatChunks(chunks, total)
  }
  if (typeof response.text === 'function') {
    const raw = await response.text()
    const bytes = new TextEncoder().encode(raw)
    if (bytes.byteLength > maxBytes) throw tooLarge(url, maxBytes)
    return bytes
  }
  if (typeof response.json === 'function') {
    const payload = await response.json()
    const raw = JSON.stringify(payload ?? null)
    const bytes = new TextEncoder().encode(raw)
    if (bytes.byteLength > maxBytes) throw tooLarge(url, maxBytes)
    return bytes
  }
  return new Uint8Array(0)
}

function discardBody (response: ResponseLike): void {
  const body = response.body as { cancel?: () => Promise<void> } | null | undefined
  if (body && typeof body.cancel === 'function') void body.cancel().catch(() => undefined)
}

function transportError (url: string, error: unknown): OutboundHttpError {
  const reason = error instanceof Error ? error.message : String(error)
  return new OutboundHttpError('transport', `出站请求失败：${reason || '网络不可达'}`, {
    url: redactUrl(url),
    guidance: '检查网络、代理与接口地址后重试。',
  })
}

function statusError (status: number, bodyText: string, contentType: string, url: string): OutboundHttpError {
  const guidance = status === 401 || status === 403
    ? '检查接口凭据（API Key / Access Token）是否有效、是否过期。'
    : status === 404
      ? '接口地址可能已变更：检查配置里的接口路径。'
      : status === 429
        ? '上游限流：稍后重试。'
        : status >= 500
          ? '上游服务异常：稍后重试。'
          : '检查请求参数后重试。'
  return new OutboundHttpError('status', `上游返回 HTTP ${status}：${redactUrl(url)}`, {
    url: redactUrl(url),
    status,
    contentType,
    bodyText,
    payload: parsePayload(bodyText),
    guidance,
  })
}

/**
 * 发出一次出站请求并返回文本。
 * 默认 15s 超时、2MB 上限、最多 3 次手动重定向；跳转目标与首跳一样要过地址策略。
 * 非 2xx 抛 `OutboundHttpError`（kind='status'，带状态码与正文），不静默返回错误页。
 * @param url - 目标地址，必须 https 且为公开主机。
 * @param options - 请求参数、注入的 fetch 与限额。
 * @returns 最终地址、状态码、content-type 与正文。
 */
export async function fetchText (url: string, options: FetchTextOptions = {}): Promise<FetchTextResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS
  const fetchImpl = options.fetchImpl ?? fetch
  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  let target = assertOutboundUrl(url, options)
  let method = (options.method ?? 'GET').toUpperCase()
  let body = options.body
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    let response: ResponseLike
    try {
      response = await fetchImpl(target.toString(), {
        method,
        ...(options.headers ? { headers: options.headers } : {}),
        ...(body === undefined ? {} : { body: body as BodyInit }),
        redirect: 'manual',
        signal,
      }) as unknown as ResponseLike
    } catch (error) {
      if (deadline.aborted) {
        throw new OutboundHttpError('timeout', `出站请求超过 ${timeoutMs}ms 未完成：${redactUrl(target.toString())}`, {
          url: redactUrl(target.toString()),
          guidance: '稍后重试；接口一直超时请检查网络与上游状态。',
        })
      }
      throw transportError(target.toString(), error)
    }
    const status = statusOf(response)
    const location = headerOf(response, 'location')
    if (status >= 300 && status < 400 && location) {
      discardBody(response)
      if (hop === maxRedirects) {
        throw new OutboundHttpError('redirect', `重定向超过 ${maxRedirects} 次，已停止：${redactUrl(target.toString())}`, {
          url: redactUrl(target.toString()),
          guidance: '上游地址反复跳转：改为直连接口地址后重试。',
        })
      }
      let next: string
      try {
        next = new URL(location, target).toString()
      } catch {
        throw new OutboundHttpError('redirect', `上游返回的重定向地址不合法：${redactUrl(target.toString())}`, {
          url: redactUrl(target.toString()),
          guidance: '上游地址配置有误：改为直连接口地址后重试。',
        })
      }
      target = assertOutboundUrl(next, options)
      if (status === 303 || ((status === 301 || status === 302) && method !== 'GET' && method !== 'HEAD')) {
        method = 'GET'
        body = undefined
      }
      continue
    }
    const bytes = await readBytes(response, maxBytes, target.toString())
    const text = new TextDecoder().decode(bytes)
    if (status < 200 || status >= 300) throw statusError(status, text, headerOf(response, 'content-type'), target.toString())
    return { url: target.toString(), status, contentType: headerOf(response, 'content-type'), text, redirects: hop }
  }
  throw new OutboundHttpError('redirect', `重定向次数超限：${redactUrl(target.toString())}`, {
    url: redactUrl(target.toString()),
    guidance: '上游地址反复跳转：改为直连接口地址后重试。',
  })
}

/**
 * 出站请求并解析 JSON。
 * @param url - 目标地址，必须 https 且为公开主机。
 * @param options - 与 `fetchText` 相同。
 * @returns 解析后的 JSON。
 */
export async function fetchJson<T = unknown> (url: string, options: FetchTextOptions = {}): Promise<T> {
  const result = await fetchText(url, options)
  try {
    return JSON.parse(result.text) as T
  } catch {
    throw new OutboundHttpError('payload', `上游返回的不是 JSON（HTTP ${result.status}）：${redactUrl(result.url)}`, {
      url: redactUrl(result.url),
      status: result.status,
      contentType: result.contentType,
      bodyText: result.text,
      guidance: '稍后重试；若持续失败请确认接口地址没有指向网关错误页。',
    })
  }
}
