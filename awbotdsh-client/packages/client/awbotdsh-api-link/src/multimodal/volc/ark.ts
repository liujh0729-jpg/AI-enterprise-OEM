import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { abortReason, recordOf, strOf } from '../../core/json.js'
import { saveGeneratedBase64 } from '../result.js'
import { fetchWithSelfHeal, retryNote, responseAttempts, SelfHealError } from '../self-heal.js'
import type { Context } from '@deepseek-ai/cordis'

export const ARK_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
export const ARK_KEY_REFS = ['ARK_API_KEY', 'VOLCENGINE_ARK_API_KEY'] as const
export const ARK_ENDPOINTS = {
  videoTasks: '/contents/generations/tasks',
  images: '/images/generations',
} as const

type JsonObject = Record<string, unknown>

export function arkBaseUrl(): string {
  return (process.env.ARK_BASE_URL || ARK_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
}

export async function resolveArkKey(ctx: Context): Promise<string> {
  for (const name of ARK_KEY_REFS) {
    const resolved = await ctx.credentials.resolve(credentialRef(name)).catch(() => undefined)
    const value = strOf(resolved?.value).trim()
    if (value) return value
  }
  throw new Error('尚未配置火山方舟 API Key：请设置 ARK_API_KEY（或 VOLCENGINE_ARK_API_KEY）后重试')
}

export async function hasArkKey(ctx: Context): Promise<boolean> {
  try {
    await resolveArkKey(ctx)
    return true
  } catch {
    return false
  }
}

export interface ArkRequest {
  readonly method?: 'GET' | 'POST' | undefined
  readonly json?: unknown
  readonly signal: AbortSignal
  readonly timeoutMs?: number | undefined
}

function arkError(value: unknown): string {
  const body = recordOf(value)
  const error = recordOf(body.error)
  const message = strOf(error.message || body.message).slice(0, 400)
  const code = strOf(error.code || body.code).slice(0, 80)
  return `${code ? `code=${code}` : ''}${code && message ? '：' : ''}${message}`
}

export async function arkJson(ctx: Context, path: string, options: ArkRequest): Promise<JsonObject> {
  const key = await resolveArkKey(ctx)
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
  let response: Response
  try {
    response = await fetchWithSelfHeal(`${arkBaseUrl()}${path}`, init, { signal: options.signal, timeoutMs })
  } catch (error) {
    if (options.signal.aborted) throw options.signal.reason ?? error
    if (error instanceof SelfHealError && error.kind === 'timeout') {
      throw new Error(`火山方舟请求超时（${Math.round(timeoutMs / 1000)} 秒）${retryNote(error.attempts)}`)
    }
    if (error instanceof SelfHealError) {
      throw new Error(`火山方舟不可达${retryNote(error.attempts)}：${error.cause instanceof Error ? error.cause.message : String(error.cause)}`)
    }
    throw error
  }
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`火山方舟 ${path} 返回的不是 JSON（HTTP ${response.status}）`)
  }
  if (!response.ok) throw new Error(`火山方舟 ${path} 失败（HTTP ${response.status}）${retryNote(responseAttempts(response))}${arkError(parsed) ? `：${arkError(parsed)}` : ''}`)
  return recordOf(parsed)
}

export function arkTaskId(value: unknown): string | undefined {
  const id = strOf(recordOf(value).id || recordOf(value).task_id).trim()
  return id || undefined
}

export function arkTaskStatus(value: unknown): string {
  return strOf(recordOf(value).status).trim().toLowerCase()
}

export function arkVideoUrl(value: unknown): string | undefined {
  const url = recordOf(recordOf(value).content).video_url
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : undefined
}

export function arkTaskError(value: unknown): string | undefined {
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

export async function queryArkVideoTask(ctx: Context, taskId: string, signal: AbortSignal): Promise<JsonObject> {
  return arkJson(ctx, `${ARK_ENDPOINTS.videoTasks}/${encodeURIComponent(taskId)}`, { method: 'GET', signal, timeoutMs: 45_000 })
}

export async function pollArkVideo(
  ctx: Context,
  taskId: string,
  signal: AbortSignal,
  waitMs: number,
  intervalMs = 5_000,
): Promise<{ status: string; videoUrl?: string; response: JsonObject }> {
  const deadline = Date.now() + Math.max(0, waitMs)
  do {
    const response = await queryArkVideoTask(ctx, taskId, signal)
    const status = arkTaskStatus(response)
    const videoUrl = arkVideoUrl(response)
    if (videoUrl !== undefined) return { status: status || 'succeeded', videoUrl, response }
    if (['failed', 'cancelled', 'canceled', 'expired'].includes(status)) {
      throw new Error(`Seedance 任务 ${taskId} ${status}${arkTaskError(response) ? `：${arkTaskError(response)}` : ''}`)
    }
    // 成功终态但没有产物地址：任务不会再变，直接返回让调用方给出「完成但没有产物」的可行动错误。
    if (['succeeded', 'success', 'completed'].includes(status)) {
      return { status, response }
    }
    if (Date.now() >= deadline) return { status: status || 'running', response }
    await sleep(Math.min(intervalMs, Math.max(500, deadline - Date.now())), signal)
  } while (true)
}

export interface ArkImageResult {
  readonly url?: string
  readonly path?: string
}

export async function arkImageResults(value: unknown): Promise<ArkImageResult[]> {
  const data = Array.isArray(recordOf(value).data) ? recordOf(value).data as unknown[] : []
  const results: ArkImageResult[] = []
  for (const entry of data) {
    const item = recordOf(entry)
    const url = strOf(item.url).trim()
    if (url) {
      results.push({ url })
      continue
    }
    const b64 = strOf(item.b64_json).trim()
    if (b64) results.push({ path: await saveGeneratedBase64(b64, 'png') })
  }
  return results
}
