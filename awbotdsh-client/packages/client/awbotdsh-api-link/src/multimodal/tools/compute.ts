import {
  readLocalFile,
  saveGeneratedBase64,
  saveGeneratedBytes,
} from '../gateway.js'
import {
  chooseComputeModel,
  computeJson,
  computeResponse,
  listComputeModels,
  pollComputeTask,
  statusOf,
  taskIdOf,
  textOfChat,
  urlOf,
} from '../compute/client.js'
import {
  type ComputeSourceConfig,
  readPlatformGrant,
  resolveComputeSource,
} from '../compute/sources.js'
import {
  array,
  arrayBufferOf,
  audioExtension,
  contentTypeExtension,
  json,
  materializeImages,
  numberOr,
  object,
  output,
  tool,
  waitOf,
} from '../toolkit.js'
import { strOf } from '../toolkit.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

async function sourceOf(ctx: Context, value: unknown): Promise<ComputeSourceConfig> {
  return resolveComputeSource(ctx, value)
}

function textMessages(args: Record<string, unknown>): Array<{ role: string; content: string }> {
  const messages = array(args.messages).flatMap((entry) => {
    const item = object(entry)
    const role = strOf(item.role).trim()
    const content = typeof item.content === 'string' ? item.content : ''
    return ['system', 'user', 'assistant'].includes(role) && content ? [{ role, content }] : []
  })
  if (messages.length === 0) {
    const prompt = strOf(args.prompt).trim()
    if (!prompt) throw new Error('请提供 messages 或 prompt')
    messages.push({ role: 'user', content: prompt })
  }
  const system = strOf(args.system).trim()
  return system ? [{ role: 'system', content: system }, ...messages] : messages
}

async function requireResponse(source: ComputeSourceConfig, path: string, response: Response): Promise<Response> {
  if (response.ok) return response
  const text = await response.text().catch(() => '')
  throw new Error(`${source.label} ${path} 失败（HTTP ${response.status}）${text.trim().slice(0, 400) ? `：${text.trim().slice(0, 400)}` : ''}`)
}

async function generatedImages(source: ComputeSourceConfig, model: string, result: unknown): Promise<Record<string, unknown>> {
  const images = await materializeImages(result)
  if (images.length > 0) return { source: source.id, model, images }
  const taskId = taskIdOf(result)
  return {
    source: source.id,
    model,
    ...(taskId ? { taskId, status: statusOf(result) || 'submitted' } : {}),
    response: result,
  }
}

