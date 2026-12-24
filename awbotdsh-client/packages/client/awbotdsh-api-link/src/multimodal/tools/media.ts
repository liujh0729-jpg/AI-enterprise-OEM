import {
  AIPDD_ENDPOINTS,
  apiJson,
  apiResponse,
  chooseModel,
  errorOfTask,
  extractUrl,
  pollTask,
  readLocalFile,
  saveGeneratedBase64,
  saveGeneratedBytes,
  taskIdOf,
  taskStatusOf,
  unwrapEnvelope,
} from '../gateway.js'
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
  responseError,
  tool,
  waitOf,
} from '../toolkit.js'
import { strOf } from '../toolkit.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

async function generatedImages(
  ctx: Context,
  model: string,
  result: unknown,
  waitMs: number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const images = await materializeImages(result)
  if (images.length > 0) return { model, images }
  const taskId = taskIdOf(result)
  if (taskId === undefined) return { model, response: result }
  if (waitMs <= 0) return { model, taskId, status: taskStatusOf(result) || 'processing' }
  const polled = await pollTask(ctx, AIPDD_ENDPOINTS.images, taskId, signal, waitMs)
  if (polled.url !== undefined) return { model, images: [{ url: polled.url }], taskId, status: polled.status }
  return { model, taskId, status: polled.status }
}

