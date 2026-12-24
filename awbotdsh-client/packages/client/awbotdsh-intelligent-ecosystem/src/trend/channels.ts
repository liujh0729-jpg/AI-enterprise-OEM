/**
 * 时尚趋势分析 AI 研判的通道封装：宿主模型网关、网页搜索/抓取、AIPDD 多模态与生图。
 * 每个通道缺失时返回可操作的原因，不抛未捕获异常、不伪造结果。
 */
import type { LlmRunner } from '../llm.ts'
import type { InsightProduct } from '../types.ts'
import type { TrendAipddMediaGateway, TrendDeriveImage, TrendMediaApiBridge, TrendWebBridge } from './types.ts'
import { textOf } from './shared.ts'

export const MISSING_MODEL_MESSAGE = '尚未配置文本模型：请到「设置 → 模型」选择默认模型，或在「智慧分析 → 设置」里绑定模型'
export const MISSING_MEDIA_MESSAGE = '未配置 AIPDD API Key 或图像通道不可用：请在「数据采集 → 采集设置」或「设置 → 模型 → AIPDD」配置 AIPDD API Key'

export interface TrendChannels {
  llm: LlmRunner
  web?: TrendWebBridge | undefined
  aipddMedia?: TrendAipddMediaGateway | undefined
  mediaApi?: TrendMediaApiBridge | undefined
  ctx?: unknown
  modelDefaults?: () => Record<string, string>
  providerModels?: () => Promise<Array<{ provider: string; models: Array<{ id: string; inputModalities?: string[] }> }>>
}

/** 文本模型是否可用：有默认/设置选择或目录里至少有一个模型。 */
export async function textModelAvailable(llm: LlmRunner): Promise<boolean> {
  try {
    const catalog = await llm.catalog()
    if (catalog.defaultSelection?.provider && catalog.defaultSelection.model) return true
    return catalog.providers.some(provider => provider.models.length > 0)
  } catch {
    return false
  }
}

/** 没有可用文本模型时抛出可行动错误。 */
export async function requireTextModel(llm: LlmRunner): Promise<void> {
  if (!await textModelAvailable(llm)) throw new Error(MISSING_MODEL_MESSAGE)
}

export function hasWebSearch(web?: TrendWebBridge): boolean {
  return typeof web?.search === 'function'
}

export function hasWebFetch(web?: TrendWebBridge): boolean {
  return typeof web?.fetch === 'function'
}

