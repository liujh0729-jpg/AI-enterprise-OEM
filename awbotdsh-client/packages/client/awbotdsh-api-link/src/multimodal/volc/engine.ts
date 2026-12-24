import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { isAbsolute, resolve } from 'node:path'
import { abortReason, recordOf, strOf } from '../../core/json.js'
import { MEDIAKIT_API_KEY_REF, MEDIAKIT_LEGACY_API_KEY_REF, resolveMediaKitKey } from '../../models/mediakit.js'
import { fetchWithSelfHeal, retryNote, responseAttempts, SelfHealError } from '../self-heal.js'
import type { Context } from '@deepseek-ai/cordis'

export const VOLC_MEDIAKIT_DEFAULT_BASE_URL = 'https://mediakit.cn-beijing.volces.com/api/v1'
/** 旧部署的解析顺序；提供商档案声明了引用时它排在最前面（见 `resolveMediaKitKey`）。 */
export const VOLC_MEDIAKIT_KEY_REFS = [MEDIAKIT_API_KEY_REF, MEDIAKIT_LEGACY_API_KEY_REF] as const

export const VOLC_ENDPOINTS = {
  uploadRequest: '/tools-sync/request-media-upload-url',
  enhanceVideo: '/tools/enhance-video',
  enhanceVideoGenerative: '/tools/enhance-video-generative',
  maasProxy: '/tools/call-maas-proxy',
  tasks: '/tasks',
  cancel: '/tasks/terminate',
} as const

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv',
  '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

function mimeForPath(path: string): string {
  const index = path.lastIndexOf('.')
  return index < 0 ? 'application/octet-stream' : MIME_BY_EXTENSION[path.slice(index).toLowerCase()] ?? 'application/octet-stream'
}

type JsonObject = Record<string, unknown>

