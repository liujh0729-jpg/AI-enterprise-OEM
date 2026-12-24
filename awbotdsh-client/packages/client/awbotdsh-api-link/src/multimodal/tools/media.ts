import {
  AIPDD_ENDPOINTS,
  AipddHttpError,
  apiJson,
  apiResponse,
  chooseModel,
  errorOfTask,
  extractUrl,
  pollTask,
  pollTranscription,
  readLocalFile,
  recoverImagesByLogId,
  saveGeneratedBase64,
  saveGeneratedBytes,
  taskIdOf,
  taskStatusOf,
  unwrapEnvelope,
} from '../gateway.js'
import {
  array,
  arrayBufferOf,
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
  taskBasePath: string = AIPDD_ENDPOINTS.images,
): Promise<Record<string, unknown>> {
  const images = await materializeImages(result)
  if (images.length > 0) return { model, images }
  const taskId = taskIdOf(result)
  if (taskId === undefined) return { model, response: result }
  if (waitMs <= 0) return { model, taskId, status: taskStatusOf(result) || 'processing' }
  const polled = await pollTask(ctx, taskBasePath, taskId, signal, waitMs)
  if (polled.url !== undefined) return { model, images: [{ url: polled.url }], taskId, status: polled.status }
  return { model, taskId, status: polled.status }
}

/**
 * 网关超时 / 5xx 时用响应头 `X-Task-ID` 到调用详情查回图片；
 * 没有可恢复的 id 或没查到则返回 undefined，由调用方抛出原始错误。
 */
