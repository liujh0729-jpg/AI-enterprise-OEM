import {
  type ComputeModel,
  type ComputeModelKind,
  type ComputeSourceConfig,
  modelKindFromId,
} from './sources.js'
import { abortReason, recordOf, strOf } from '../../core/json.js'
import { fetchWithSelfHeal, retryNote, responseAttempts, SelfHealError } from '../self-heal.js'
import { AipddGuidanceError, authFailureMessage } from '../toolkit.js'

const KIND_ENDPOINTS: Readonly<Record<ComputeModelKind, readonly string[]>> = {
  text: ['/chat/completions', '/responses'],
  image: ['/images/generations', '/images/edits'],
  video: ['/videos'],
  audio: ['/audio/speech'],
  asr: ['/audio/transcriptions'],
  embedding: ['/embeddings'],
  rerank: ['/rerank'],
  other: [],
}

/** Read a JSON array; every non-array becomes empty. */
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function endpointPath(raw: string): string {
  let path = strOf(raw).trim()
  if (!path) throw new Error('请提供接口路径')
  if (!path.startsWith('/') || path.startsWith('//') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) {
    throw new Error('接口路径必须是相对路径，例如 /chat/completions 或 /videos/{id}')
  }
  if (path.split('/').includes('..')) throw new Error('接口路径不能包含 ..')
  if (path === '/v1') return '/'
  if (path.startsWith('/v1/')) path = path.slice(3)
  return path
}

function errorDetail(text: string): string {
  try {
    const parsed = recordOf(JSON.parse(text))
    // 官方文档：video / speech job / log 的 error 是 `{ code, message }` 对象，code 与 message 都要保留。
    const nested = recordOf(parsed.error)
    const code = strOf(nested.code).trim()
    const message = strOf(nested.message || parsed.message).trim()
    const detail = message && code ? `${message}（${code}）` : message || code || strOf(parsed.error)
    return detail.slice(0, 400)
  } catch {
    return text.trim().slice(0, 400)
  }
}

export interface ComputeCall {
  readonly method?: 'GET' | 'POST' | undefined
  readonly json?: unknown
  readonly form?: FormData | undefined
  readonly signal: AbortSignal
  readonly timeoutMs?: number | undefined
  /** Total attempts including the first; callers that bill per request cap it at 2. */
  readonly attempts?: number | undefined
  /** Extra request headers, merged over the auth defaults; lower-cased on send. */
  readonly headers?: Readonly<Record<string, string>> | undefined
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 5

/** 查询串只带能无损转成文本的标量；对象与空值留给请求体。 */
function isQueryScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

async function request(source: ComputeSourceConfig, path: string, init: ComputeCall): Promise<Response> {
  const timeoutMs = init.timeoutMs ?? 120_000
  const headers: Record<string, string> = {
    accept: 'application/json',
    authorization: `Bearer ${source.key}`,
  }
  if (source.id === 'plaza') headers['x-api-key'] = source.key
  for (const [name, value] of Object.entries(init.headers ?? {})) {
    headers[name.toLowerCase()] = value
  }
  let method = init.method ?? 'POST'
  let target = new URL(`${source.baseUrl}${endpointPath(path)}`)
  let body: BodyInit | undefined
  if (init.json !== undefined) {
    // GET/HEAD 不能带请求体：json 参数改为查询串。
    if (method === 'GET') {
      for (const [key, value] of Object.entries(init.json as Record<string, unknown>)) {
        if (!isQueryScalar(value)) continue
        target.searchParams.set(key, String(value))
      }
    } else {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(init.json)
    }
  } else if (init.form !== undefined) {
    body = init.form
  }
  try {
    for (let redirects = 0; ; redirects += 1) {
      if (init.signal.aborted) throw init.signal.reason
      const response = await fetchWithSelfHeal(target.toString(), {
        method,
        headers,
        redirect: 'manual',
        ...(body === undefined ? {} : { body }),
      }, { signal: init.signal, timeoutMs, ...(init.attempts === undefined ? {} : { attempts: init.attempts }) })
      if (!REDIRECT_STATUSES.has(response.status)) return response
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) return response
      if (redirects >= MAX_REDIRECTS) throw new Error(`${source.label}请求重定向次数过多`)
      const next = new URL(location, target)
      if ((next.protocol !== 'http:' && next.protocol !== 'https:') || next.origin !== target.origin || next.username || next.password) {
        throw new Error(`${source.label}请求被重定向到不受信任的地址，已阻止凭据外发`)
      }
      target = next
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        method = 'GET'
        body = undefined
        delete headers['content-type']
      }
    }
  } catch (error) {
    if (init.signal.aborted) throw init.signal.reason ?? error
    if (error instanceof SelfHealError && error.kind === 'timeout') {
      throw new Error(`${source.label}请求超时（${Math.round(timeoutMs / 1000)} 秒）${retryNote(error.attempts)}`)
    }
    if (error instanceof SelfHealError) {
      throw new Error(`${source.label}不可达${retryNote(error.attempts)}：${error.cause instanceof Error ? error.cause.message : String(error.cause)}`)
    }
    throw error
  }
}