/** 公开页面抓取成纯文本；不可读时返回空串与原因。 */
export async function fetchPublicText(
  web: TrendWebBridge | undefined,
  url: string,
  limit = 12000,
): Promise<{ text: string; reason?: string }> {
  if (!web || typeof web.fetch !== 'function') return { text: '', reason: '宿主未提供网页抓取通道' }
  try {
    const page = await web.fetch({ url }, AbortSignal.timeout(20_000))
    const content = page.body.content || ''
    const text = textOf(content, limit * 2)
    const stripped = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
    if (!stripped) return { text: '', reason: `页面没有可读文本（HTTP ${page.statusCode}）` }
    return { text: stripped }
  } catch (error) {
    return { text: '', reason: `网页抓取失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

export function hasAipddChat(media?: TrendAipddMediaGateway): boolean {
  return typeof media?.api?.apiJson === 'function'
}

/** 从通用回复里取文本：兼容 choices[0].message.content 与 data.content。 */
export function replyTextOf(reply: unknown): string {
  if (typeof reply === 'string') return reply.trim()
  if (!reply || typeof reply !== 'object') return ''
  const body = reply as Record<string, unknown>
  const choices = Array.isArray(body.choices) ? body.choices : []
  const first = choices[0] && typeof choices[0] === 'object' ? choices[0] as Record<string, unknown> : null
  const message = first && first.message && typeof first.message === 'object' ? first.message as Record<string, unknown> : null
  const content = message ? message.content : body.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .map(part => part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string' ? (part as Record<string, unknown>).text as string : '')
      .join('')
      .trim()
  }
  return ''
}

/** 挑选视觉模型：平台默认值优先，其次声明 image 输入的模型，最后常见视觉模型名。 */
export async function pickVisionModel(channels: TrendChannels): Promise<string> {
  const platformDefault = (channels.modelDefaults?.() ?? {}).vision?.trim()
  if (platformDefault) return platformDefault
  try {
    const groups = await channels.providerModels?.()
    for (const group of groups ?? []) {
      for (const model of group.models) {
        if ((model.inputModalities ?? []).includes('image')) return model.id
      }
    }
    for (const group of groups ?? []) {
      for (const model of group.models) {
        if (/vision|\bvl\b|omni|multimodal/i.test(model.id)) return model.id
      }
    }
  } catch {
    // 模型目录不可用时由调用方按缺视觉模型降级。
  }
  return ''
}

export interface VisionCallResult {
  text: string
  degraded: boolean
  reason?: string
}

/**
 * 图片理解：走 AIPDD 多模态的 /chat/completions（图片以 data URL 或公网 URL 传入）。
 * 无通道 / 无视觉模型 / 调用失败时返回 degraded 与原因。
 */
export async function callVision(
  channels: TrendChannels,
  imageUrls: string[],
  prompt: string,
  signal: AbortSignal,
): Promise<VisionCallResult> {
  const api = channels.aipddMedia?.api
  if (typeof api?.apiJson !== 'function') {
    return { text: '', degraded: true, reason: MISSING_MEDIA_MESSAGE }
  }
  const model = await pickVisionModel(channels)
  if (!model) {
    return { text: '', degraded: true, reason: '还没有可用的视觉理解模型：请在「设置 → 模型」配置视觉模型，或改为只输入文字描述' }
  }
  try {
    const content: unknown[] = [{ type: 'text', text: prompt }]
    for (const url of imageUrls.slice(0, 4)) {
      content.push({ type: 'image_url', image_url: { url } })
    }
    const reply = await api.apiJson(channels.ctx, '/chat/completions', {
      json: { model, messages: [{ role: 'user', content }] },
      signal,
      timeoutMs: 300_000,
    })
    const text = replyTextOf(reply)
    if (!text) return { text: '', degraded: true, reason: '视觉模型没有返回内容：请换用其它视觉模型或重试' }
    return { text, degraded: false }
  } catch (error) {
    return { text: '', degraded: true, reason: `视觉理解失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

export function hasImageChannel(channels: TrendChannels): boolean {
  if (typeof channels.mediaApi?.imageGenerate === 'function' || typeof channels.mediaApi?.imageEdit === 'function') return true
  return typeof channels.aipddMedia?.api?.apiJson === 'function'
}

function extractImages(reply: unknown): TrendDeriveImage[] {
  const out: TrendDeriveImage[] = []
  const body = reply && typeof reply === 'object' ? reply as Record<string, unknown> : {}
  const entries = Array.isArray(body.data) && body.data.length
    ? body.data
    : Array.isArray(body.images) && body.images.length
      ? body.images
      : Array.isArray(body.data) ? body.data : [body]
  for (const entry of entries) {
    if (typeof entry === 'string') {
      if (/^https?:\/\//i.test(entry)) out.push({ url: entry })
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const url = textOf(item.url || item.image_url || item.uri, 2000)
    const path = textOf(item.path || item.file || item.file_path, 2000)
    const b64 = textOf(item.b64_json || item.b64 || item.base64, 10_000_000)
    if (url) out.push({ url })
    else if (path) out.push({ path })
    else if (b64) out.push({ url: `data:image/png;base64,${b64}` })
  }
  return out
}

export interface ImageGenResult {
  images: TrendDeriveImage[]
  degraded: boolean
  reason?: string
  model?: string
}

/**
 * 文生图 / 图生图：优先接口能力插件的 imageGenerate / imageEdit，其次 AIPDD 网关的
 * /images/generations、/images/edits。都没有时返回 degraded 与可行动原因。
 */
export async function generateImages(
  channels: TrendChannels,
  input: { prompt: string; referenceImages?: string[]; size?: string; count?: number; model?: string },
  signal: AbortSignal,
): Promise<ImageGenResult> {
  const mediaApi = channels.mediaApi
  const reference = (input.referenceImages ?? []).filter(url => /^https?:\/\//i.test(url))
  try {
    if (reference.length && typeof mediaApi?.imageEdit === 'function') {
      const reply = await mediaApi.imageEdit({
        images: reference.slice(0, 4),
        prompt: input.prompt,
        ...(input.model ? { model: input.model } : {}),
        ...(input.size ? { size: input.size } : {}),
        ...(input.count ? { count: input.count } : {}),
      }, signal)
      return { images: reply.images, degraded: false, model: reply.model }
    }
    if (mediaApi && typeof mediaApi.imageGenerate === 'function') {
      const reply = await mediaApi.imageGenerate({
        prompt: input.prompt,
        ...(input.model ? { model: input.model } : {}),
        ...(input.size ? { size: input.size } : {}),
        ...(input.count ? { count: input.count } : {}),
      }, signal)
      return { images: reply.images, degraded: false, model: reply.model }
    }
  } catch (error) {
    return { images: [], degraded: true, reason: `生图失败：${error instanceof Error ? error.message : String(error)}` }
  }
  const api = channels.aipddMedia?.api
  if (typeof api?.apiJson !== 'function') {
    return { images: [], degraded: true, reason: MISSING_MEDIA_MESSAGE }
  }
  try {
    const path = reference.length ? '/images/edits' : '/images/generations'
    const reply = await api.apiJson(channels.ctx, path, {
      json: {
        prompt: input.prompt,
        n: Math.max(1, Math.min(4, Math.round(input.count ?? 1))),
        ...(input.size ? { size: input.size } : {}),
        ...(input.model ? { model: input.model } : {}),
        // 官方文档：JSON 形式的 /images/edits 里 image 是单个 URI，多张参考图用 images 数组。
        ...(reference.length ? { images: reference.slice(0, 4) } : {}),
      },
      signal,
      timeoutMs: 180_000,
    })
    let images = extractImages(reply)
    if (!images.length) {
      // 官方文档：AIPDD 异步图片模型返回任务对象（id/task_id + status），异步图片任务在提交路径后追加 id 查询
      // （GET /images/generations/{id} 或 GET /images/edits/{id}）。拿到 taskId 时轮询到出图，不丢掉已计费的任务。
      const taskId = typeof api.taskIdOf === 'function' ? api.taskIdOf(reply) : undefined
      if (taskId && typeof api.pollTask === 'function') {
        const polled = await api.pollTask(channels.ctx, path, taskId, signal, 180_000)
        if (polled.url) images = [{ url: polled.url }]
      }
    }
    if (!images.length) return { images: [], degraded: true, reason: '生图接口没有返回图片：请稍后重试或换用其它图片模型' }
    return { images, degraded: false }
  } catch (error) {
    return { images: [], degraded: true, reason: `生图失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

/** 把商品行压成一行提示词素材，供提示词构造使用。 */
export function productBrief(product: InsightProduct | undefined): string {
  if (!product) return ''
  const parts = [
    product.title,
    product.category ? `品类：${product.category}` : '',
    product.style ? `风格：${product.style}` : '',
    product.fabric ? `面料：${product.fabric}` : '',
    product.silhouette ? `廓形：${product.silhouette}` : '',
    product.pattern ? `图案：${product.pattern}` : '',
    product.craft ? `工艺：${product.craft}` : '',
    product.colors.length ? `颜色：${product.colors.join('、')}` : '',
  ].filter(Boolean)
  return parts.join('；')
}
