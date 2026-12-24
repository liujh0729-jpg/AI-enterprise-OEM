import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { abortReason, recordOf, strOf } from '../core/json.js'
import { fetchWithSelfHeal, retryNote, responseAttempts, SelfHealError } from './self-heal.js'
import { AipddGuidanceError, authFailureMessage } from './toolkit.js'
import { errorOfTask, mimeOf, taskStatusOf } from './result.js'
import type { Context } from '@deepseek-ai/cordis'

export {
  errorOfTask,
  imageResults,
  isTerminalAipddStatus,
  mimeOf,
  outputsDir,
  saveGeneratedBase64,
  saveGeneratedBytes,
  taskIdOf,
  taskStatusOf,
  type ImageResult,
} from './result.js'

export const AIPDD_DEFAULT_BASE_URL = 'https://app.aipdd.work/v1'
export const AIPDD_KEY_REF = 'AIPDD_API_KEY'

export const AIPDD_ENDPOINTS = {
  models: '/models',
  chat: '/chat/completions',
  images: '/images/generations',
  imageEdits: '/images/edits',
  videos: '/videos',
  logs: '/logs',
  speech: '/audio/speech',
  embeddings: '/embeddings',
  systemone: '/systemone',
  transcriptions: '/audio/transcriptions',
} as const

export type AipddModelKind = 'text' | 'image' | 'video' | 'audio' | 'asr' | 'embedding' | 'decision'

export interface AipddModel {
  readonly id: string
  readonly kind: AipddModelKind | 'other'
  readonly endpoints: readonly string[]
}

export interface LocalFile {
  readonly path: string
  readonly name: string
  readonly bytes: Buffer
  readonly mime: string
}

