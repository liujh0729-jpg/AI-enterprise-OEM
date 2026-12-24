/**
 * HTTP 请求执行器（熔炼自 HttpRunner v5 的 step_request.go / buildURL）：
 * - 拼接 base_url 与相对 URL，追加 params 查询串（保留已有查询串）；
 * - 请求头（config.headers 先、步骤 headers 覆盖）、cookies、Content-Type 推断；
 * - 支持 JSON 对象/数组、urlencoded 表单、原样字符串 body；
 * - 超时、重定向、TLS 证书校验开关；
 * - 响应体按 JSON / 文本解析，返回带 status_code / headers / cookies / body / text 的响应记录。
 */
import http from 'node:http'
import https from 'node:https'
import { gunzipSync, brotliDecompressSync, inflateSync } from 'node:zlib'
import type { ApiTestRequestRecord, ApiTestResponseRecord } from './types.ts'

/** 响应体保留的最大字节数，避免超大响应占满内存。 */
const MAX_BODY_BYTES = 2 * 1024 * 1024
/** 原始文本留档的最大字符数。 */
const MAX_TEXT_CHARS = 200_000

/** 一次请求的完整输入（已解析变量）。`json` / `data` 是 body 的别名（HttpRunner 兼容）。 */
export interface HttpRequestInput {
  method: string
  url: string
  baseUrl?: string
  params?: Record<string, unknown>
  headers?: Record<string, string>
  cookies?: Record<string, string>
  body?: unknown
  json?: unknown
  data?: unknown
  timeoutMs?: number
  allowRedirects?: boolean
  verify?: boolean
}

/** 一次请求的结果：请求留档 + 响应留档 + 响应元信息。 */
export interface HttpResponseResult {
  request: ApiTestRequestRecord
  response: ApiTestResponseRecord
  /** 最终请求的完整 URL（重定向后）。 */
  finalUrl: string
}

/**
 * 拼接 base_url 与步骤 URL，并追加查询参数（对应 HttpRunner 的 buildURL）。
 * @param baseUrl - config.base_url，可为空。
 * @param stepUrl - 步骤 URL，可以是绝对地址或相对路径。
 * @param params - 查询参数。
 * @returns 完整 URL。
 * @throws URL 不合法时抛出可读错误。
 */
export function buildUrl(baseUrl: string | undefined, stepUrl: string, params?: Record<string, unknown>): string {
  const raw = stepUrl.trim()
  if (raw === '') throw new Error('request.url 不能为空')
  let target: URL
  const absolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)
  if (absolute) {
    target = new URL(raw)
  } else {
    const base = (baseUrl ?? '').trim()
    if (base === '') throw new Error(`request.url 是相对路径，但 config.base_url 为空：${raw}`)
    const origin = new URL(base.endsWith('/') ? base : base + '/')
    const normalized = raw.startsWith('/') ? raw.slice(1) : raw
    target = new URL(normalized, origin)
  }
  if (params !== undefined) {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue
      if (Array.isArray(value)) {
        for (const item of value) target.searchParams.append(key, stringifyParam(item))
      } else {
        target.searchParams.append(key, stringifyParam(value))
      }
    }
  }
  return target.toString()
}

function stringifyParam(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null) return JSON.stringify(value)
  return String(value)
}

/** 按 Content-Type 把 body 序列化成字节与最终 Content-Type。 */
function encodeBody(
  input: HttpRequestInput,
): { bytes: Buffer | undefined; contentType: string } {
  const body = input.body !== undefined ? input.body : input.json !== undefined ? input.json : input.data
  const existingType = Object.entries(input.headers ?? {})
    .find(([key]) => key.toLowerCase() === 'content-type')?.[1] ?? ''
  if (body === undefined) return { bytes: undefined, contentType: existingType }
  if (typeof body === 'string') {
    return { bytes: Buffer.from(body, 'utf8'), contentType: existingType || 'text/plain; charset=utf-8' }
  }
  if (Buffer.isBuffer(body)) {
    return { bytes: body, contentType: existingType || 'application/octet-stream' }
  }
  if (existingType.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    const form = new URLSearchParams()
    if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
      for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
        if (value === undefined || value === null) continue
        form.append(key, stringifyParam(value))
      }
    }
    return { bytes: Buffer.from(form.toString(), 'utf8'), contentType: existingType }
  }
  // 默认按 JSON 发送对象或数组（HttpRunner 的行为）。
  return { bytes: Buffer.from(JSON.stringify(body), 'utf8'), contentType: existingType || 'application/json; charset=utf-8' }
}

/** 组合 Cookie 头。 */
function cookieHeader(cookies: Record<string, string> | undefined): string {
  if (!cookies) return ''
  return Object.entries(cookies)
    .map(([key, value]) => `${key}=${value}`)
    .join('; ')
}

/** 从 Set-Cookie 头里解析出 cookie 键值。 */
function parseSetCookies(values: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of values ?? []) {
    const pair = line.split(';')[0] ?? ''
    const index = pair.indexOf('=')
    if (index <= 0) continue
    out[pair.slice(0, index).trim()] = pair.slice(index + 1).trim()
  }
  return out
}

/** 返回给调用方的响应头记录：多值用 ", " 连接。 */
function flattenHeaders(raw: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    out[key] = Array.isArray(value) ? value.join(', ') : value
  }
  return out
}

/** 原始响应体解码：gzip / deflate / br / identity。 */
function decodeBody(raw: Buffer, encoding: string): Buffer {
  const value = encoding.toLowerCase()
  try {
    if (value === 'gzip' || value === 'x-gzip') return gunzipSync(raw)
    if (value === 'deflate') return inflateSync(raw)
    if (value === 'br') return brotliDecompressSync(raw)
  } catch {
    // 解压失败时返回原始字节，由调用方按文本展示。
  }
  return raw
}

