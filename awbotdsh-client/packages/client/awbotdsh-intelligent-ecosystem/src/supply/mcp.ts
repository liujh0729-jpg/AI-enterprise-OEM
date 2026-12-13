import { platformMcpUrl } from './key.ts'
import {
  SupplyKeyInvalidError,
  SupplyPlatformError,
  SupplyUnavailableError,
  errorMessage,
} from './errors.ts'

const MAX_BODY_BYTES = 2_000_000
const READ_TIMEOUT_MS = 30_000
const WRITE_TIMEOUT_MS = 90_000
const CLIENT_NAME = 'awbotdsh-supply'
const CLIENT_VERSION = '0.1.0'
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const

export interface McpToolResult {
  data: Record<string, unknown>
  text: string
  isError: boolean
}

function asRecord (value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function signalOf (parent: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new Error('timeout')) }, timeoutMs)
  const dispose = (): void => { clearTimeout(timer) }
  if (!parent) return { signal: controller.signal, dispose }
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([parent, controller.signal]), dispose }
  }
  const abort = (): void => { controller.abort(parent.reason) }
  if (parent.aborted) abort()
  else parent.addEventListener('abort', abort, { once: true })
  return { signal: controller.signal, dispose: () => { clearTimeout(timer); parent.removeEventListener('abort', abort) } }
}

function parseTextContent (result: Record<string, unknown>): Record<string, unknown> | undefined {
  const content = Array.isArray(result.content) ? result.content : []
  for (const item of content) {
    const row = asRecord(item)
    if (row?.type !== 'text') continue
    const text = typeof row.text === 'string' ? row.text : ''
    if (!text.trim()) continue
    try {
      return asRecord(JSON.parse(text))
    } catch {
      return { text }
    }
  }
  return undefined
}

function unwrapRpc (message: Record<string, unknown>): Record<string, unknown> {
  const error = asRecord(message.error)
  if (error) {
    const detail = typeof error.message === 'string' ? error.message : ''
    const code = Number(error.code)
    if (code === 401 || code === 403) throw new SupplyKeyInvalidError()
    throw new SupplyPlatformError(`AIworkin MCP 返回错误${detail ? `：${detail.slice(0, 300)}` : ''}`)
  }
  const result = asRecord(message.result)
  return result ?? {}
}

/** JSON-RPC 批量响应里只认与本次请求 id 相同的那条。 */
function pickById (parsed: unknown, id: number): unknown {
  if (!Array.isArray(parsed)) return parsed
  for (const item of parsed as unknown[]) {
    if (Number(asRecord(item)?.id) === id) return item
  }
  return undefined
}

/** SSE 里可能先给初始化事件、再给目标响应；只认与本次请求 id 相同的那条。 */
function readSse (raw: string, id: number): Record<string, unknown> | undefined {
  let found: Record<string, unknown> | undefined
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) continue
    const data = trimmed.slice(5).trim()
    if (!data || data === '[DONE]') continue
    try {
      const parsed: unknown = JSON.parse(data)
      const record = asRecord(pickById(parsed, id))
      if (record) found = record
    } catch (error) {
      /* 忽略非 JSON 的心跳/注释帧 */
      void error
    }
  }
  return found
}

function toolPayload (result: Record<string, unknown>): McpToolResult {
  const structured = asRecord(result.structuredContent)
  const parsed = structured ?? parseTextContent(result)
  const isError = result.isError === true
  const code = typeof parsed?.code === 'string' ? parsed.code : ''
  const message = typeof parsed?.message === 'string' ? parsed.message : ''
  if (isError || (code && code !== 'OK')) {
    throw new SupplyPlatformError(
      `AIworkin 拒绝该操作${message ? `：${message.slice(0, 300)}` : code ? `（${code}）` : ''}`,
    )
  }
  const content = Array.isArray(result.content) ? result.content : []
  const text = content
    .map((item) => {
      const row = asRecord(item)
      return row?.type === 'text' && typeof row.text === 'string' ? row.text : ''
    })
    .filter(Boolean)
    .join('\n')
  return { data: parsed ?? {}, text, isError }
}

/** Streamable HTTP MCP：一次操作一条会话，结束后释放。 */
export class SupplyMcp {
  private sessionId = ''
  private protocolVersion: string = PROTOCOL_VERSIONS[0]
  private nextId = 1
  private initialized = false