export function computeTools(ctx: Context): ToolDefinition[] {
  return [
    tool({
      name: 'compute_sources',
      description: '查看两套可接入的 OpenAI 兼容算力源是否可用：plaza＝本系统平台「模型广场 / 算力广场」，优先复用 AWBotDSH 已登录的平台地址与 lk_/ek_ 授权；newapi＝自建 NewAPI 网关。返回每套的 Base URL、鉴权方式、模型数量和错误提示，不返回 Key。选文本/图片/视频/向量模型前先调用它。',
      parameters: {},
      output,
      async execute(_args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const sources: Record<string, unknown>[] = []
        for (const id of ['plaza', 'newapi']) {
          try {
            const source = await sourceOf(ctx, id)
            const grant = source.id === 'plaza' ? await readPlatformGrant() : {}
            const grantedModel = strOf(grant.model).trim()
            let modelCount: number | undefined
            let modelsError: string | undefined
            try {
              modelCount = (await listComputeModels(source, exec.signal)).length
            } catch (error) {
              modelsError = error instanceof Error ? error.message : String(error)
            }
            sources.push({
              id: source.id,
              label: source.label,
              configured: true,
              baseUrl: source.baseUrl,
              auth: source.id === 'plaza' ? 'Bearer ek_ / lk_' : 'Bearer NewAPI Token',
              keyRefs: source.keyRefs,
              ...(grantedModel ? { grantedModel, channelId: grant.channelId } : {}),
              ...(modelCount === undefined ? {} : { modelCount }),
              ...(modelsError === undefined ? {} : { modelsError }),
            })
          } catch (error) {
            sources.push({
              id,
              label: id === 'plaza' ? '本系统算力广场' : 'NewAPI 算力网关',
              configured: false,
              hint: error instanceof Error ? error.message : String(error),
            })
          }
        }
        return json({
          sources,
          usage: 'source=plaza 调本系统算力广场；source=newapi 调 NewAPI。先 compute_models 选模型；端点专有字段用 compute_request。',
        })
      },
    }),
    tool({
      name: 'compute_models',
      description: '列出本系统算力广场（source=plaza）或 NewAPI（source=newapi）当前可用的模型，并按文本/图片/视频/音频/ASR/向量/重排分类。算力广场会返回模型支持的 endpoints、计费单位和折扣，便于先确认模型能否走目标端点再调用。',
      parameters: {
        source: { type: 'string', enum: ['plaza', 'newapi'], description: '算力源；省略时优先本系统算力广场，其次 NewAPI' },
        query: { type: 'string', description: '按模型 ID、显示名、厂牌搜索' },
        kind: { type: 'string', enum: ['text', 'image', 'video', 'audio', 'asr', 'embedding', 'rerank', 'other'], description: '按能力过滤' },
        limit: { type: 'number', description: '最多返回条数，默认 100，最大 500' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const source = await sourceOf(ctx, args.source)
        const query = strOf(args.query).trim().toLowerCase()
        const kind = strOf(args.kind).trim().toLowerCase()
        const limit = Math.max(1, Math.min(500, Math.round(numberOr(args.limit, 100))))
        const models = await listComputeModels(source, exec.signal)
        const matched = models
          .filter(model => !kind || model.kind === kind)
          .filter(model => !query || `${model.id} ${model.displayName} ${model.ownedBy}`.toLowerCase().includes(query))
          .slice(0, limit)
        return json({ source: source.id, label: source.label, total: models.length, returned: matched.length, models: matched })
      },
    }),
    tool({
      name: 'compute_chat',
      description: '通过本系统算力广场（source=plaza）或 NewAPI（source=newapi）调用 OpenAI 兼容 /chat/completions 文本模型。支持 messages、system、prompt、maxTokens、temperature 和 options 透传；模型省略时按模型目录自动选文本模型。返回 text、usage 与上游 response。',
      parameters: {
        source: { type: 'string', enum: ['plaza', 'newapi'], description: '算力源；省略时优先本系统算力广场' },
        model: { type: 'string', description: '模型 ID；省略时自动选择文本模型' },
        messages: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'OpenAI messages 数组' },
        prompt: { type: 'string', description: '没有 messages 时的用户提示' },
        system: { type: 'string', description: '系统提示' },
        maxTokens: { type: 'number', description: '最大输出 token' },
        temperature: { type: 'number', description: '采样温度' },
        options: { type: 'object', additionalProperties: true, description: '其余 OpenAI 兼容字段，例如 response_format、tools、top_p' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const source = await sourceOf(ctx, args.source)
        const model = await chooseComputeModel(source, 'text', args.model, exec.signal, '/chat/completions')
        const body = {
          ...object(args.options),
          model,
          messages: textMessages(args),
          stream: false,
          ...(args.maxTokens === undefined ? {} : { max_tokens: Math.max(1, Math.round(numberOr(args.maxTokens, 1024))) }),
          ...(args.temperature === undefined ? {} : { temperature: numberOr(args.temperature, 0.7) }),
        }
        const result = await computeJson(source, '/chat/completions', { json: body, signal: exec.signal, timeoutMs: 180_000 })
        const text = textOfChat(result)
        return json({
          source: source.id,
          model,
          text,
          usage: object(result).usage ?? null,
          response: result,
        })
      },
    }),
    tool({
      name: 'compute_image_generate',
      description: '通过本系统算力广场（source=plaza）或 NewAPI（source=newapi）调用 OpenAI 兼容 /images/generations 生成图片。支持 prompt、model、size、count(1-4)、responseFormat 与 options；返回图片 URL，base64 自动落成本机文件。算力广场按张计费。',
      parameters: {
        source: { type: 'string', enum: ['plaza', 'newapi'], description: '算力源；省略时优先本系统算力广场' },
        prompt: { type: 'string', required: true, description: '图片提示词' },
        model: { type: 'string', description: '图片模型；省略时自动选择' },
        size: { type: 'string', description: '如 1024x1024' },
        count: { type: 'number', description: '生成数量 1-4' },
        responseFormat: { type: 'string', enum: ['url', 'b64_json'], description: '返回 URL 或 base64' },
        options: { type: 'object', additionalProperties: true, description: '其余图片接口字段，例如 quality、style' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const source = await sourceOf(ctx, args.source)
        const prompt = strOf(args.prompt).trim()
        if (!prompt) throw new Error('请提供 prompt')
        const model = await chooseComputeModel(source, 'image', args.model, exec.signal, '/images/generations')
        const result = await computeJson(source, '/images/generations', {
          json: {
            ...object(args.options),
            model,
            prompt,
            n: Math.max(1, Math.min(4, Math.round(numberOr(args.count, 1)))),
            ...(args.size ? { size: strOf(args.size) } : {}),
            ...(args.responseFormat ? { response_format: strOf(args.responseFormat) } : {}),
          },
          signal: exec.signal,
          timeoutMs: 300_000,
        })
        return json(await generatedImages(source, model, result))
      },
    }),
    tool({
      name: 'compute_image_edit',
      description: '通过本系统算力广场（source=plaza）或 NewAPI（source=newapi）调用 OpenAI 兼容 /images/edits 做图生图、参考图改图和局部重绘。传 1-4 张本机图片、提示词，可加蒙版、尺寸、数量和 options；返回图片 URL 或本机文件。算力广场按张计费。',
      parameters: {
        source: { type: 'string', enum: ['plaza', 'newapi'], description: '算力源；省略时优先本系统算力广场' },
        images: { type: 'array', items: { type: 'string' }, required: true, description: '本机图片绝对路径，1-4 张' },
        prompt: { type: 'string', required: true, description: '编辑提示词' },
        maskPath: { type: 'string', description: '可选蒙版图片绝对路径' },
        model: { type: 'string', description: '图片模型；省略时自动选择' },
        size: { type: 'string', description: '输出尺寸' },
        count: { type: 'number', description: '生成数量 1-4' },
        responseFormat: { type: 'string', enum: ['url', 'b64_json'], description: '返回 URL 或 base64' },
        options: { type: 'object', additionalProperties: true, description: '其余图片编辑接口字段' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const source = await sourceOf(ctx, args.source)
        const paths = array(args.images).map(value => strOf(value)).filter(Boolean).slice(0, 4)
        if (paths.length === 0) throw new Error('请提供至少一张本机图片')
        const prompt = strOf(args.prompt).trim()
        if (!prompt) throw new Error('请提供 prompt')
        const model = await chooseComputeModel(source, 'image', args.model, exec.signal, '/images/edits')
        const form = new FormData()
        for (const path of paths) {
          const file = await readLocalFile(path, 20 * 1024 * 1024, '图片')
          form.append('image', new Blob([arrayBufferOf(file.bytes)], { type: file.mime }), file.name)
        }
        if (args.maskPath) {
          const mask = await readLocalFile(args.maskPath, 20 * 1024 * 1024, '蒙版')
          form.append('mask', new Blob([arrayBufferOf(mask.bytes)], { type: mask.mime }), mask.name)
        }
        for (const [key, value] of Object.entries(object(args.options))) {
          if (['model', 'prompt', 'n', 'size', 'response_format', 'image', 'mask'].includes(key)) continue
          if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') form.append(key, String(value))
        }
        form.append('model', model)
        form.append('prompt', prompt)
        form.append('n', String(Math.max(1, Math.min(4, Math.round(numberOr(args.count, 1))))))
        if (args.size) form.append('size', strOf(args.size))
        if (args.responseFormat) form.append('response_format', strOf(args.responseFormat))
        const result = await computeJson(source, '/images/edits', { form, signal: exec.signal, timeoutMs: 300_000 })
        return json(await generatedImages(source, model, result))
      },
    }),
    tool({
      name: 'compute_audio_speech',
      description: '通过本系统算力广场（source=plaza）或 NewAPI（source=newapi）调用 /audio/speech 做 TTS 语音合成。支持文本、音色、格式和语速；返回音频 URL，二进制响应直接落成本机音频文件。算力广场按次计费。',
      parameters: {
        source: { type: 'string', enum: ['plaza', 'newapi'], description: '算力源；省略时优先本系统算力广场' },
        input: { type: 'string', required: true, description: '要合成的文本' },
        model: { type: 'string', description: 'TTS 模型；省略时自动选择' },
        voice: { type: 'string', description: '音色 ID' },
        format: { type: 'string', description: 'mp3/wav/opus/aac/flac，默认 mp3' },
        speed: { type: 'number', description: '语速' },
        options: { type: 'object', additionalProperties: true, description: '其余语音合成字段' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const source = await sourceOf(ctx, args.source)
        const input = strOf(args.input).trim()
        if (!input) throw new Error('请提供 input')
        const model = await chooseComputeModel(source, 'audio', args.model, exec.signal, '/audio/speech')
        const format = audioExtension(strOf(args.format) || 'mp3')
        const response = await requireResponse(source, '/audio/speech', await computeResponse(source, '/audio/speech', {
          json: {
            ...object(args.options),
            model,
            input,
            response_format: format,
            ...(args.voice ? { voice: strOf(args.voice) } : {}),
            ...(args.speed === undefined ? {} : { speed: numberOr(args.speed, 1) }),
          },
          signal: exec.signal,
          timeoutMs: 180_000,
        }))
        const contentType = strOf(response.headers.get('content-type'))
        if (contentType.includes('json')) {
          const body = JSON.parse(await response.text()) as unknown
          const url = urlOf(body)
          if (url !== undefined) return json({ source: source.id, model, url })
          const data = object(body)
          const b64 = strOf(data.audio || data.b64_json || data.base64)
          if (b64) return json({ source: source.id, model, path: await saveGeneratedBase64(b64, format) })
          return json({ source: source.id, model, response: body })
        }
        const bytes = new Uint8Array(await response.arrayBuffer())
        const path = await saveGeneratedBytes(bytes, contentTypeExtension(contentType))
        return json({ source: source.id, model, path, bytes: bytes.byteLength })
      },
    }),
    tool({
      name: 'compute_transcribe',
      description: '通过本系统算力广场（source=plaza）或 NewAPI（source=newapi）调用 /audio/transcriptions 做 ASR 转写和字幕初稿。读取本机音频或视频（上限 100MB），支持语言、提示和 json/text/srt/vtt 输出；返回 text 或原始 response。',
      parameters: {
        source: { type: 'string', enum: ['plaza', 'newapi'], description: '算力源；省略时优先本系统算力广场' },
        path: { type: 'string', required: true, description: '本机音视频绝对路径' },
        model: { type: 'string', description: 'ASR 模型；省略时自动选择' },
        language: { type: 'string', description: '语言代码，如 zh、en' },
        prompt: { type: 'string', description: '转写提示' },
        responseFormat: { type: 'string', description: 'json/text/srt/vtt，默认 json' },
        options: { type: 'object', additionalProperties: true, description: '其余转写字段，例如 temperature' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const source = await sourceOf(ctx, args.source)
        const file = await readLocalFile(args.path, 100 * 1024 * 1024, '音视频')
        const model = await chooseComputeModel(source, 'asr', args.model, exec.signal, '/audio/transcriptions')
        const form = new FormData()
        form.append('file', new Blob([arrayBufferOf(file.bytes)], { type: file.mime }), file.name)
        form.append('model', model)
        if (args.language) form.append('language', strOf(args.language))
        if (args.prompt) form.append('prompt', strOf(args.prompt))
        form.append('response_format', strOf(args.responseFormat) || 'json')
        for (const [key, value] of Object.entries(object(args.options))) {
          if (['file', 'model', 'language', 'prompt', 'response_format'].includes(key)) continue
          if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') form.append(key, String(value))
        }
        const response = await requireResponse(source, '/audio/transcriptions', await computeResponse(source, '/audio/transcriptions', {
          form,
          signal: exec.signal,
          timeoutMs: 300_000,
        }))
        const contentType = strOf(response.headers.get('content-type'))
        const text = await response.text()
        if (!contentType.includes('json')) return json({ source: source.id, model, text: text.trim() })
        return json({ source: source.id, model, response: JSON.parse(text) as unknown })
      },
    }),
    tool({
      name: 'compute_embeddings',
      description: '通过本系统算力广场（source=plaza）或 NewAPI（source=newapi）调用 /embeddings 生成文本向量。单条 text 或最多 64 条 texts，返回与输入顺序一致的 vectors；适合检索、聚类和相似度计算。',
      parameters: {
        source: { type: 'string', enum: ['plaza', 'newapi'], description: '算力源；省略时优先本系统算力广场' },
        text: { type: 'string', description: '单条文本' },
        texts: { type: 'array', items: { type: 'string' }, description: '多条文本，最多 64 条' },
        model: { type: 'string', description: '向量模型；省略时自动选择' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const source = await sourceOf(ctx, args.source)
        const texts = array(args.texts).map(value => strOf(value)).filter(Boolean).slice(0, 64)
        if (texts.length === 0 && typeof args.text === 'string' && args.text.trim()) texts.push(args.text.trim())
        if (texts.length === 0) throw new Error('请提供 text 或 texts')
        const model = await chooseComputeModel(source, 'embedding', args.model, exec.signal, '/embeddings')
        const result = object(await computeJson(source, '/embeddings', {
          json: { model, input: texts.length === 1 ? texts[0] : texts },
          signal: exec.signal,
          timeoutMs: 120_000,
        }))
        const vectors = array(result.data).map(entry => array(object(entry).embedding))
        return json({ source: source.id, model, vectors, usage: result.usage ?? null })
      },
    }),
    tool({
      name: 'compute_video_generate',
      description: '通过本系统算力广场（source=plaza）或 NewAPI（source=newapi）调用 OpenAI 兼容 /videos 视频生成：支持 prompt、model、duration、resolution、ratio、参考图 URL 和 options，返回 video_url 或 taskId。waitMs>0 时按 /videos/{taskId} 轮询到出片；算力广场按秒计费。',
      parameters: {
        source: { type: 'string', enum: ['plaza', 'newapi'], description: '算力源；省略时优先本系统算力广场' },
        prompt: { type: 'string', required: true, description: '视频提示词' },
        model: { type: 'string', description: '视频模型；省略时自动选择' },
        duration: { type: 'number', description: '时长秒' },
        resolution: { type: 'string', description: '如 720p、1080p' },
        ratio: { type: 'string', description: '如 16:9、9:16' },
        imageUrl: { type: 'string', description: '参考图公网 URL（不接收本机路径）' },
        options: { type: 'object', additionalProperties: true, description: '其余视频接口字段' },
        waitMs: { type: 'number', description: '轮询等待毫秒，默认 0 只提交' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const source = await sourceOf(ctx, args.source)
        const prompt = strOf(args.prompt).trim()
        if (!prompt) throw new Error('请提供 prompt')
        const model = await chooseComputeModel(source, 'video', args.model, exec.signal, '/videos')
        const result = await computeJson(source, '/videos', {
          json: {
            ...object(args.options),
            model,
            prompt,
            ...(args.duration === undefined ? {} : { duration: Math.max(1, Math.round(numberOr(args.duration, 5))) }),
            ...(args.resolution ? { resolution: strOf(args.resolution) } : {}),
            ...(args.ratio ? { ratio: strOf(args.ratio) } : {}),
            ...(args.imageUrl ? { image_url: strOf(args.imageUrl) } : {}),
          },
          signal: exec.signal,
          timeoutMs: 180_000,
        })
        const direct = urlOf(result)
        if (direct !== undefined) return json({ source: source.id, model, status: 'completed', videoUrl: direct, response: result })
        const taskId = taskIdOf(result)
        if (!taskId) return json({ source: source.id, model, response: result })
        const summary: Record<string, unknown> = { source: source.id, model, taskId, status: statusOf(result) || 'queued' }
        const waitMs = waitOf(args.waitMs, 0)
        if (waitMs <= 0) return json(summary)
        const polled = await pollComputeTask(source, taskId, exec.signal, waitMs)
        return json({
          ...summary,
          status: polled.status,
          ...(polled.url === undefined ? {} : { videoUrl: polled.url }),
          response: polled.response,
        })
      },
    }),
    tool({
      name: 'compute_request',
      description: '在指定算力源上直调任意 OpenAI 兼容端点：source=plaza 或 newapi，method=GET/POST，path 如 /chat/completions、/rerank、/models、/videos/{id}、/systemone。用于视频任务查询、重排、审核、responses 等尚未封装成命名工具的接口；只接受相对路径并自动拼接 Base URL，返回原始 JSON。',
      parameters: {
        source: { type: 'string', enum: ['plaza', 'newapi'], description: '算力源；省略时优先本系统算力广场' },
        method: { type: 'string', enum: ['GET', 'POST'], description: 'HTTP 方法，默认 POST' },
        path: { type: 'string', required: true, description: '相对路径，例如 /videos/{taskId}；不要带 http(s) 或 /v1' },
        body: { type: 'object', additionalProperties: true, description: 'POST 的 JSON 请求体' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const source = await sourceOf(ctx, args.source)
        const method = (strOf(args.method) || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST'
        const path = strOf(args.path).trim()
        if (!path) throw new Error('请提供 path')
        const result = await computeJson(source, path, {
          method,
          ...(method === 'POST' ? { json: object(args.body) } : {}),
          signal: exec.signal,
          timeoutMs: 180_000,
        })
        return json({ source: source.id, method, path, response: result })
      },
    }),
  ]
}
