/**
 * 从音视频 / 图片里读取文本：语音转写走 AIPDD 媒体网关的转写接口，
 * 图片走视觉模型的看图说话接口。
 *
 * 模型一律由用户自己在「设置 → 模型」配置：这里只读取宿主模型目录，
 * 按能力挑默认模型，不保存 base_url / api_key，也不自带任何模型配置。
 */
import type { Context } from '@deepseek-ai/cordis'

/** 本插件用到的 AIPDD 媒体网关接口（结构由调用处给出，不依赖其它插件的运行时）。 */
interface MediaGateway {
  api?: {
    apiResponse?: (
      ctx: Context,
      path: string,
      request: { json?: unknown; form?: FormData; signal: AbortSignal; timeoutMs?: number },
    ) => Promise<Response>
    apiJson?: (
      ctx: Context,
      path: string,
      request: { json?: unknown; form?: FormData; signal: AbortSignal; timeoutMs?: number },
    ) => Promise<unknown>
    unwrapEnvelope?: (value: unknown) => unknown
    pollTranscription?: (
      ctx: Context,
      basePath: string,
      taskId: string,
      signal: AbortSignal,
      waitMs?: number,
    ) => Promise<{ status: string; text: string; body: unknown }>
    AIPDD_ENDPOINTS?: Record<string, string>
  }
}

/** 平台模型设置发布的分类默认值（只读）。 */
interface PlatformModelBridge {
  defaults?: () => Record<string, string>
}

const ASR_MODEL = /whisper|transcrib|\basr\b|sensevoice/i

/** 真正能看图的模型：宿主声明 image 输入，或 id 明确是视觉模型；纯文本 gpt-4o/gemini 不在此列。 */
function isVisionModel (id: string, modalities: readonly string[] = []): boolean {
  if (modalities.includes('image')) return true
  if (/image|video|veo|sora|kling|seedream|flux|dall|tts|speech|audio|music|suno|embed|upscale/i.test(id)) return false
  return /vision|\bvl\b|omni|multimodal/i.test(id)
}

/** 没有可用模型时的统一提示：指向用户自己的模型设置。 */
export function missingModelError (kind: '字幕识别' | '视觉理解'): string {
  return `还没有可用的${kind}模型：请到「设置 → 模型」添加并选择一个${kind}模型后重试`
}

/** 读取宿主模型目录里符合能力的模型 id（平台渠道优先）。 */
async function modelOf (ctx: Context, pattern: RegExp, platformKey: string, vision = false): Promise<string> {
  const platformDefault = ((ctx.get('awbotdshPlatformModel') as PlatformModelBridge | undefined)?.defaults?.() ?? {})[platformKey]?.trim()
  if (platformDefault && (!vision || isVisionModel(platformDefault))) return platformDefault
  const ids: string[] = []
  try {
    for (const provider of ctx.llm.listProviders()) {
      let models: readonly { id: string; inputModalities?: readonly string[] }[] = []
      try {
        models = await ctx.llm.listModels(provider.id)
      } catch {
        models = []
      }
      for (const model of models) {
        if (!pattern.test(model.id)) continue
        if (vision && !isVisionModel(model.id, model.inputModalities)) continue
        ids.push(model.id)
      }
    }
  } catch {
    // 模型目录不可用时按「未配置」处理，提示用户去设置里选模型。
  }
  return ids[0] ?? ''
}

function mimeOf (name: string): string {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase()
  if (ext === 'mp3') return 'audio/mpeg'
  if (ext === 'm4a') return 'audio/mp4'
  if (ext === 'wav') return 'audio/wav'
  if (ext === 'aac') return 'audio/aac'
  if (ext === 'flac') return 'audio/flac'
  if (ext === 'ogg' || ext === 'opus') return 'audio/ogg'
  if (ext === 'mp4' || ext === 'm4v') return 'video/mp4'
  if (ext === 'mov') return 'video/quicktime'
  if (ext === 'webm') return 'video/webm'
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'gif') return 'image/gif'
  return 'image/jpeg'
}