  constructor (
    private readonly apiKey: string,
    private readonly options: { signal?: AbortSignal } = {},
  ) {}

  async callTool (name: string, args: Record<string, unknown>, write = false): Promise<McpToolResult> {
    await this.ensureInitialized()
    const result = await this.request('tools/call', { name, arguments: args }, write ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS)
    return toolPayload(result)
  }

  private async ensureInitialized (): Promise<void> {
    if (this.initialized) return
    let lastError: unknown
    for (const version of PROTOCOL_VERSIONS) {
      try {
        this.protocolVersion = version
        await this.request('initialize', {
          protocolVersion: version,
          capabilities: {},
          clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
        }, READ_TIMEOUT_MS)
        await this.notify('notifications/initialized')
        this.initialized = true
        return
      } catch (error) {
        lastError = error
        if (error instanceof SupplyKeyInvalidError) throw error
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new SupplyUnavailableError('无法与 AIworkin MCP 建立会话')
  }

  private async notify (method: string): Promise<void> {
    const controller = signalOf(this.options.signal, READ_TIMEOUT_MS)
    try {
      const response = await fetch(platformMcpUrl(), {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ jsonrpc: '2.0', method }),
        signal: controller.signal,
        redirect: 'manual',
      })
      const session = response.headers.get('mcp-session-id')
      if (session) this.sessionId = session
      await response.body?.cancel().catch(() => undefined)
    } catch (error) {
      /* 初始化通知失败不影响后续 tools/call；服务端会按无状态处理 */
      void error
    } finally {
      controller.dispose()
    }
  }

  private headers (): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${this.apiKey}`,
      ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      'MCP-Protocol-Version': this.protocolVersion,
    }
  }

  private async request (method: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const id = this.nextId++
    const controller = signalOf(this.options.signal, timeoutMs)
    try {
      const response = await fetch(platformMcpUrl(), {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: controller.signal,
        redirect: 'manual',
      })
      const session = response.headers.get('mcp-session-id')
      if (session) this.sessionId = session
      if (response.status >= 300 && response.status < 400) {
        throw new SupplyPlatformError('AIworkin MCP 返回跳转，已拒绝跟随')
      }
      if (response.status === 401 || response.status === 403) throw new SupplyKeyInvalidError()
      if (response.status === 503) {
        const detail = await response.text().catch(() => '')
        throw new SupplyUnavailableError(detail.includes('MCP_AUTHORITY_UNAVAILABLE')
          ? 'AIworkin 权限服务暂时不可用（MCP_AUTHORITY_UNAVAILABLE）。浏览公开需求池不受影响；发布、匹配等操作请稍后重试'
          : 'AIworkin MCP 服务暂时不可用（上游 HTTP 503），请稍后重试')
      }
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new SupplyPlatformError(`AIworkin MCP 返回 HTTP ${response.status}${detail ? `：${detail.slice(0, 200)}` : ''}`)
      }
      const raw = await response.text()
      if (raw.length > MAX_BODY_BYTES) throw new SupplyPlatformError('AIworkin MCP 返回内容超过大小上限')
      if (!raw.trim()) return {}
      const type = response.headers.get('content-type') || ''
      if (type.includes('text/event-stream')) {
        const message = readSse(raw, id)
        if (!message) throw new SupplyPlatformError('AIworkin MCP 未返回本次请求的结果')
        return unwrapRpc(message)
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new SupplyPlatformError('AIworkin MCP 返回的不是合法 JSON')
      }
      const record = asRecord(pickById(parsed, id))
      if (!record) throw new SupplyPlatformError('AIworkin MCP 返回了无法识别的报文')
      return unwrapRpc(record)
    } catch (error) {
      if (error instanceof SupplyKeyInvalidError || error instanceof SupplyPlatformError
        || error instanceof SupplyUnavailableError) throw error
      if (controller.signal.aborted) throw new SupplyUnavailableError('AIworkin MCP 请求超时')
      throw new SupplyUnavailableError(`AIworkin 平台不可达：${errorMessage(error)}`)
    } finally {
      controller.dispose()
    }
  }
}

/** 用候选 Key 做一次只读调用，保存前真实验证；失败时不会写入凭据。 */