/** Read a JSON array; every non-array becomes empty. */
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function aipddBaseUrl(): string {
  return (process.env.AIPDD_BASE_URL || AIPDD_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
}

export async function resolveAipddKey(ctx: Context): Promise<string> {
  const resolved = await ctx.credentials.resolve(credentialRef(AIPDD_KEY_REF)).catch(() => undefined)
  const key = strOf(resolved?.value).trim()
  if (!key) {
    throw new AipddGuidanceError('尚未配置 AIPDD API Key：请先在「基础设置 → API 聚合设置」（或 设置 → 模型 → AIPDD）填写并验证后重试')
  }
  return key
}

export async function hasAipddKey(ctx: Context): Promise<boolean> {
  try {
    await resolveAipddKey(ctx)
    return true
  } catch {
    return false
  }
}

export interface ApiRequest {
  readonly method?: 'GET' | 'POST' | undefined
  readonly json?: unknown
  readonly form?: FormData | undefined
  readonly signal: AbortSignal
  readonly timeoutMs?: number | undefined
  /** Extra request headers (e.g. `Idempotency-Key`); authorization is never overridable. */
  readonly headers?: Record<string, string> | undefined
}

/** Perform one AIPDD HTTP request with the configured API key and no credential leakage. */
export async function apiResponse(ctx: Context, path: string, request: ApiRequest): Promise<Response> {
  const key = await resolveAipddKey(ctx)
  const timeoutMs = request.timeoutMs ?? 120_000
  const init: RequestInit = {
    method: request.method ?? 'POST',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${key}`,
      ...(request.json === undefined ? {} : { 'content-type': 'application/json' }),
      ...(request.headers ?? {}),
    },
    redirect: 'follow',
  }
  if (request.json !== undefined) init.body = JSON.stringify(request.json)
  else if (request.form !== undefined) init.body = request.form
  try {
    return await fetchWithSelfHeal(`${aipddBaseUrl()}${path}`, init, { signal: request.signal, timeoutMs })
  } catch (error) {
    if (request.signal.aborted) throw request.signal.reason ?? error
    if (error instanceof SelfHealError && error.kind === 'timeout') {
      throw new Error(`AIPDD 请求超时（${Math.round(timeoutMs / 1000)} 秒）${retryNote(error.attempts)}`)
    }
    if (error instanceof SelfHealError) {
      throw new Error(`AIPDD 不可达${retryNote(error.attempts)}：${error.cause instanceof Error ? error.cause.message : String(error.cause)}`)
    }
    throw error
  }
}

export function unwrapEnvelope(value: unknown): unknown {
  const body = recordOf(value)
  if (Object.hasOwn(body, 'code') && Object.hasOwn(body, 'data')) {
    const code = Number(body.code)
    if (code !== 0 && code !== 200) {
      const message = strOf(recordOf(body).message || body.msg).slice(0, 400)
      throw new Error(`AIPDD 返回失败（code=${String(body.code)}）${message ? `：${message}` : ''}`)
    }
    return body.data
  }
  return value
}

function errorDetail(text: string): string {
  try {
    const parsed = recordOf(JSON.parse(text))
    const error = recordOf(parsed.error)
    return strOf(error.message || parsed.message || parsed.error).slice(0, 400)
  } catch {
    return text.trim().slice(0, 400)
  }
}

/** 网关在等待上游时给出的超时状态：请求可能已经被上游处理完。 */
const GATEWAY_TIMEOUT_STATUSES: ReadonlySet<number> = new Set([408, 504, 524])

/**
 * AIPDD HTTP 失败，保留响应头里的追踪与任务标识。
 *
 * 文档规定：遇到 408/5xx 或结果未知时，收到 `X-Task-ID` 可经
 * `GET /v1/logs/{id}`（调用详情）核实结果，`X-Request-ID` 用于排查。
 * 只保留这三个事实，不把响应头整份塞进错误里。
 */
export class AipddHttpError extends Error {
  readonly status: number
  readonly taskId: string
  readonly requestId: string
  readonly detail: string

  constructor(message: string, fields: { status: number; taskId?: string; requestId?: string; detail?: string }) {
    super(message)
    this.name = 'AipddHttpError'
    this.status = fields.status
    this.taskId = fields.taskId ?? ''
    this.requestId = fields.requestId ?? ''
    this.detail = fields.detail ?? ''
  }
}

/** Trace suffix for error text: `X-Task-ID=…，X-Request-ID=…` when the gateway sent them. */
function traceNote(taskId: string, requestId: string): string {
  const parts = [
    taskId ? `X-Task-ID=${taskId}` : '',
    requestId ? `X-Request-ID=${requestId}` : '',
  ].filter(Boolean)
  return parts.length === 0 ? '' : `（${parts.join('，')}）`
}

/** Task id in a 202 `Location` header (`…/images/generations/img_xxx` → `img_xxx`). */
function locationTaskId(location: string): string {
  return location.split('/').filter(Boolean).pop() ?? ''
}

/** Response metadata every AIPDD JSON call carries alongside its body. */
export interface ApiJsonMeta {
  /** HTTP status of the response (200 for sync results, 202 for accepted async tasks). */
  readonly status: number
  /** `X-Task-ID`: the AIPDD call-log id used by `GET /v1/logs/{id}`. */
  readonly taskId: string
  /** `X-Request-ID`: the per-request trace id. */
  readonly requestId: string
  /** `Location` on a 202 accepted task. */
  readonly location: string
  /** `Retry-After` on a 202 accepted task, in seconds. */
  readonly retryAfter: string
}

/** Body plus response metadata from {@link apiJsonWithMeta}. */
export interface ApiJsonResult {
  readonly body: unknown
  readonly meta: ApiJsonMeta
}

/**
 * Perform one AIPDD JSON call and keep the response metadata (`X-Task-ID`,
 * `X-Request-ID`, `Location`, `Retry-After`, HTTP status) beside the body.
 * Failures are the same errors {@link apiJson} throws; `AipddHttpError` keeps
 * the trace ids so callers can query `GET /v1/logs/{X-Task-ID}`.
 */
export async function apiJsonWithMeta(ctx: Context, path: string, request: ApiRequest): Promise<ApiJsonResult> {
  const response = await apiResponse(ctx, path, request)
  const text = await response.text()
  const taskId = (response.headers.get('x-task-id') ?? '').trim()
  const requestId = (response.headers.get('x-request-id') ?? '').trim()
  const location = (response.headers.get('location') ?? '').trim()
  const retryAfter = (response.headers.get('retry-after') ?? '').trim()
  if (response.status === 401 || response.status === 403) {
    throw new AipddGuidanceError(authFailureMessage('AIPDD', path, response.status, errorDetail(text)))
  }
  if (response.status === 402) {
    throw new AipddGuidanceError(`AIPDD ${path} 余额不足（HTTP 402）：${errorDetail(text) || 'Insufficient wallet quota'}。请先到平台充值，或在「应用设置 → API 与平台连接」切换计费/模型后重试`)
  }
  if (!response.ok) {
    const detail = errorDetail(text)
    if (GATEWAY_TIMEOUT_STATUSES.has(response.status)) {
      // 524/504 是 AIPDD 网关等待上游超时，不代表模型没生成：明确说明并提示先确认再重试，避免重复扣费。
      // 有 X-Task-ID 时给出调用日志入口，可据此查回已生成的结果。
      throw new AipddHttpError(
        `AIPDD ${path} 网关超时（HTTP ${response.status}）${retryNote(responseAttempts(response))}${detail ? `：${detail}` : ''}${traceNote(taskId, requestId)}。`
        + (taskId
          ? `上游可能仍在生成或已生成：可凭 X-Task-ID=${taskId} 用 GET /v1/logs/${taskId} 查询结果，确认没有产物后再重试，以免重复计费。`
          : '上游可能仍在生成或已生成：请先到 AIPDD 平台查看生成记录/结果，确认没有产物后再重试，以免重复计费。'),
        { status: response.status, taskId, requestId, detail },
      )
    }
    throw new AipddHttpError(
      `AIPDD ${path} 失败（HTTP ${response.status}）${retryNote(responseAttempts(response))}${detail ? `：${detail}` : ''}${traceNote(taskId, requestId)}`,
      { status: response.status, taskId, requestId, detail },
    )
  }
  const meta: ApiJsonMeta = { status: response.status, taskId, requestId, location, retryAfter }
  if (!text.trim()) return { body: undefined, meta }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`AIPDD ${path} 返回的不是 JSON`)
  }
  const unwrapped = unwrapEnvelope(parsed)
  // 202 异步受理：官方文档要求按 Location 查询；body 缺 id（含空串）时从 Location 末段补上，调用方才能轮询。
  const body = recordOf(unwrapped)
  if (response.status === 202 && !strOf(body.id).trim() && !strOf(body.task_id).trim()) {
    const id = locationTaskId(location)
    if (id) return { body: { ...body, id }, meta }
  }
  return { body: unwrapped, meta }
}

export async function apiJson(ctx: Context, path: string, request: ApiRequest): Promise<unknown> {
  return (await apiJsonWithMeta(ctx, path, request)).body
}

function endpointKind(endpoints: readonly string[]): AipddModelKind | undefined {
  const joined = endpoints.join(' ')
  if (/\/systemone/i.test(joined)) return 'decision'
  if (/\/images/i.test(joined)) return 'image'
  if (/\/videos/i.test(joined)) return 'video'
  if (/\/audio\/transcriptions/i.test(joined)) return 'asr'
  if (/\/audio\/speech/i.test(joined)) return 'audio'
  if (/\/embeddings/i.test(joined)) return 'embedding'
  if (/\/chat\/completions/i.test(joined)) return 'text'
  return undefined
}

function inferKind(id: string, endpoints: readonly string[]): AipddModelKind | undefined {
  const fromEndpoint = endpointKind(endpoints)
  if (fromEndpoint !== undefined) return fromEndpoint
  if (/systemone|decision/i.test(id)) return 'decision'
  if (/whisper|transcrib|\basr\b/i.test(id)) return 'asr'
  if (/embed/i.test(id)) return 'embedding'
  if (/image|dall|flux|seedream|imagen|t2i/i.test(id)) return 'image'
  if (/video|veo|sora|kling|seedance|t2v|i2v/i.test(id)) return 'video'
  if (/tts|speech|audio/i.test(id)) return 'audio'
  if (/chat|llm|gpt|claude|deepseek|qwen|glm|kimi|doubao|hunyuan/i.test(id)) return 'text'
  return undefined
}

export async function listModels(ctx: Context, signal: AbortSignal): Promise<AipddModel[]> {
  const body = recordOf(await apiJson(ctx, AIPDD_ENDPOINTS.models, { method: 'GET', signal, timeoutMs: 30_000 }))
  const entries = array(body.data).length ? array(body.data) : array(body.models)
  return entries.flatMap((entry) => {
    if (typeof entry === 'string') {
      const kind = inferKind(entry, [])
      return kind === undefined ? [] : [{ id: entry, kind, endpoints: [] }]
    }
    const item = recordOf(entry)
    const id = strOf(item.id || item.name).trim()
    if (!id) return []
    const meta = recordOf(item.aipdd)
    const endpoints = array(meta.endpoint).map(value => strOf(value)).filter(Boolean)
    const declared = strOf(meta.kind).trim().toLowerCase()
    const kind: AipddModelKind | 'other' = declared === 'llm' ? 'text'
      : declared === 'decision' ? 'decision'
        : declared === 'text' || declared === 'image' || declared === 'video' || declared === 'audio'
          || declared === 'asr' || declared === 'embedding' ? declared
          : inferKind(id, endpoints) ?? 'other'
    return [{ id, kind, endpoints }]
  })
}

const KIND_ALIASES: Readonly<Record<AipddModelKind, readonly string[]>> = {
  text: ['text', 'llm'],
  image: ['image'],
  video: ['video'],
  audio: ['audio', 'tts'],
  asr: ['asr', 'transcription'],
  embedding: ['embedding'],
  decision: ['decision', 'systemone'],
}

/** Pick an explicit model or the first advertised model matching one capability. */
export async function chooseModel(ctx: Context, kind: AipddModelKind, explicit: unknown, signal: AbortSignal): Promise<string> {
  const requested = strOf(explicit).trim()
  if (requested) return requested
  let models: AipddModel[]
  try {
    models = await listModels(ctx, signal)
  } catch (error) {
    // 授权与额度这类原因自带操作指引，直接透传，别再补一句「显式传 model」把人带偏。
    if (error instanceof AipddGuidanceError) throw error
    throw new Error(`无法读取 AIPDD 模型目录来自动选择模型，请显式传 model。${error instanceof Error ? ` ${error.message}` : ''}`)
  }
  const aliases = KIND_ALIASES[kind]
  const match = models.find(model => aliases.includes(model.kind))
  if (match !== undefined) return match.id
  const ids = models.map(model => model.id).slice(0, 20).join(', ')
  throw new Error(`AIPDD 模型目录里没有 ${kind} 能力模型，请显式传 model。可用模型：${ids || '（空）'}`)
}

export function extractUrl(value: unknown): string | undefined {
  const body = recordOf(value)
  const dataObject = recordOf(body.data)
  const resultObject = recordOf(body.result)
  const candidates = [
    body.url, body.video_url, body.audio_url, body.output_url, body.file_url, body.output,
    dataObject.url, dataObject.result_url, dataObject.output, dataObject.video_url, dataObject.audio_url,
    resultObject.url, resultObject.result_url, resultObject.output,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) return candidate
  }
  // data.metadata.urls（new-api 文档里的异步任务结果形态）与 data[].url / data[] 字符串。
  const metadataUrls = array(recordOf(dataObject.metadata).urls)
  for (const candidate of metadataUrls) {
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) return candidate
  }
  for (const candidate of array(dataObject.output)) {
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) return candidate
  }
  const data = array(body.data)
  for (const item of data) {
    const url = typeof item === 'string' ? item : recordOf(item).url
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return url
  }
  return undefined
}

/** 一次调用详情查询得到的输出 URL 集合。 */
export interface RecoveredOutputs {
  /** 调用状态（小写）：queued/running/succeeded/failed/cancelled/unknown。 */
  readonly status: string
  /** outputs[].kind==='image' 的图片地址，按返回顺序。 */
  readonly urls: readonly string[]
}

/** 从调用详情响应里读状态与输出 URL（outputs[].url 与 content.output[].url 都认）。 */
export function outputsOfLogDetail(body: unknown): RecoveredOutputs {
  const data = recordOf(recordOf(body).data)
  const status = strOf(data.status).trim().toLowerCase()
  const urls: string[] = []
  const push = (value: unknown): void => {
    if (typeof value === 'string' && /^https?:\/\//i.test(value) && !urls.includes(value)) urls.push(value)
  }
  for (const item of array(data.outputs)) push(recordOf(item).url)
  for (const item of array(recordOf(data.content).output)) push(recordOf(item).url)
  return { status, urls }
}

/**
 * 用响应头 `X-Task-ID` 到调用详情 `GET /v1/logs/{id}` 查回结果。
 *
 * AIPDD 文档：超时或 5xx 时上游可能已生成，带上 `X-Task-ID` 可查询状态与输出，
 * 确认失败前勿重发。这里轮询到终态（succeeded/failed/cancelled/unknown）或超时，
 * 成功时返回图片 URL；查不到返回 null，由调用方抛出带 task id 的原始错误。
 * @param ctx - 宿主上下文。
 * @param logId - 响应头 `X-Task-ID` 的值。
 * @param signal - 取消信号。
 * @param waitMs - 最长等待毫秒，默认 5 分钟。
 * @returns 查到的状态与图片 URL；记录不存在或超时返回 null。
 */
export async function recoverImagesByLogId(
  ctx: Context,
  logId: string,
  signal: AbortSignal,
  waitMs = 5 * 60 * 1000,
): Promise<RecoveredOutputs | null> {
  const id = logId.trim()
  if (!id) return null
  const deadline = Date.now() + Math.max(0, waitMs)
  let last: RecoveredOutputs | null = null
  for (;;) {
    if (signal.aborted) return null
    let body: unknown
    try {
      body = await apiJson(ctx, `${AIPDD_ENDPOINTS.logs}/${encodeURIComponent(id)}`, {
        method: 'GET', signal, timeoutMs: 30_000,
      })
    } catch {
      // 记录不存在（404）、无权限或暂不可达：带着 null 回去，调用方仍报原始错误。
      return null
    }
    last = outputsOfLogDetail(body)
    if (last.urls.length > 0 || ['succeeded', 'failed', 'cancelled', 'unknown'].includes(last.status)) return last
    if (Date.now() >= deadline) return last
    try {
      await sleep(Math.min(3_000, Math.max(250, deadline - Date.now())), signal)
    } catch {
      return last
    }
  }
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

export interface PollResult {
  readonly taskId: string
  readonly status: string
  readonly url?: string
  readonly body: unknown
}

/** Poll an asynchronous image/video/speech task without hiding a still-running handle. */
export async function pollTask(
  ctx: Context,
  basePath: string,
  taskId: string,
  signal: AbortSignal,
  waitMs = 120_000,
  intervalMs = 3_000,
): Promise<PollResult> {
  const deadline = Date.now() + Math.max(0, waitMs)
  let body: unknown
  do {
    body = await apiJson(ctx, `${basePath}/${encodeURIComponent(taskId)}`, { method: 'GET', signal, timeoutMs: 45_000 })
    const url = extractUrl(body)
    const status = taskStatusOf(body) || (url === undefined ? 'processing' : 'completed')
    // 成功终态：有 URL 就带上；文档状态是 SUCCEEDED（大写）任务查询返回 200 时也要识别。
    if (url !== undefined) return { taskId, status, url, body }
    if (status === 'succeeded' || status === 'success' || status === 'completed') {
      return { taskId, status, body }
    }
    if (['failed', 'error', 'cancelled', 'canceled', 'expired', 'unknown'].includes(status)) {
      throw new Error(`AIPDD 任务 ${taskId} ${status}${errorOfTask(body) ? `：${errorOfTask(body)}` : ''}`)
    }
    if (Date.now() >= deadline) return { taskId, status: status || 'processing', body }
    await sleep(Math.min(intervalMs, Math.max(250, deadline - Date.now())), signal)
  } while (true)
}

export interface TranscriptionPollResult {
  readonly taskId: string
  readonly status: string
  readonly text: string
  readonly body: unknown
}

/**
 * Poll an asynchronous transcription task (official docs: shared-compute `funasr-c` returns
 * HTTP 202 `{id,status:"queued"}`; query `GET /v1/audio/transcriptions/{id}`; statuses
 * queued/running/checking/succeeded/failed/expired; read `text` on success).
 */
export async function pollTranscription(
  ctx: Context,
  basePath: string,
  taskId: string,
  signal: AbortSignal,
  waitMs = 300_000,
  intervalMs = 3_000,
): Promise<TranscriptionPollResult> {
  const deadline = Date.now() + Math.max(0, waitMs)
  let body: unknown
  do {
    body = await apiJson(ctx, `${basePath}/${encodeURIComponent(taskId)}`, { method: 'GET', signal, timeoutMs: 45_000 })
    const record = recordOf(body)
    const text = strOf(record.text || record.transcript).trim()
    const status = taskStatusOf(body) || (text ? 'succeeded' : 'processing')
    if (text) return { taskId, status, text, body }
    if (['failed', 'error', 'cancelled', 'canceled', 'expired'].includes(status)) {
      throw new Error(`AIPDD 转写任务 ${taskId} ${status}${errorOfTask(body) ? `：${errorOfTask(body)}` : ''}`)
    }
    if (Date.now() >= deadline) return { taskId, status: status || 'processing', text: '', body }
    await sleep(Math.min(intervalMs, Math.max(250, deadline - Date.now())), signal)
  } while (true)
}

export async function readLocalFile(raw: unknown, maxBytes: number, label: string): Promise<LocalFile> {
  const text = strOf(raw).trim()
  if (!text) throw new Error(`请提供${label}的本地路径`)
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) throw new Error(`${label}只接受本机文件路径，不接受网址`)
  if (!isAbsolute(text)) throw new Error(`${label}必须使用绝对路径`)
  const path = resolve(text)
  const info = await stat(path).catch(() => undefined)
  if (info === undefined || !info.isFile()) throw new Error(`${label}不存在：${path}`)
  if (info.size > maxBytes) throw new Error(`${label}超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限`)
  return { path, name: path.split(/[\\/]/).pop() || 'file', bytes: await readFile(path), mime: mimeOf(path) }
}