/** Read a JSON array; every non-array becomes empty. */
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function volcBaseUrl(): string {
  return (process.env.VOLCENGINE_MEDIAKIT_BASE_URL || VOLC_MEDIAKIT_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
}

export async function resolveVolcKey(ctx: Context): Promise<string> {
  return (await resolveMediaKitKey(ctx)).value
}

export async function hasVolcKey(ctx: Context): Promise<boolean> {
  try {
    await resolveVolcKey(ctx)
    return true
  } catch {
    return false
  }
}

export interface VolcRequest {
  readonly method?: 'GET' | 'POST' | undefined
  readonly json?: unknown
  readonly signal: AbortSignal
  readonly timeoutMs?: number | undefined
}

function errorText(value: unknown): string {
  const body = recordOf(value)
  const error = recordOf(body.error)
  const message = strOf(error.message || body.message).slice(0, 400)
  const code = strOf(error.code || body.code).slice(0, 80)
  return `${code ? `code=${code}` : ''}${code && message ? '：' : ''}${message}`
}

async function request(ctx: Context, path: string, options: VolcRequest): Promise<Response> {
  const key = await resolveVolcKey(ctx)
  const timeoutMs = options.timeoutMs ?? 120_000
  const init: RequestInit = {
    method: options.method ?? 'POST',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${key}`,
      ...(options.json === undefined ? {} : { 'content-type': 'application/json' }),
    },
  }
  if (options.json !== undefined) init.body = JSON.stringify(options.json)
  try {
    return await fetchWithSelfHeal(`${volcBaseUrl()}${path}`, init, { signal: options.signal, timeoutMs })
  } catch (error) {
    if (options.signal.aborted) throw options.signal.reason ?? error
    if (error instanceof SelfHealError && error.kind === 'timeout') {
      throw new Error(`火山 MediaKit 请求超时（${Math.round(timeoutMs / 1000)} 秒）${retryNote(error.attempts)}`)
    }
    if (error instanceof SelfHealError) {
      throw new Error(`火山 MediaKit 不可达${retryNote(error.attempts)}：${error.cause instanceof Error ? error.cause.message : String(error.cause)}`)
    }
    throw error
  }
}

export function unwrapVolc(value: unknown): JsonObject {
  const body = recordOf(value)
  if (body.success === false) throw new Error(`火山 MediaKit 返回失败${errorText(body) ? `（${errorText(body)}）` : ''}`)
  return body
}

export async function volcJson(ctx: Context, path: string, options: VolcRequest): Promise<JsonObject> {
  const response = await request(ctx, path, options)
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`火山 MediaKit ${path} 返回的不是 JSON（HTTP ${response.status}）`)
  }
  if (!response.ok) {
    throw new Error(`火山 MediaKit ${path} 失败（HTTP ${response.status}）${retryNote(responseAttempts(response))}${errorText(parsed) ? `：${errorText(parsed)}` : ''}`)
  }
  return unwrapVolc(parsed)
}

export function taskIdOfVolc(value: unknown): string | undefined {
  const body = recordOf(value)
  const id = strOf(body.task_id || recordOf(body.result).task_id).trim()
  return id || undefined
}

export function statusOfVolc(value: unknown): string {
  const body = recordOf(value)
  return strOf(body.status || recordOf(body.result).status).trim().toLowerCase()
}

function mediaUrl(value: unknown, depth = 0): string | undefined {
  if (depth > 6) return undefined
  if (typeof value === 'string') return /^https?:\/\//i.test(value) ? value : undefined
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = mediaUrl(item, depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  const body = recordOf(value)
  for (const key of ['video_url', 'audio_url', 'image_url', 'output_url', 'file_url', 'url']) {
    const candidate = body[key]
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) return candidate
  }
  for (const child of Object.values(body)) {
    const found = mediaUrl(child, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

export function videoUrlOfVolc(value: unknown): string | undefined {
  return mediaUrl(recordOf(value).result ?? value)
}

export function mediaUrlOfVolc(value: unknown): string | undefined {
  return videoUrlOfVolc(value)
}

export function textOfVolc(value: unknown): string | undefined {
  const result = recordOf(recordOf(value).result)
  const maas = recordOf(result.maas_result)
  const text = maas.text || recordOf(maas.result).text || result.text
  return typeof text === 'string' && text.length > 0 ? text : undefined
}

export function volcTaskError(value: unknown): string | undefined {
  const body = recordOf(value)
  const error = recordOf(body.error)
  const detail = error.message || body.message
  return typeof detail === 'string' && detail.length > 0 ? detail.slice(0, 400) : undefined
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolveSleep, rejectSleep) => {
    if (signal.aborted) {  rejectSleep(abortReason(signal)); return }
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

export async function queryVolcTask(ctx: Context, taskId: string, signal: AbortSignal): Promise<JsonObject> {
  return volcJson(ctx, `${VOLC_ENDPOINTS.tasks}/${encodeURIComponent(taskId)}`, { method: 'GET', signal, timeoutMs: 45_000 })
}

export async function pollVolcTask(
  ctx: Context,
  taskId: string,
  signal: AbortSignal,
  waitMs: number,
  intervalMs = 5_000,
): Promise<{ status: string; videoUrl?: string; mediaUrl?: string; response: JsonObject }> {
  const deadline = Date.now() + Math.max(0, waitMs)
  do {
    const response = await queryVolcTask(ctx, taskId, signal)
    const status = statusOfVolc(response)
    const found = mediaUrlOfVolc(response)
    if (found !== undefined) return { status: status || 'completed', videoUrl: found, mediaUrl: found, response }
    if (['failed', 'cancelled', 'canceled', 'expired'].includes(status)) {
      throw new Error(`火山 MediaKit 任务 ${taskId} ${status}${volcTaskError(response) ? `：${volcTaskError(response)}` : ''}`)
    }
    // 成功终态但没有产物地址：任务不会再变，直接返回让调用方给出「完成但没有产物」的可行动错误。
    if (['succeeded', 'success', 'completed'].includes(status)) {
      return { status, response }
    }
    if (Date.now() >= deadline) return { status: status || 'processing', response }
    await sleep(Math.min(intervalMs, Math.max(500, deadline - Date.now())), signal)
  } while (true)
}

function isRemoteMedia(value: string): boolean {
  return /^(?:https?|mediakit|vod|tos):\/\//i.test(value)
}

export interface PreparedVideo {
  readonly videoUrl: string
  readonly mediaUrl: string
  readonly uploaded: boolean
  readonly fileId?: string
  readonly bytes?: number
}

/** Upload one local media file to MediaKit and return its mediakit:// reference. */
export async function uploadVolcMedia(ctx: Context, path: string, signal: AbortSignal): Promise<PreparedVideo> {
  const raw = strOf(path).trim()
  if (!raw) throw new Error('请提供视频路径或 URL')
  if (isRemoteMedia(raw)) return { videoUrl: raw, mediaUrl: raw, uploaded: false }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) throw new Error('媒体只接受本机文件、http(s)、mediakit://、vod:// 或 tos:// 地址')
  if (!isAbsolute(raw)) throw new Error('本机媒体必须使用绝对路径')
  const localPath = resolve(raw)
  const info = await stat(localPath).catch(() => undefined)
  if (info === undefined || !info.isFile()) throw new Error(`媒体不存在：${localPath}`)

  const requestJson = await volcJson(ctx, VOLC_ENDPOINTS.uploadRequest, { json: {}, signal, timeoutMs: 60_000 })
  const result = recordOf(requestJson.result)
  const fileIdRaw = strOf(result.file_id).trim()
  const uploadUrl = strOf(result.upload_url).trim()
  const method = (strOf(result.method) || 'PUT').toUpperCase()
  if (!fileIdRaw || !uploadUrl || method !== 'PUT') throw new Error('MediaKit 没有返回有效的上传地址')
  let parsedUrl: URL
  try {
    parsedUrl = new URL(uploadUrl)
  } catch {
    throw new Error('MediaKit 返回的上传地址无效')
  }
  if (!/^https?:$/.test(parsedUrl.protocol)) throw new Error('MediaKit 返回的上传地址不是 http(s)')

  const headers: Record<string, string> = {}
  for (const entry of array(result.upload_headers)) {
    const item = recordOf(entry)
    const name = strOf(item.key).trim()
    const value = strOf(item.value)
    if (name) headers[name] = value
  }
  if (!Object.keys(headers).some(name => name.toLowerCase() === 'content-type')) headers['Content-Type'] = mimeForPath(localPath)
  headers['Content-Length'] = String(info.size)

  const stream = createReadStream(localPath)
  try {
    const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>
    const response = await fetch(uploadUrl, {
      method: 'PUT',
      headers,
      body,
      signal,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' })
    if (!response.ok) {
      throw new Error(`上传视频到 MediaKit 失败（HTTP ${response.status}）`)
    }
  } catch (error) {
    stream.destroy()
    if (signal.aborted) throw signal.reason ?? error
    throw error
  }

  const fileId = fileIdRaw.startsWith('mediakit://') ? fileIdRaw : `mediakit://${fileIdRaw}`
  return { videoUrl: fileId, mediaUrl: fileId, uploaded: true, fileId, bytes: info.size }
}

/** Upload one local video to MediaKit; retained as the named video-specific entry point. */
export function uploadVolcVideo(ctx: Context, path: string, signal: AbortSignal): Promise<PreparedVideo> {
  return uploadVolcMedia(ctx, path, signal)
}