/**
 * 发送一次 HTTP(S) 请求，并按 HttpRunner 的口径解析响应。
 * @param input - 已解析变量的请求参数。
 * @returns 请求与响应留档。
 * @throws 网络错误或超时时抛出带原因的错误。
 */
export async function sendHttpRequest(input: HttpRequestInput): Promise<HttpResponseResult> {
  const method = (input.method || 'GET').toUpperCase()
  const fullUrl = buildUrl(input.baseUrl, input.url, input.params)
  const url = new URL(fullUrl)
  const headers: Record<string, string> = { ...(input.headers ?? {}) }
  const cookie = cookieHeader(input.cookies)
  if (cookie !== '' && !Object.keys(headers).some(key => key.toLowerCase() === 'cookie')) {
    headers.Cookie = cookie
  }
  const encoded = encodeBody({ ...input, method, url: fullUrl })
  const bodyBytes = method === 'GET' || method === 'HEAD'
    ? undefined
    : encoded.bytes
  if (bodyBytes !== undefined) {
    const hasType = Object.keys(headers).some(key => key.toLowerCase() === 'content-type')
    if (!hasType) headers['Content-Type'] = encoded.contentType
    const hasLength = Object.keys(headers).some(key => key.toLowerCase() === 'content-length')
    if (!hasLength) headers['Content-Length'] = String(bodyBytes.length)
  }
  // 默认请求压缩响应并自动解压（Node 的 fetch 行为对齐）。
  const acceptsEncoding = Object.keys(headers).some(key => key.toLowerCase() === 'accept-encoding')
  const httpHeaders = acceptsEncoding ? headers : { ...headers, 'Accept-Encoding': 'gzip, deflate, br' }
  const requestRecord: ApiTestRequestRecord = {
    method,
    url: fullUrl,
    headers: { ...headers },
    ...(input.body !== undefined ? { body: input.body } : {}),
  }
  const timeoutMs = input.timeoutMs !== undefined && input.timeoutMs > 0 ? input.timeoutMs : 20_000
  const started = Date.now()
  const result = await requestWithRedirects(url, method, httpHeaders, bodyBytes, {
    timeoutMs,
    verify: input.verify !== false,
    allowRedirects: input.allowRedirects !== false,
  })
  const elapsed = Date.now() - started
  const responseText = result.body.toString('utf8')
  let body: unknown = responseText
  let error: string | undefined
  const trimmed = responseText.trim()
  if (trimmed !== '' && (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed === 'true' || trimmed === 'false' || trimmed === 'null' || /^-?\d+(\.\d+)?$/.test(trimmed) || trimmed.startsWith('"'))) {
    try {
      body = JSON.parse(trimmed) as unknown
    } catch {
      error = '响应体不是合法 JSON，按文本返回'
    }
  }
  const response: ApiTestResponseRecord = {
    status_code: result.statusCode,
    headers: result.headers,
    cookies: parseSetCookies(result.setCookie),
    body,
    text: responseText.length > MAX_TEXT_CHARS ? responseText.slice(0, MAX_TEXT_CHARS) : responseText,
    elapsed_ms: elapsed,
    content_size: result.body.length,
    ...(error !== undefined ? { error } : {}),
  }
  return { request: requestRecord, response, finalUrl: result.finalUrl }
}

interface RawResponse {
  statusCode: number
  headers: Record<string, string>
  setCookie: string[]
  body: Buffer
  finalUrl: string
}

async function requestWithRedirects(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | undefined,
  options: { timeoutMs: number; verify: boolean; allowRedirects: boolean },
  redirects = 0,
): Promise<RawResponse> {
  const raw = await sendOnce(url, method, headers, body, options)
  const location = raw.headers.location
  const redirecting = options.allowRedirects && redirects < 10 && [301, 302, 303, 307, 308].includes(raw.statusCode) && typeof location === 'string' && location !== ''
  if (!redirecting) return raw
  const nextUrl = new URL(location, url)
  // 303 或 POST 的 301/302 按浏览器语义改成 GET 并丢弃请求体。
  const nextMethod = raw.statusCode === 303 || ([301, 302].includes(raw.statusCode) && method === 'POST') ? 'GET' : method
  const nextBody = nextMethod === 'GET' ? undefined : body
  const nextHeaders: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase()
    if (nextBody === undefined && (lower === 'content-length' || lower === 'content-type')) continue
    nextHeaders[key] = value
  }
  return await requestWithRedirects(nextUrl, nextMethod, nextHeaders, nextBody, options, redirects + 1)
}

function sendOnce(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | undefined,
  options: { timeoutMs: number; verify: boolean },
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:'
    const transport = isHttps ? https : http
    const req = transport.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method,
      headers,
      ...(isHttps ? { rejectUnauthorized: options.verify } : {}),
    }, (res) => {
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total <= MAX_BODY_BYTES) chunks.push(chunk)
      })
      res.on('end', () => {
        const rawBody = Buffer.concat(chunks)
        const decoded = decodeBody(rawBody, res.headers['content-encoding'] ?? '')
        const flat = flattenHeaders(res.headers)
        const setCookieRaw = res.headers['set-cookie']
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: flat,
          setCookie: Array.isArray(setCookieRaw) ? setCookieRaw : [],
          body: decoded,
          finalUrl: url.toString(),
        })
      })
      res.on('error', reject)
    })
    req.setTimeout(options.timeoutMs, () => {
      req.destroy(new Error(`请求超时（${options.timeoutMs} ms）：${url.toString()}`))
    })
    req.on('error', (error) => { reject(error) })
    if (body !== undefined) req.write(body)
    req.end()
  })
}