async function recoverImageFromLog(
  ctx: Context,
  error: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  if (!(error instanceof AipddHttpError) || error.taskId === '') return undefined
  const recovered = await recoverImagesByLogId(ctx, error.taskId, signal)
  if (recovered === null || recovered.urls.length === 0) return undefined
  return { data: recovered.urls.map(url => ({ url })) }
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
        let result: unknown
        try {
          result = await apiJson(ctx, AIPDD_ENDPOINTS.images, {
            json: {
              model,
              prompt,
              n: Math.max(1, Math.min(4, Math.round(numberOr(args.count, 1)))),
              ...(args.size ? { size: strOf(args.size) } : {}),
            },
            signal: exec.signal,
            timeoutMs: 180_000,
          })
        } catch (error) {
          result = await recoverImageFromLog(ctx, error, exec.signal)
          if (result === undefined) throw error
        }
        return json(await generatedImages(ctx, model, result, waitOf(args.waitMs, 120_000), exec.signal))
      },
    }),
    tool({
      name: 'aipdd_image_edit',
      description: 'AIPDD 图生图/局部重绘，POST /images/edits：官方 multipart 只接收一个 image 二进制文件（本机路径传 images 里的唯一一张）；多张参考图用 images 的 URL 数组（公网 HTTPS）走 JSON。支持 mask（multipart 单图时）、size、count；返回生成图 URL 或本机文件。',
      parameters: {
        images: { type: 'array', items: { type: 'string' }, description: '本机图片绝对路径（官方 multipart 只允许 1 张）；多参考图请改用 imageUrls；images 与 imageUrls 至少提供一个' },
        imageUrls: { type: 'array', items: { type: 'string' }, description: '可选：公网 HTTPS 参考图地址数组（JSON images 字段），用于多参考图；不能与本地 images 混用' },
        prompt: { type: 'string', required: true, description: '编辑提示词' },
        maskPath: { type: 'string', description: '可选蒙版图片绝对路径（仅单张本机图 multipart 时可用）' },
        model: { type: 'string', description: '图片模型；省略时自动选择' },
        size: { type: 'string', description: '输出尺寸' },
        count: { type: 'number', description: '生成数量 1-4' },
        waitMs: { type: 'number', description: '异步任务最长等待毫秒，默认 120000' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const paths = array(args.images).map(value => strOf(value)).filter(Boolean)
        const imageUrls = array(args.imageUrls).map(value => strOf(value)).filter(Boolean)
        if (paths.length === 0 && imageUrls.length === 0) throw new Error('请提供至少一张图片（images 本机路径或 imageUrls 公网地址）')
        if (paths.length > 1) {
          throw new Error('AIPDD 官方 /images/edits 的 multipart 只接收一个 image 文件：请只传一张本机图片，多张参考图请用 imageUrls 传公网 HTTPS 地址')
        }
        if (paths.length === 1 && imageUrls.length > 0) {
          throw new Error('本地图片与 imageUrls 不能混用：官方 multipart 的 image 是单个文件，JSON 的 images 是 URL 数组')
        }
        const prompt = strOf(args.prompt).trim()
        if (!prompt) throw new Error('请提供 prompt')
        const model = await chooseModel(ctx, 'image', args.model, exec.signal)
        const count = Math.max(1, Math.min(4, Math.round(numberOr(args.count, 1))))
        const size = args.size ? strOf(args.size) : ''
        let result: unknown
        try {
          if (imageUrls.length > 0) {
            if (args.maskPath) {
              throw new Error('mask 只支持 multipart 单图模式：传公网 imageUrls 时不能传 maskPath')
            }
            result = await apiJson(ctx, AIPDD_ENDPOINTS.imageEdits, {
              json: {
                model,
                prompt,
                n: count,
                ...(size ? { size } : {}),
                images: imageUrls,
              },
              signal: exec.signal,
              timeoutMs: 180_000,
            })
          } else {
            const file = await readLocalFile(paths[0], 10 * 1024 * 1024, '图片')
            const form = new FormData()
            form.append('image', new Blob([arrayBufferOf(file.bytes)], { type: file.mime }), file.name)
            if (args.maskPath) {
              const mask = await readLocalFile(args.maskPath, 10 * 1024 * 1024, '蒙版')
              form.append('mask', new Blob([arrayBufferOf(mask.bytes)], { type: mask.mime }), mask.name)
            }
            form.append('model', model)
            form.append('prompt', prompt)
            form.append('n', String(count))
            if (size) form.append('size', size)
            result = await apiJson(ctx, AIPDD_ENDPOINTS.imageEdits, {
              form,
              signal: exec.signal,
              timeoutMs: 180_000,
            })
          }
        } catch (error) {
          result = await recoverImageFromLog(ctx, error, exec.signal)
          if (result === undefined) throw error
        }
        return json(await generatedImages(ctx, model, result, waitOf(args.waitMs, 120_000), exec.signal, AIPDD_ENDPOINTS.imageEdits))
      },
    }),
    tool({
      name: 'aipdd_video_generate',
      description: 'AIPDD 文生视频，POST /videos：prompt 必填，可选 seconds（时长秒，文档字段）、resolution、ratio、model。字段按文档发送：seconds + metadata.resolution/metadata.ratio。同步返回视频 URL，或返回可继续用 aipdd_task_status 查询的 taskId；waitMs 默认 180000 自动轮询。适合广告片、镜头素材和短视频生成。',
      parameters: {
        prompt: { type: 'string', required: true, description: '视频提示词' },
        model: { type: 'string', description: '视频模型；省略时自动选择' },
        duration: { type: 'number', description: '时长秒（发送为文档字段 seconds）' },
        resolution: { type: 'string', description: '如 720p（发送为 metadata.resolution）' },
        ratio: { type: 'string', description: '如 16:9、9:16（发送为 metadata.ratio）' },
        waitMs: { type: 'number', description: '轮询等待毫秒，默认 180000；0 只提交' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const prompt = strOf(args.prompt).trim()
        if (!prompt) throw new Error('请提供 prompt')
        const model = await chooseModel(ctx, 'video', args.model, exec.signal)
        const duration = args.duration === undefined ? undefined : Math.max(1, numberOr(args.duration, 5))
        const resolution = args.resolution ? strOf(args.resolution) : ''
        const ratio = args.ratio ? strOf(args.ratio) : ''
        const result = await apiJson(ctx, AIPDD_ENDPOINTS.videos, {
          json: {
            model,
            prompt,
            // 文档：seconds 与 duration 同义，只传其一；顶层 resolution/ratio 是
            // HappyWan/Kling/Muse 的官方字段，Seedance 读 metadata.resolution/ratio，故两者都写。
            ...(duration === undefined ? {} : { seconds: String(duration) }),
            ...(resolution ? { resolution } : {}),
            ...(ratio ? { ratio } : {}),
            ...(resolution || ratio
              ? { metadata: { ...(resolution ? { resolution } : {}), ...(ratio ? { ratio } : {}) } }
              : {}),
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
      description: 'AIPDD 语音合成 TTS，POST /audio/speech：input（1–100 字符）与 voice 必填，输出固定为单声道 24kHz PCM16 WAV（文档规定的 response_format=wav）。返回本机音频文件路径，适合配音、口播和有声内容；更长的文本请用 aipdd_speech_job。',
      parameters: {
        input: { type: 'string', required: true, description: '要合成的文本（文档上限 100 个字符；更长请用 aipdd_speech_job）' },
        model: { type: 'string', description: '语音模型；省略时自动选择' },
        voice: { type: 'string', required: true, description: '音色 ID（可用 aipdd_speech_voices 查询预设音色）' },
        format: { type: 'string', description: '兼容参数：AIPDD /audio/speech 当前固定返回 wav，传其它值会被忽略' },
        speed: { type: 'number', description: '语速（自定义网关才支持）' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const input = strOf(args.input).trim()
        if (!input) throw new Error('请提供 input')
        if (input.length > 100) {
          throw new Error(`input 超过 AIPDD /audio/speech 的 100 字符上限（当前 ${input.length} 字）：请拆成多段，或改用 aipdd_speech_job（indextts2.5，最长 2000 字）`)
        }
        const voice = strOf(args.voice).trim()
        if (!voice) throw new Error('请提供 voice（音色 ID）：可用 aipdd_speech_voices 查看预设音色')
        const model = await chooseModel(ctx, 'audio', args.model, exec.signal)
        const response = await apiResponse(ctx, AIPDD_ENDPOINTS.speech, {
          json: {
            model,
            input,
            voice,
            // 文档：response_format 当前固定为 wav（单声道 24kHz PCM16）。
            response_format: 'wav',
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
          if (b64) return json({ model, path: await saveGeneratedBase64(b64, 'wav') })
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
        waitMs: { type: 'number', description: '异步转写（如 funasr-c 返回 202）最长等待毫秒，默认 300000；0 只提交' },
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
        const body = unwrapEnvelope(JSON.parse(text) as unknown)
        const record = object(body)
        const directText = strOf(record.text || record.transcript).trim()
        if (directText) return json({ model, text: directText, response: body })
        // 官方共享算力异步转写（funasr-c）：202 {id,status:"queued"}，
        // 之后 GET /v1/audio/transcriptions/{id}，succeeded 时读取 text。
        const taskId = strOf(record.task_id || record.id).trim()
        const waitMs = waitOf(args.waitMs, 300_000)
        if (taskId && waitMs > 0) {
          const polled = await pollTranscription(ctx, AIPDD_ENDPOINTS.transcriptions, taskId, exec.signal, waitMs)
          return json({
            model,
            taskId,
            status: polled.status,
            ...(polled.text ? { text: polled.text } : {}),
            response: polled.body,
          })
        }
        return json({ model, ...(taskId ? { taskId } : {}), response: body })
      },
    }),
    tool({
      name: 'aipdd_task_status',
      description: '查询 AIPDD 异步任务：kind=image 查 GET /images/generations/{taskId}，kind=image-edit 查 GET /images/edits/{taskId}（文生图与图片编辑的异步任务查询地址不同，按提交接口选），kind=video 查 GET /videos/{taskId}，kind=transcription 查 GET /audio/transcriptions/{taskId}（异步转写如 funasr-c）。返回 status、产物 url 或 text 和上游 response。生成工具返回 taskId 但 waitMs=0 时，用它继续等待或恢复查询。',
      parameters: {
        kind: { type: 'string', required: true, enum: ['image', 'image-edit', 'video', 'transcription'], description: '任务类型：image=文生图，image-edit=图片编辑/重绘，video=视频，transcription=异步转写' },
        taskId: { type: 'string', required: true, description: '生成接口返回的 taskId' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const kind = strOf(args.kind)
        if (kind !== 'image' && kind !== 'image-edit' && kind !== 'video' && kind !== 'transcription') throw new Error('kind 必须是 image、image-edit、video 或 transcription')
        const taskId = strOf(args.taskId).trim()
        if (!taskId) throw new Error('请提供 taskId')
        // 官方文档：查询生成任务 GET /v1/images/generations/{id}，查询编辑任务 GET /v1/images/edits/{id}，
        // 查询视频 GET /v1/videos/{id}，异步转写 GET /v1/audio/transcriptions/{id}（https://app.aipdd.work/docs/）。
        const basePath = kind === 'video'
          ? AIPDD_ENDPOINTS.videos
          : kind === 'image-edit'
            ? AIPDD_ENDPOINTS.imageEdits
            : kind === 'transcription'
              ? AIPDD_ENDPOINTS.transcriptions
              : AIPDD_ENDPOINTS.images
        const body = await apiJson(ctx, `${basePath}/${encodeURIComponent(taskId)}`, { method: 'GET', signal: exec.signal, timeoutMs: 45_000 })
        const url = extractUrl(body)
        const record = object(body)
        const transcript = strOf(record.text || record.transcript).trim()
        const status = taskStatusOf(body) || (url === undefined && !transcript ? 'processing' : 'completed')
        return json({
          kind,
          taskId,
          status,
          ...(url === undefined ? {} : { url }),
          ...(transcript ? { text: transcript } : {}),
          ...(errorOfTask(body) ? { error: errorOfTask(body) } : {}),
          response: body,
        })
      },
    }),
  ]
}
