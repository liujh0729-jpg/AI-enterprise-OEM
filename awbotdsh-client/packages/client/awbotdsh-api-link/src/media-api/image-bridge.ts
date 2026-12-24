/**
 * `awbotdshMediaApi` 的图片生成桥：供智慧生态等其它插件通过既有 AIPDD 网关生成/编辑图片。
 *
 * 实现与 `multimodal/tools/media.ts` 的 `aipdd_image_generate` / `aipdd_image_edit` 同口径，
 * 接口事实以官方文档 https://app.aipdd.work/docs 为准：
 * - POST /v1/images/generations：同步返回 data[].url；异步返回任务对象，查询 GET /v1/images/generations/{id}。
 * - POST /v1/images/edits：同步返回；异步任务查询 GET /v1/images/edits/{id}。
 */
import type { Context } from '@deepseek-ai/cordis'
import { strOf } from '../core/json.ts'
import {
  chooseModel,
  pollTask,
  readLocalFile,
  taskIdOf,
  taskStatusOf,
} from '../multimodal/gateway.ts'
import { array, arrayBufferOf, materializeImages } from '../multimodal/toolkit.ts'

export interface ImageGenerateInput {
  readonly prompt?: string
  readonly model?: string
  readonly size?: string
  readonly count?: number
}

export interface ImageEditInput extends ImageGenerateInput {
  readonly images?: string[]
  readonly maskPath?: string
}

export interface ImageBridgeResult {
  readonly model: string
  readonly images: Array<{ url?: string; path?: string }>
  readonly taskId?: string
  readonly status?: string
}

function aipddOf(ctx: Context) {
  const media = ctx.get('aipddMedia')
  if (media === undefined) {
    throw new Error('图片生成需要 AWBotDSH 多模态插件提供请求内核：请在「设置 → 插件」启用 awbotdsh-api-link 后重试')
  }
  return media.api
}

function countOf(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(1, Math.min(4, Math.round(parsed))) : 1
}

/**
 * 同步结果 → images；异步任务 → 按官方路径轮询到出图（默认最长 120 秒）。
 * 超时未完成时保留 taskId 与 status，调用方可继续用 aipdd_task_status 查询。
 */
async function imagesOf(
  ctx: Context,
  model: string,
  result: unknown,
  taskBasePath: string,
  signal: AbortSignal,
  waitMs = 120_000,
): Promise<ImageBridgeResult> {
  const sync = await materializeImages(result)
  if (sync.length > 0) return { model, images: sync }
  const taskId = taskIdOf(result)
  if (taskId === undefined) return { model, images: [] }
  const status = taskStatusOf(result) || 'processing'
  if (waitMs <= 0) return { model, images: [], taskId, status }
  const polled = await pollTask(ctx, taskBasePath, taskId, signal, waitMs)
  return {
    model,
    images: polled.url === undefined ? [] : [{ url: polled.url }],
    taskId,
    status: polled.status,
  }
}

function requirePrompt(input: ImageGenerateInput): string {
  const prompt = strOf(input?.prompt).trim()
  if (!prompt) throw new Error('请填写图片提示词')
  return prompt
}

/** 文生图：POST /images/generations（同步返回图片，异步按 /images/generations/{id} 轮询）。 */
export async function bridgeImageGenerate(
  ctx: Context,
  input: ImageGenerateInput,
  signal: AbortSignal,
): Promise<ImageBridgeResult> {
  const api = aipddOf(ctx)
  const prompt = requirePrompt(input)
  const model = await chooseModel(ctx, 'image', input?.model, signal)
  const result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.images, {
    json: {
      model,
      prompt,
      n: countOf(input?.count),
      ...(input?.size ? { size: strOf(input.size) } : {}),
    },
    signal,
    timeoutMs: 180_000,
  })
  return await imagesOf(ctx, model, result, api.AIPDD_ENDPOINTS.images, signal)
}

/**
 * 图生图 / 修图：参考图全部是 http(s) URL 时用 JSON 的 `images` 数组（官方字段），
 * 否则按本机文件走 multipart（`image` 文件 + 可选 `mask`）。
 * 异步任务按官方路径 GET /images/edits/{id} 轮询。
 */
export async function bridgeImageEdit(
  ctx: Context,
  input: ImageEditInput,
  signal: AbortSignal,
): Promise<ImageBridgeResult> {
  const api = aipddOf(ctx)
  const prompt = requirePrompt(input)
  const images = array(input?.images).map(value => strOf(value).trim()).filter(Boolean).slice(0, 4)
  if (images.length === 0) throw new Error('请提供至少一张参考图片')
  const remoteCount = images.filter(url => /^https?:\/\//i.test(url)).length
  if (remoteCount > 0 && remoteCount < images.length) {
    throw new Error('本机图片与公网地址不能混用：本地文件走 multipart 的单个 image，多张参考图请全部用公网 HTTPS 地址（JSON images 数组）')
  }
  const model = await chooseModel(ctx, 'image', input?.model, signal)
  const remote = remoteCount === images.length
  let result: unknown
  if (remote) {
    // 官方 JSON 形式：image 是单个 URI，多张参考图放 images 数组。
    result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.imageEdits, {
      json: {
        model,
        prompt,
        images,
        n: countOf(input?.count),
        ...(input?.size ? { size: strOf(input.size) } : {}),
      },
      signal,
      timeoutMs: 180_000,
    })
  } else {
    const form = new FormData()
    for (const path of images) {
      const file = await readLocalFile(path, 10 * 1024 * 1024, '图片')
      form.append('image', new Blob([arrayBufferOf(file.bytes)], { type: file.mime }), file.name)
    }
    if (input?.maskPath) {
      const mask = await readLocalFile(input.maskPath, 10 * 1024 * 1024, '蒙版')
      form.append('mask', new Blob([arrayBufferOf(mask.bytes)], { type: mask.mime }), mask.name)
    }
    form.append('model', model)
    form.append('prompt', prompt)
    form.append('n', String(countOf(input?.count)))
    if (input?.size) form.append('size', strOf(input.size))
    result = await api.apiJson(ctx, api.AIPDD_ENDPOINTS.imageEdits, {
      form,
      signal,
      timeoutMs: 180_000,
    })
  }
  return await imagesOf(ctx, model, result, api.AIPDD_ENDPOINTS.imageEdits, signal)
}