export async function computeJson(source: ComputeSourceConfig, path: string, init: ComputeCall): Promise<unknown> {
  const response = await request(source, path, init)
  const text = await response.text()
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new AipddGuidanceError(authFailureMessage(source.label, path, response.status, errorDetail(text)))
    }
    throw new Error(`${source.label} ${path} 失败（HTTP ${response.status}）${retryNote(responseAttempts(response))}${errorDetail(text) ? `：${errorDetail(text)}` : ''}`)
  }
  if (!text.trim()) return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${source.label} ${path} 返回的不是 JSON`)
  }
}

export async function computeResponse(source: ComputeSourceConfig, path: string, init: ComputeCall): Promise<Response> {
  return request(source, path, init)
}

function kindFromEndpoints(endpoints: readonly string[]): ComputeModelKind | undefined {
  for (const [kind, known] of Object.entries(KIND_ENDPOINTS) as Array<[ComputeModelKind, readonly string[]]>) {
    if (kind !== 'other' && endpoints.some(endpoint => known.includes(endpoint))) return kind
  }
  return undefined
}

export async function listComputeModels(source: ComputeSourceConfig, signal: AbortSignal): Promise<ComputeModel[]> {
  const body = recordOf(await computeJson(source, '/models', { method: 'GET', signal, timeoutMs: 30_000 }))
  return array(body.data).flatMap((entry) => {
    if (typeof entry === 'string') {
      if (!entry.trim()) return []
      return [{ id: entry, kind: modelKindFromId(entry), ownedBy: '', displayName: entry, endpoints: [] }]
    }
    const item = recordOf(entry)
    const id = strOf(item.id || item.name).trim()
    if (!id) return []
    const endpoints = array(item.endpoints).map(value => strOf(value)).filter(Boolean)
    return [{
      id,
      kind: kindFromEndpoints(endpoints) ?? modelKindFromId(id),
      ownedBy: strOf(item.owned_by || item.ownedBy),
      displayName: strOf(item.display_name) || strOf(item.displayName) || id,
      endpoints,
      ...(item.billing_unit ? { billingUnit: strOf(item.billing_unit) } : {}),
      ...(item.discount_rate === undefined ? {} : { discountRate: Number(item.discount_rate) }),
    }]
  })
}

function modelSupports(model: ComputeModel, endpoint: string): boolean {
  return model.endpoints.length === 0 || model.endpoints.includes(endpoint)
}

/** Pick an explicit model or the first model advertising the requested capability. */
export async function chooseComputeModel(
  source: ComputeSourceConfig,
  kind: ComputeModelKind,
  explicit: unknown,
  signal: AbortSignal,
  endpoint?: string,
): Promise<string> {
  const requested = strOf(explicit).trim()
  const models = await listComputeModels(source, signal).catch(() => [] as ComputeModel[])
  if (requested) {
    const found = models.find(model => model.id === requested)
    if (found && endpoint && !modelSupports(found, endpoint)) {
      throw new Error(`${source.label} 的模型 ${requested} 不支持 ${endpoint}，可用端点：${found.endpoints.join('、') || '未声明'}`)
    }
    return requested
  }
  const match = models.find(model => model.kind === kind && (!endpoint || modelSupports(model, endpoint)))
  if (match !== undefined) return match.id
  const ids = models.filter(model => model.kind === kind).map(model => model.id).slice(0, 20).join(', ')
  throw new Error(`${source.label} 没有可用的 ${kind} 模型，请显式传 model。可用模型：${ids || '（空）'}`)
}

export function textOfChat(value: unknown): string {
  const body = recordOf(value)
  const choice = recordOf(array(body.choices)[0])
  const message = recordOf(choice.message)
  const content = message.content ?? choice.text ?? body.output_text
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => {
      const item = recordOf(part)
      return item.type === 'text' ? strOf(item.text) : ''
    }).join('')
  }
  return ''
}

export function taskIdOf(value: unknown): string | undefined {
  const body = recordOf(value)
  const id = strOf(body.task_id || body.taskId || body.id).trim()
  return id || undefined
}

export function statusOf(value: unknown): string {
  const body = recordOf(value)
  return strOf(body.status || body.state || body.phase).trim().toLowerCase()
}

export function urlOf(value: unknown, depth: number = 0): string | undefined {
  if (depth > 6) return undefined
  if (typeof value === 'string') return /^https?:\/\//i.test(value) ? value : undefined
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = urlOf(item, depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  const body = recordOf(value)
  for (const key of ['url', 'video_url', 'audio_url', 'image_url', 'output_url', 'file_url']) {
    const candidate = body[key]
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) return candidate
  }
  for (const child of Object.values(body)) {
    const found = urlOf(child, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolveSleep, rejectSleep) => {
    if (signal.aborted) {
      rejectSleep(abortReason(signal))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolveSleep()
    }, ms)
    const abort = (): void => {
      clearTimeout(timer)
      rejectSleep(abortReason(signal))
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

export async function pollComputeTask(
  source: ComputeSourceConfig,
  taskId: string,
  signal: AbortSignal,
  waitMs: number,
  intervalMs = 5_000,
  basePath = '/videos',
): Promise<{ status: string; url?: string; response: unknown }> {
  const deadline = Date.now() + Math.max(0, waitMs)
  const url = `${basePath}/${encodeURIComponent(taskId)}`
  do {
    const response = await computeJson(source, url, { method: 'GET', signal, timeoutMs: 45_000 })
    // 官方文档：图片任务状态为大写（SUBMITTING/QUEUED/IN_PROGRESS/SUCCEEDED/FAILED/UNKNOWN），视频为小写，统一小写比较与返回。
    const status = statusOf(response)
    const found = urlOf(response)
    if (found !== undefined) return { status: status || 'completed', url: found, response }
    if (status === 'succeeded' || status === 'success' || status === 'completed') {
      return { status, response }
    }
    if (['failed', 'error', 'cancelled', 'canceled', 'expired', 'unknown'].includes(status)) {
      const detail = errorDetail(JSON.stringify(response))
      throw new Error(`${source.label} 任务 ${taskId} ${status}${detail ? `：${detail}` : ''}`)
    }
    if (Date.now() >= deadline) return { status: status || 'processing', response }
    await sleep(Math.min(intervalMs, Math.max(500, deadline - Date.now())), signal)
  } while (true)
}

/**
 * Poll an asynchronous transcription task (official docs: funasr-c returns HTTP 202
 * `{id,status:"queued"}`, query `GET /v1/audio/transcriptions/{id}`, read `text` when succeeded).
 */
export async function pollComputeTranscription(
  source: ComputeSourceConfig,
  taskId: string,
  signal: AbortSignal,
  waitMs: number,
  intervalMs = 3_000,
): Promise<{ status: string; text: string; response: unknown }> {
  const deadline = Date.now() + Math.max(0, waitMs)
  const url = `/audio/transcriptions/${encodeURIComponent(taskId)}`
  do {
    const response = await computeJson(source, url, { method: 'GET', signal, timeoutMs: 45_000 })
    const record = recordOf(response)
    const text = strOf(record.text || record.transcript).trim()
    const status = statusOf(response) || (text ? 'succeeded' : 'processing')
    if (text) return { status, text, response }
    if (['failed', 'error', 'cancelled', 'canceled', 'expired'].includes(status)) {
      const detail = errorDetail(JSON.stringify(response))
      throw new Error(`${source.label} 转写任务 ${taskId} ${status}${detail ? `：${detail}` : ''}`)
    }
    if (Date.now() >= deadline) return { status: status || 'processing', text: '', response }
    await sleep(Math.min(intervalMs, Math.max(500, deadline - Date.now())), signal)
  } while (true)
}
