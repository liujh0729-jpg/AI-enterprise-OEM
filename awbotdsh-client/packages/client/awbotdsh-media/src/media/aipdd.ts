import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { MediaStatus } from '../types.js'
import { missingModelError, pickHostModel } from '../toolbox/models.js'
import { optionalMediaGateway, requireMediaGateway } from './gateway.js'

export async function probeAipdd(ctx: Context): Promise<MediaStatus> {
  const api = optionalMediaGateway(ctx)?.api
  if (!api) {
    return {
      available: false,
      backend: 'AWBotDSH AIPDD 多模态',
      detail: '媒体网关未接入：图片 / 视频 / 语音生成需要安装并启用 AIPDD 多模态插件；音视频项目与本地后端不受影响。',
    }
  }
  try {
    const ok = await api.hasAipddKey(ctx)
    if (!ok) {
      return {
        available: false,
        backend: 'AWBotDSH AIPDD 多模态',
        detail: 'AIPDD 多模态插件已安装，但还没有配置 AIPDD_API_KEY：请到「通用设置 → API 聚合设置」（或 设置 → 模型 → AIPDD）配置。',
      }
    }
    return {
      available: true,
      backend: 'AWBotDSH AIPDD 多模态',
      detail: `图片 / 视频 / 语音走 AIPDD 多模态插件网关（${api.aipddBaseUrl()}），文本走 DSH 模型网关。`,
    }
  } catch (error) {
    return {
      available: false,
      backend: 'AWBotDSH AIPDD 多模态',
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Resolve the model a media stage runs with: the explicit choice first, then
 * the model configured under Settings → Models. Nothing is looked up remotely.
 * @param ctx - host context exposing the model directory.
 * @param kind - media capability the stage needs.
 * @param explicit - model the project or node already pinned.
 * @param _signal - unused lookup signal, kept for caller symmetry.
 * @returns the resolved model id.
 */
export function resolveMediaModel(ctx: Context, kind: 'image' | 'video' | 'audio', explicit: string, _signal: AbortSignal): string {
  if (explicit && explicit.trim()) return explicit.trim()
  const picked = pickHostModel(ctx, kind)
  if (picked) return picked
  throw new Error(missingModelError(kind))
}

function absoluteUrl(url: string, base: string): string {
  if (/^https?:\/\//i.test(url)) return url
  try {
    return new URL(url, base.endsWith('/') ? base : base + '/').toString()
  } catch {
    return url
  }
}

async function download(ctx: Context, rawUrl: string, dest: string, signal: AbortSignal): Promise<string> {
  const api = requireMediaGateway(ctx).api
  const url = absoluteUrl(rawUrl, api.aipddBaseUrl())
  const timeout = AbortSignal.timeout(10 * 60 * 1000)
  const response = await fetch(url, { signal: AbortSignal.any([signal, timeout]) })
  if (!response.ok) throw new Error(`下载产物失败（HTTP ${response.status}）：${url.slice(0, 200)}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  await mkdir(dirname(dest), { recursive: true })
  await writeFile(dest, bytes)
  return dest
}

/** 网关 JSON 字段可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function extensionFrom(contentType: string, url: string): string {
  const type = contentType.toLowerCase()
  if (type.includes('png')) return '.png'
  if (type.includes('jpeg') || type.includes('jpg')) return '.jpg'
  if (type.includes('webp')) return '.webp'
  if (type.includes('gif')) return '.gif'
  if (type.includes('mp4')) return '.mp4'
  if (type.includes('webm')) return '.webm'
  if (type.includes('wav')) return '.wav'
  if (type.includes('mpeg') || type.includes('mp3')) return '.mp3'
  if (type.includes('ogg') || type.includes('opus')) return '.opus'
  const match = /\.([a-z0-9]{2,5})(?:\?|$)/i.exec(url)
  const ext = match?.[1]
  return ext ? `.${ext.toLowerCase()}` : '.bin'
}

async function pollToUrl(ctx: Context, path: string, taskId: string, signal: AbortSignal, totalMs: number): Promise<string> {
  const api = requireMediaGateway(ctx).api
  const deadline = Date.now() + totalMs
  const current = taskId
  while (Date.now() < deadline) {
    const polled = await api.pollTask(ctx, path, current, signal, Math.min(5 * 60 * 1000, deadline - Date.now()))
    if (polled.url) return polled.url
    if (polled.status && ['failed', 'error', 'cancelled', 'canceled', 'expired'].includes(polled.status)) {
      throw new Error(`AIPDD 任务 ${current} ${polled.status}`)
    }
    // 成功终态但没有产物地址：任务不会再变，立即报告而不是空转到总超时。
    if (polled.status && ['succeeded', 'success', 'completed'].includes(polled.status)) {
      throw new Error(`AIPDD 任务 ${current} 已完成但没有返回产物地址：请稍后用 aipdd_task_status 或 aipdd_logs 核实`)
    }
  }
  throw new Error(`AIPDD 任务 ${taskId} 超时，可稍后用 aipdd_task_status 继续查询`)
}

async function imageFromResult(
  ctx: Context,
  result: unknown,
  destWithoutExt: string,
  signal: AbortSignal,
  taskBasePath?: string,
): Promise<string> {
  const api = requireMediaGateway(ctx).api
  const images = api.imageResults(result)
  const first = images[0]
  if (first?.url) {
    const ext = extensionFrom('', first.url)
    return download(ctx, first.url, destWithoutExt + (ext === '.bin' ? '.png' : ext), signal)
  }
  if (first?.b64) {
    const dest = destWithoutExt + '.png'
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, Buffer.from(first.b64, 'base64'))
    return dest
  }
  const taskId = api.taskIdOf(result)
  if (!taskId) throw new Error(`AIPDD 图片响应没有图片或任务 ID：${Object.keys(result && typeof result === 'object' ? result : {}).join(', ')}`)
  // 异步任务的查询路径随接口走：文生图查 /images/generations/{id}，图生图查 /images/edits/{id}。
  const url = await pollToUrl(ctx, taskBasePath ?? api.AIPDD_ENDPOINTS.images, taskId, signal, 20 * 60 * 1000)
  const ext = extensionFrom('', url)
  return download(ctx, url, destWithoutExt + (ext === '.bin' ? '.png' : ext), signal)
}

export interface ImageRequest {
  prompt: string
  model: string
  size?: string
  referencePaths?: string[]
  destWithoutExt: string
  signal: AbortSignal
}

/** 网关超时 / 5xx 时用响应头 `X-Task-ID` 到调用详情查回图片；查不到返回 undefined。 */
async function recoverImageFromLog(
  ctx: Context,
  error: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const api = requireMediaGateway(ctx).api
  if (typeof api.AipddHttpError !== 'function' || !(error instanceof api.AipddHttpError) || error.taskId === '') return undefined
  const recovered = await api.recoverImagesByLogId(ctx, error.taskId, signal)
  if (recovered === null || recovered.urls.length === 0) return undefined
  return { data: recovered.urls.map(url => ({ url })) }
}

export async function generateImageFile(ctx: Context, request: ImageRequest): Promise<string> {
  const api = requireMediaGateway(ctx).api
  const references = (request.referencePaths || []).slice(0, 4)
  let result: unknown
  if (references.length > 0) {
    const form = new FormData()
    for (const path of references) {
      const file = await api.readLocalFile(path, 10 * 1024 * 1024, '图片')
      form.append('image', new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.name)
    }
    form.append('model', request.model)
    form.append('prompt', request.prompt)
    form.append('n', '1')
    if (request.size) form.append('size', request.size)
    try {
      result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.imageEdits, {
        form,
        signal: request.signal,
        timeoutMs: 5 * 60 * 1000,
      })
    } catch (error) {
      result = await recoverImageFromLog(ctx, error, request.signal)
      if (result === undefined) throw error
    }
  } else {
    try {
      result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.images, {
        json: {
          model: request.model,
          prompt: request.prompt,
          n: 1,
          ...(request.size ? { size: request.size } : {}),
        },
        signal: request.signal,
        timeoutMs: 5 * 60 * 1000,
      })
    } catch (error) {
      result = await recoverImageFromLog(ctx, error, request.signal)
      if (result === undefined) throw error
    }
  }
  return imageFromResult(
    ctx,
    result,
    request.destWithoutExt,
    request.signal,
    references.length > 0 ? api.AIPDD_ENDPOINTS.imageEdits : api.AIPDD_ENDPOINTS.images,
  )
}

export interface VideoRequest {
  prompt: string
  model: string
  /** 首帧公网 HTTPS URL；AIPDD /v1/videos 不接受本地文件或内联 data URL。 */
  firstFrameUrl?: string
  /** 资产库参考素材的公开 URL。 */
  referenceUrls?: string[]
  durationSec: number
  ratio: string
  resolution: string
  destWithoutExt: string
  signal: AbortSignal
}

export async function generateVideoFile(ctx: Context, request: VideoRequest): Promise<string> {
  const api = requireMediaGateway(ctx).api
  // AIPDD /v1/videos（https://app.aipdd.work/docs/openai/videos-create/）：
  // 首帧与参考图都只接受公网 https URL，不接受本地文件或内联 data URL。
  const firstFrame = request.firstFrameUrl ?? ''
  const payload: Record<string, unknown> = {
    model: request.model,
    prompt: request.prompt,
    seconds: String(request.durationSec),
    metadata: { ratio: request.ratio, resolution: request.resolution },
  }
  if (firstFrame) payload.image = firstFrame
  if (request.referenceUrls && request.referenceUrls.length > 0) payload.images = request.referenceUrls
  const result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.videos, {
    json: payload,
    signal: request.signal,
    timeoutMs: 3 * 60 * 1000,
  })
  const direct = api.extractUrl(result)
  if (direct) return download(ctx, direct, request.destWithoutExt + '.mp4', request.signal)
  const taskId = api.taskIdOf(result)
  if (!taskId) throw new Error(`AIPDD 视频响应没有任务 ID：${Object.keys(result && typeof result === 'object' ? result : {}).join(', ')}`)
  const url = await pollToUrl(ctx, api.AIPDD_ENDPOINTS.videos, taskId, request.signal, 60 * 60 * 1000)
  return download(ctx, url, request.destWithoutExt + '.mp4', request.signal)
}

export interface SpeechRequest {
  input: string
  model: string
  voice: string
  format: string
  destWithoutExt: string
  signal: AbortSignal
}

/** 官方 POST /v1/audio/speech 的 input 上限（Unicode 字符）；超过时走异步语音任务。 */
const SPEECH_SYNC_MAX_CHARS = 100

export async function synthesizeSpeechFile(ctx: Context, request: SpeechRequest): Promise<string> {
  const api = requireMediaGateway(ctx).api
  // 官方文档（https://app.aipdd.work/docs/openai/speech/）：/audio/speech 的 input 为 1-100 字，
  // response_format 当前固定为 wav；更长的文本走 POST /audio/speech/jobs 并轮询 GET /audio/speech/jobs/{id}。
  if (request.input.length > SPEECH_SYNC_MAX_CHARS) {
    const idempotencyKey = `awbotdsh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    const job = await api.apiJson(ctx, `${api.AIPDD_ENDPOINTS.speech}/jobs`, {
      json: { model: request.model, input: request.input, voice: request.voice, language: 'ZH' },
      headers: { 'Idempotency-Key': idempotencyKey },
      signal: request.signal,
      timeoutMs: 60_000,
    })
    const taskId = api.taskIdOf(job)
    if (taskId === undefined) throw new Error('AIPDD 异步语音任务没有返回任务 id')
    const polled = await api.pollTask(ctx, `${api.AIPDD_ENDPOINTS.speech}/jobs`, taskId, request.signal, 30 * 60 * 1000)
    if (polled.url === undefined) throw new Error(`AIPDD 语音任务 ${taskId} 没有返回音频（${polled.status || '未知状态'}）`)
    return download(ctx, polled.url, request.destWithoutExt + '.wav', request.signal)
  }
  const response = await api.apiResponse(ctx, api.AIPDD_ENDPOINTS.speech, {
    json: {
      model: request.model,
      input: request.input,
      response_format: 'wav',
      ...(request.voice ? { voice: request.voice } : {}),
    },
    signal: request.signal,
    timeoutMs: 5 * 60 * 1000,
  })
  if (!response.ok) throw new Error(`AIPDD 语音合成失败（HTTP ${response.status}）`)
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('json')) {
    const body = api.unwrapEnvelope(JSON.parse(await response.text()) as unknown)
    const url = api.extractUrl(body)
    if (url) {
      const ext = extensionFrom('', url)
      return download(ctx, url, request.destWithoutExt + (ext === '.bin' ? '.wav' : ext), request.signal)
    }
    const data = body && typeof body === 'object' ? body as Record<string, unknown> : {}
    const b64 = asText(data.audio || data.b64_json || data.base64 || '')
    if (!b64) throw new Error('AIPDD 语音响应没有音频地址或 base64')
    const dest = request.destWithoutExt + '.wav'
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, Buffer.from(b64, 'base64'))
    return dest
  }
  const ext = extensionFrom(contentType, '')
  const dest = request.destWithoutExt + (ext === '.bin' ? '.wav' : ext)
  await mkdir(dirname(dest), { recursive: true })
  await writeFile(dest, Buffer.from(await response.arrayBuffer()))
  return dest
}