/** 读取一段媒体里的文本。 */
export interface MediaTextInput {
  name: string
  bytes: Buffer
  kind: 'audio' | 'video' | 'image'
  language?: string
}

/**
 * 音视频用转写接口，图片用视觉模型。
 * @param ctx - 宿主上下文。
 * @param input - 文件名、字节与类型。
 * @returns 读到的纯文本。
 */
export async function readMediaText (ctx: Context, input: MediaTextInput): Promise<string> {
  const gateway = ctx.get('aipddMedia') as MediaGateway | undefined
  const api = gateway?.api
  if (!api?.apiResponse || !api.apiJson) {
    throw new Error('媒体接口不可用：请安装并启用「接口能力」插件（awbotdsh-api-link），并在「设置 → 接口能力」确认平台已配对')
  }
  const signal = AbortSignal.timeout(30 * 60 * 1000)
  if (input.kind === 'image') {
    const model = await modelOf(ctx, /./, 'vision', true)
    if (!model) throw new Error(missingModelError('视觉理解'))
    const dataUrl = `data:${mimeOf(input.name)};base64,${input.bytes.toString('base64')}`
    const result = await api.apiJson(ctx, '/chat/completions', {
      json: {
        model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: '读出这张图片里的全部文字（标题、正文、字幕、表格），保持原有顺序与换行；没有文字时只回复「无文字」。' },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        }],
      },
      signal,
      timeoutMs: 300_000,
    }) as Record<string, unknown>
    const choices = Array.isArray(result.choices) ? result.choices : []
    const message = choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>).message : undefined
    const content = message && typeof message === 'object' ? (message as Record<string, unknown>).content : ''
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.flatMap(part => part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string' ? [(part as Record<string, unknown>).text as string] : []).join('')
        : ''
    const clean = text.trim()
    if (!clean) throw new Error('视觉模型没有返回文本：可换用支持图片输入的模型后重试')
    if (clean === '无文字') throw new Error('图片里没有识别到文字：可换一张更清晰、文字更完整的图片')
    return clean
  }
  const model = await modelOf(ctx, ASR_MODEL, 'asr')
  if (!model) throw new Error(missingModelError('字幕识别'))
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(input.bytes)], { type: mimeOf(input.name) }), input.name)
  form.append('model', model)
  if (input.language) form.append('language', input.language)
  form.append('response_format', 'json')
  const response = await api.apiResponse(ctx, '/audio/transcriptions', { form, signal, timeoutMs: 30 * 60 * 1000 })
  const body = await response.text()
  if (!response.ok) throw new Error(`语音识别失败（HTTP ${response.status}）：${body.slice(0, 200)}`)
  if ((response.headers.get('content-type') ?? '').includes('json')) {
    const parsed = JSON.parse(body) as unknown
    const value = (api.unwrapEnvelope ? api.unwrapEnvelope(parsed) : parsed) as Record<string, unknown>
    const text = typeof value.text === 'string' ? value.text.trim() : ''
    if (text) return text
    // 官方共享算力异步转写（funasr-c）：202 {id,status:"queued"}，
    // 之后 GET /v1/audio/transcriptions/{id}，succeeded 时读取 text。
    const taskId = typeof value.task_id === 'string' ? value.task_id.trim() : typeof value.id === 'string' ? value.id.trim() : ''
    if (taskId && typeof api.pollTranscription === 'function') {
      const polled = await api.pollTranscription(ctx, api.AIPDD_ENDPOINTS?.transcriptions ?? '/audio/transcriptions', taskId, signal)
      const polledText = polled.text.trim()
      if (polledText) return polledText
    }
    throw new Error('语音识别没有返回文本：请确认素材里有清晰人声，或换用其它识别模型')
  }
  const text = body.trim()
  if (!text) throw new Error('语音识别没有返回文本：请确认素材里有清晰人声')
  return text
}