export function mediaAipddTools(ctx: Context): ToolDefinition[] {
  return [
    tool({
      name: 'aipdd_image_generate',
      description: 'AIPDD 文生图，POST /images/generations：prompt 必填，可选 size、count(1-4)、model。同步返回图片 URL；base64 结果自动落成本机文件；异步任务会按 waitMs 轮询。适合海报、插画、商品图和视觉素材生成。',
      parameters: {
        prompt: { type: 'string', required: true, description: '图片提示词' },
        model: { type: 'string', description: '图片模型；省略时自动选择' },
        size: { type: 'string', description: '如 1024x1024' },
        count: { type: 'number', description: '生成数量 1-4' },
        waitMs: { type: 'number', description: '异步任务最长等待毫秒，默认 120000；0 只提交' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const prompt = strOf(args.prompt).trim()
        if (!prompt) throw new Error('请提供 prompt')
        const model = await chooseModel(ctx, 'image', args.model, exec.signal)
        const result = await apiJson(ctx, AIPDD_ENDPOINTS.images, {
          json: {
            model,
            prompt,
            n: Math.max(1, Math.min(4, Math.round(numberOr(args.count, 1)))),
            ...(args.size ? { size: strOf(args.size) } : {}),
          },
          signal: exec.signal,
          timeoutMs: 180_000,
        })
        return json(await generatedImages(ctx, model, result, waitOf(args.waitMs, 120_000), exec.signal))
      },
    }),
    tool({
      name: 'aipdd_image_edit',
      description: 'AIPDD 图生图/局部重绘，POST /images/edits：传 1-4 张本机图片、编辑提示词，可加 mask 蒙版、size、count。用于改风格、换背景、局部修改和参考图生成；返回生成图 URL 或本机文件。',
      parameters: {
        images: { type: 'array', items: { type: 'string' }, required: true, description: '本机图片绝对路径，1-4 张' },
        prompt: { type: 'string', required: true, description: '编辑提示词' },
        maskPath: { type: 'string', description: '可选蒙版图片绝对路径' },
        model: { type: 'string', description: '图片模型；省略时自动选择' },
        size: { type: 'string', description: '输出尺寸' },
        count: { type: 'number', description: '生成数量 1-4' },
        waitMs: { type: 'number', description: '异步任务最长等待毫秒，默认 120000' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const paths = array(args.images).map(value => strOf(value)).filter(Boolean).slice(0, 4)
        if (paths.length === 0) throw new Error('请提供至少一张本机图片')
        const prompt = strOf(args.prompt).trim()
        if (!prompt) throw new Error('请提供 prompt')
        const model = await chooseModel(ctx, 'image', args.model, exec.signal)
        const form = new FormData()
        for (const path of paths) {
          const file = await readLocalFile(path, 20 * 1024 * 1024, '图片')
          form.append('image', new Blob([arrayBufferOf(file.bytes)], { type: file.mime }), file.name)
        }
        if (args.maskPath) {
          const mask = await readLocalFile(args.maskPath, 20 * 1024 * 1024, '蒙版')
          form.append('mask', new Blob([arrayBufferOf(mask.bytes)], { type: mask.mime }), mask.name)
        }
        form.append('model', model)
        form.append('prompt', prompt)
        form.append('n', String(Math.max(1, Math.min(4, Math.round(numberOr(args.count, 1))))))
        if (args.size) form.append('size', strOf(args.size))
        const result = await apiJson(ctx, AIPDD_ENDPOINTS.imageEdits, {
          form,
          signal: exec.signal,
          timeoutMs: 180_000,
        })
        return json(await generatedImages(ctx, model, result, waitOf(args.waitMs, 120_000), exec.signal))
      },
    }),
    tool({
      name: 'aipdd_video_generate',
      description: 'AIPDD 文生视频，POST /videos：prompt 必填，可选 duration、resolution、ratio、model。同步返回视频 URL，或返回可继续用 aipdd_task_status 查询的 taskId；waitMs 默认 180000 自动轮询。适合广告片、镜头素材和短视频生成。',
      parameters: {
        prompt: { type: 'string', required: true, description: '视频提示词' },
        model: { type: 'string', description: '视频模型；省略时自动选择' },
        duration: { type: 'number', description: '时长秒' },
        resolution: { type: 'string', description: '如 720p' },
        ratio: { type: 'string', description: '如 16:9、9:16' },
        waitMs: { type: 'number', description: '轮询等待毫秒，默认 180000；0 只提交' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const prompt = strOf(args.prompt).trim()
        if (!prompt) throw new Error('请提供 prompt')
        const model = await chooseModel(ctx, 'video', args.model, exec.signal)
        const duration = args.duration === undefined ? undefined : Math.max(1, numberOr(args.duration, 5))
        const resolution = args.resolution ? strOf(args.resolution) : ''
        const result = await apiJson(ctx, AIPDD_ENDPOINTS.videos, {
          json: {
            model,
            prompt,
            // AIPDD 正式字段是 duration_seconds / video_resolution，旧名一并保留兼容自定义网关。
            ...(duration === undefined ? {} : { duration, duration_seconds: duration }),
            ...(resolution ? { resolution, video_resolution: resolution } : {}),
            ...(args.ratio ? { ratio: strOf(args.ratio) } : {}),
          },
          signal: exec.signal,
          timeoutMs: 180_000,
        })
        const direct = extractUrl(result)
        if (direct !== undefined) return json({ model, status: 'completed', url: direct })
        const taskId = taskIdOf(result)
        if (taskId === undefined) return json({ model, response: result })
        const waitMs = waitOf(args.waitMs, 180_000)
        if (waitMs <= 0) return json({ model, taskId, status: taskStatusOf(result) || 'processing' })
        const polled = await pollTask(ctx, AIPDD_ENDPOINTS.videos, taskId, exec.signal, waitMs)
        return json({
          model,
          taskId,
          status: polled.status,
          ...(polled.url === undefined ? { response: polled.body } : { url: polled.url }),
        })
      },
    }),
    tool({
      name: 'aipdd_audio_speech',
      description: 'AIPDD 语音合成 TTS，POST /audio/speech：input 文本必填，可选音色 voice、格式 mp3/wav/opus/aac/flac、语速 speed。返回音频 URL 或直接落成本机音频文件，适合配音、口播和有声内容。',
      parameters: {
        input: { type: 'string', required: true, description: '要合成的文本' },
        model: { type: 'string', description: '语音模型；省略时自动选择' },
        voice: { type: 'string', description: '音色 ID' },
        format: { type: 'string', description: 'mp3/wav/opus/aac/flac，默认 mp3' },
        speed: { type: 'number', description: '语速' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const input = strOf(args.input).trim()
        if (!input) throw new Error('请提供 input')
        const model = await chooseModel(ctx, 'audio', args.model, exec.signal)
        const format = audioExtension(strOf(args.format) || 'mp3')
        const response = await apiResponse(ctx, AIPDD_ENDPOINTS.speech, {
          json: {
            model,
            input,
            response_format: format,
            ...(args.voice ? { voice: strOf(args.voice) } : {}),
            ...(args.speed === undefined ? {} : { speed: numberOr(args.speed, 1) }),
          },
          signal: exec.signal,
          timeoutMs: 180_000,
        })
        if (!response.ok) throw await responseError(response, AIPDD_ENDPOINTS.speech)
        const contentType = strOf(response.headers.get('content-type'))
        if (contentType.includes('json')) {
          const body = unwrapEnvelope(JSON.parse(await response.text()) as unknown)
          const url = extractUrl(body)
          if (url !== undefined) return json({ model, url })
          const data = object(body)
          const b64 = strOf(data.audio || data.b64_json || data.base64)
          if (b64) return json({ model, path: await saveGeneratedBase64(b64, format) })
          return json({ model, response: body })
        }
        const bytes = new Uint8Array(await response.arrayBuffer())
        return json({ model, path: await saveGeneratedBytes(bytes, contentTypeExtension(contentType)), bytes: bytes.byteLength })
      },
    }),
    tool({
      name: 'aipdd_transcribe',
      description: 'AIPDD 语音识别 ASR，POST /audio/transcriptions：上传本机音频或视频（上限 100MB），可选 language、prompt、responseFormat(json/text/srt/vtt)。用于转写、字幕初稿和会议记录；返回 text 或原始 response。',
      parameters: {
        path: { type: 'string', required: true, description: '本机音视频绝对路径' },
        model: { type: 'string', description: 'ASR 模型；省略时自动选择' },
        language: { type: 'string', description: '语言代码，如 zh、en' },
        prompt: { type: 'string', description: '转写提示' },
        responseFormat: { type: 'string', description: 'json/text/srt/vtt，默认 json' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const file = await readLocalFile(args.path, 100 * 1024 * 1024, '音视频')
        const model = await chooseModel(ctx, 'asr', args.model, exec.signal)
        const form = new FormData()
        form.append('file', new Blob([arrayBufferOf(file.bytes)], { type: file.mime }), file.name)
        form.append('model', model)
        if (args.language) form.append('language', strOf(args.language))
        if (args.prompt) form.append('prompt', strOf(args.prompt))
        form.append('response_format', strOf(args.responseFormat) || 'json')
        const response = await apiResponse(ctx, AIPDD_ENDPOINTS.transcriptions, {
          form,
          signal: exec.signal,
          timeoutMs: 300_000,
        })
        if (!response.ok) throw await responseError(response, AIPDD_ENDPOINTS.transcriptions)
        const text = await response.text()
        if (!strOf(response.headers.get('content-type')).includes('json')) return json({ model, text: text.trim() })
        return json({ model, response: unwrapEnvelope(JSON.parse(text) as unknown) })
      },
    }),
    tool({
      name: 'aipdd_task_status',
      description: '查询 AIPDD 异步图片或视频任务，GET /images/{taskId} 或 /videos/{taskId}：返回 status、产物 url 和上游 response。生成工具返回 taskId 但 waitMs=0 时，用它继续等待或恢复查询。',
      parameters: {
        kind: { type: 'string', required: true, enum: ['image', 'video'], description: '任务类型' },
        taskId: { type: 'string', required: true, description: '生成接口返回的 taskId' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const kind = strOf(args.kind)
        if (kind !== 'image' && kind !== 'video') throw new Error('kind 必须是 image 或 video')
        const taskId = strOf(args.taskId).trim()
        if (!taskId) throw new Error('请提供 taskId')
        const basePath = kind === 'video' ? AIPDD_ENDPOINTS.videos : AIPDD_ENDPOINTS.images
        const body = await apiJson(ctx, `${basePath}/${encodeURIComponent(taskId)}`, { method: 'GET', signal: exec.signal, timeoutMs: 45_000 })
        const url = extractUrl(body)
        const status = taskStatusOf(body) || (url === undefined ? 'processing' : 'completed')
        return json({
          kind,
          taskId,
          status,
          ...(url === undefined ? {} : { url }),
          ...(errorOfTask(body) ? { error: errorOfTask(body) } : {}),
          response: body,
        })
      },
    }),
  ]
}
