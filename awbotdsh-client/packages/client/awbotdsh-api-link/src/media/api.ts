import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { fetchWithSelfHeal, retryNote, responseAttempts, SelfHealError } from './self-heal.js'
import { abortReason, AipddGuidanceError, authFailureMessage, strOf } from './tool-kit.js'
import type { Context } from '@deepseek-ai/cordis'


export const AIPDD_DEFAULT_BASE_URL = 'https://app.aipdd.work/v1'
export const AIPDD_KEY_REF = 'AIPDD_API_KEY'

export const AIPDD_ENDPOINTS = {
  models: '/models',
  chat: '/chat/completions',
  images: '/images/generations',
  imageEdits: '/images/edits',
  videos: '/videos',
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

type JsonObject = Record<string, unknown>

function object(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : {}
}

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
  const body = object(value)
  if (Object.hasOwn(body, 'code') && Object.hasOwn(body, 'data')) {
    const code = Number(body.code)
    if (code !== 0 && code !== 200) {
      const message = strOf(object(body).message || body.msg).slice(0, 400)
      throw new Error(`AIPDD 返回失败（code=${String(body.code)}）${message ? `：${message}` : ''}`)
    }
    return body.data
  }
  return value
}

function errorDetail(text: string): string {
  try {
    const parsed = object(JSON.parse(text))
    const error = object(parsed.error)
    return strOf(error.message || parsed.message || parsed.error).slice(0, 400)
  } catch {
    return text.trim().slice(0, 400)
  }
}

export async function apiJson(ctx: Context, path: string, request: ApiRequest): Promise<unknown> {
  const response = await apiResponse(ctx, path, request)
  const text = await response.text()
  if (response.status === 401 || response.status === 403) {
    throw new AipddGuidanceError(authFailureMessage('AIPDD', path, response.status, errorDetail(text)))
  }
  if (response.status === 402) {
    throw new AipddGuidanceError(`AIPDD ${path} 余额不足（HTTP 402）：${errorDetail(text) || 'Insufficient wallet quota'}。请先到平台充值，或在「应用设置 → API 与平台连接」切换计费/模型后重试`)
  }
  if (!response.ok) throw new Error(`AIPDD ${path} 失败（HTTP ${response.status}）${retryNote(responseAttempts(response))}${errorDetail(text) ? `：${errorDetail(text)}` : ''}`)
  if (!text.trim()) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`AIPDD ${path} 返回的不是 JSON`)
  }
  return unwrapEnvelope(parsed)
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
  const body = object(await apiJson(ctx, AIPDD_ENDPOINTS.models, { method: 'GET', signal, timeoutMs: 30_000 }))
  const entries = array(body.data).length ? array(body.data) : array(body.models)
  return entries.flatMap((entry) => {
    if (typeof entry === 'string') {
      const kind = inferKind(entry, [])
      return kind === undefined ? [] : [{ id: entry, kind, endpoints: [] }]
    }
    const item = object(entry)
    const id = strOf(item.id || item.name).trim()
    if (!id) return []
    const meta = object(item.aipdd)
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
  const body = object(value)
  const candidates = [
    body.url, body.video_url, body.audio_url, body.output_url, body.file_url, body.output,
    object(body.data).url, object(body.result).url, object(body.result).output,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) return candidate
  }
  const data = array(body.data)
  for (const item of data) {
    const url = typeof item === 'string' ? item : object(item).url
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return url
  }
  return undefined
}

export interface ImageResult {
  readonly url?: string
  readonly b64?: string
}

export function imageResults(value: unknown): ImageResult[] {
  const body = object(value)
  const entries = Array.isArray(value) ? value
    : array(body.data).length ? array(body.data)
      : array(body.images).length ? array(body.images)
        : [body]
  const results: ImageResult[] = []
  for (const entry of entries) {
    if (typeof entry === 'string') {
      if (/^https?:\/\//i.test(entry)) results.push({ url: entry })
      continue
    }
    const item = object(entry)
    const url = strOf(item.url || item.image_url).trim()
    const b64 = strOf(item.b64_json || item.b64 || item.base64).trim()
    if (/^https?:\/\//i.test(url)) results.push({ url })
    else if (b64) results.push({ b64 })
  }
  return results
}

export function taskIdOf(value: unknown): string | undefined {
  const body = object(value)
  const id = strOf(body.task_id || body.taskId || body.id).trim()
  return id || undefined
}

export function taskStatusOf(value: unknown): string {
  const body = object(value)
  return strOf(body.status || body.state || body.phase).trim().toLowerCase()
}

export function errorOfTask(value: unknown): string {
  const body = object(value)
  return strOf(body.error || body.message || body.reason).trim().slice(0, 400)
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

/** Poll an asynchronous image/video task without hiding a still-running handle. */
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
    if (url !== undefined) return { taskId, status, url, body }
    if (['failed', 'error', 'cancelled', 'canceled', 'expired'].includes(status)) {
      throw new Error(`AIPDD 任务 ${taskId} ${status}${errorOfTask(body) ? `：${errorOfTask(body)}` : ''}`)
    }
    if (Date.now() >= deadline) return { taskId, status: status || 'processing', body }
    await sleep(Math.min(intervalMs, Math.max(250, deadline - Date.now())), signal)
  } while (true)
}

function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function outputsDir(): string {
  return join(dshHome(), 'awbotdsh-aipdd', 'outputs')
}

export async function saveGeneratedBytes(bytes: Uint8Array, extension: string): Promise<string> {
  const dir = outputsDir()
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${randomUUID()}.${extension.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin'}`)
  await writeFile(path, bytes)
  return path
}

export async function saveGeneratedBase64(value: string, extension: string): Promise<string> {
  return saveGeneratedBytes(new Uint8Array(Buffer.from(value, 'base64')), extension)
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
}

export function mimeOf(path: string): string {
  return MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? 'application/octet-stream'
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
