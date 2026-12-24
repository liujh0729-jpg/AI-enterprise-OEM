import { VOLC_MEDIA_CATALOG } from '../volc/catalog.js'
import { VOLC_ENDPOINTS, hasVolcKey, mediaUrlOfVolc, pollVolcTask, queryVolcTask, statusOfVolc, taskIdOfVolc, textOfVolc, uploadVolcVideo, volcBaseUrl, volcJson } from '../volc/engine.js'
import { json, numberOr, object, output, tool, waitOf } from '../toolkit.js'
import { strOf } from '../toolkit.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'


function optionalString(value: unknown): string | undefined {
  const text = strOf(value).trim()
  return text || undefined
}

function optionalInt(value: unknown): number | undefined {
  return value === undefined ? undefined : Math.round(numberOr(value, 0))
}

function boundedInt(value: unknown, minimum: number, maximum: number): number | undefined {
  const parsed = optionalInt(value)
  return parsed === undefined ? undefined : Math.min(maximum, Math.max(minimum, parsed))
}

function bodyWithVideo(videoUrl: string, entries: ReadonlyArray<[string, unknown]>): Record<string, unknown> {
  const body: Record<string, unknown> = { video_url: videoUrl }
  for (const [key, value] of entries) {
    if (value !== undefined && value !== '') body[key] = value
  }
  return body
}

function submitSummary(result: Record<string, unknown>, prepared: { videoUrl: string; uploaded: boolean }): Record<string, unknown> {
  return {
    taskId: taskIdOfVolc(result) ?? '',
    requestId: strOf(result.request_id),
    status: 'submitted',
    videoUrl: prepared.videoUrl,
    uploaded: prepared.uploaded,
  }
}

export function enhancementTools(ctx: Context): ToolDefinition[] {
  return [
    tool({
      name: 'volc_mediakit_capabilities',
      description: '查看火山 AI MediaKit 是否已配置、画质增强各版本差异、任务/上传端点与全量媒体编辑目录规模。做媒体处理前先调用它确认凭据是否可用（「设置 → 模型 → 第三方模型提供商」里的「火山引擎 AI MediaKit」，或旧环境变量 VOLCENGINE_MEDIAKIT_API_KEY / VOLCENGINE_API_KEY），再用 volc_mediakit_catalog 选具体能力。',
      parameters: {},
      output,
      async execute() {
        const base = volcBaseUrl()
        const categories = VOLC_MEDIA_CATALOG.reduce<Record<string, number>>((result, entry) => {
          result[entry.category] = (result[entry.category] ?? 0) + 1
          return result
        }, {})
        return json({
          configured: await hasVolcKey(ctx),
          baseUrl: base,
          endpoints: {
            enhanceVideo: `${base}${VOLC_ENDPOINTS.enhanceVideo}`,
            enhanceVideoGenerative: `${base}${VOLC_ENDPOINTS.enhanceVideoGenerative}`,
            task: `${base}${VOLC_ENDPOINTS.tasks}/{task_id}`,
            upload: `${base}${VOLC_ENDPOINTS.uploadRequest}`,
            maasProxy: `${base}${VOLC_ENDPOINTS.maasProxy}`,
          },
          credentials: ['VOLCENGINE_MEDIAKIT_API_KEY', 'VOLCENGINE_API_KEY'],
          catalog: { total: VOLC_MEDIA_CATALOG.length, categories },
          versions: {
            standard: '10+ 增强算法，速度快，适合分发平台与日常修复',
            professional: '30+ 深度 AI 增强算法，适合影视级制作、老片修复与高规格输出',
            generative: 'Diffusion 大模型增强与细节补全，输入最高 1080p，适合压缩严重或细节丢失的素材',
          },
        })
      },
    }),
    tool({
      name: 'volc_mediakit_upload',
      description: '仅上传不分发处理：把本机视频上传到火山 AI MediaKit，返回 mediakit:// 引用，供多个任务复用。一般不需要单独调用；volc_video_enhance、volc_video_enhance_generative、volc_mediakit_call 和命名媒体工具都会自动上传本机文件。',
      parameters: {
        video: { type: 'string', required: true, description: '本机视频绝对路径' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const prepared = await uploadVolcVideo(ctx, strOf(args.video), exec.signal)
        return json({ videoUrl: prepared.videoUrl, fileId: prepared.fileId, bytes: prepared.bytes })
      },
    }),
    tool({
      name: 'volc_video_enhance',
      description: '画质增强标准版/专业版：修复清晰度、降噪、去压缩块、提升色彩与细节，可指定分辨率、码率、帧率、编码和输出位置。适合老片修复、UGC 提质、影视交付；要求生成式补细节时改用 volc_video_enhance_generative。支持本机视频或 URL，返回可查询的 taskId。',
      parameters: {
        video: { type: 'string', required: true, description: '本机绝对路径，或 http(s)/mediakit://、vod://、tos:// 地址' },
        toolVersion: { type: 'string', enum: ['standard', 'professional'], description: '标准版或专业版，默认 standard' },
        scene: { type: 'string', enum: ['common', 'ugc', 'short_series', 'aigc', 'old_film'], description: '增强场景' },
        enhanceStyle: { type: 'string', description: '增强风格；标准版 balanced/clear，专业版再加 natural/soft/hd' },
        colorStyle: { type: 'string', enum: ['original', 'natural', 'vivid'], description: '色彩风格，仅专业版' },
        skinSmoothing: { type: 'number', description: '皮肤平滑 0-100，仅专业版' },
        faceSharpness: { type: 'number', description: '面部清晰 0-100，仅专业版' },
        glareSuppression: { type: 'string', enum: ['close', 'generic', 'face_safe'], description: '眩光抑制，仅专业版' },
        resolution: { type: 'string', enum: ['240p', '360p', '480p', '540p', '720p', '1080p', '2k', '4k', '6k', '8k'], description: '目标分辨率档位' },
        resolutionLimit: { type: 'number', description: '目标短边像素 128-4320，与 resolution 互斥' },
        bitrateLevel: { type: 'string', enum: ['low', 'medium', 'high'], description: '码率档位' },
        bitrate: { type: 'number', description: '目标码率 kbps 10-150000' },
        fps: { type: 'number', description: '目标帧率 15-120' },
        bitDepth: { type: 'number', enum: [8, 10, 12, 16], description: '色深，仅专业版' },
        codec: { type: 'string', enum: ['h264', 'h265', 'prores', 'ffv1', 'exr'], description: '编码格式，仅专业版' },
        pixFmt: { type: 'string', enum: ['gbrp16le'], description: '无损像素格式，仅专业版' },
        dynamicRange: { type: 'string', enum: ['sdr', 'hdr'], description: '动态范围，仅专业版' },
        mediaOutputDestination: { type: 'string', description: 'vod://空间名 或 tos://桶名；省略返回 24 小时临时链接' },
        clientToken: { type: 'string', description: '幂等 token，最多 64 个 ASCII 字符' },
        waitMs: { type: 'number', description: '轮询等待毫秒，默认 0 只提交；最大建议 600000' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const resolution = optionalString(args.resolution)
        const resolutionLimit = boundedInt(args.resolutionLimit, 128, 4320)
        if (resolution !== undefined && resolutionLimit !== undefined) throw new Error('resolution 与 resolutionLimit 不能同时设置')
        const clientToken = optionalString(args.clientToken)
        if (clientToken !== undefined && clientToken.length > 64) throw new Error('clientToken 不能超过 64 个 ASCII 字符')
        const prepared = await uploadVolcVideo(ctx, strOf(args.video), exec.signal)
        const body = bodyWithVideo(prepared.videoUrl, [
          ['tool_version', optionalString(args.toolVersion)],
          ['scene', optionalString(args.scene)],
          ['enhance_style', optionalString(args.enhanceStyle)],
          ['color_style', optionalString(args.colorStyle)],
          ['skin_smoothing', boundedInt(args.skinSmoothing, 0, 100)],
          ['face_sharpness', boundedInt(args.faceSharpness, 0, 100)],
          ['glare_suppression', optionalString(args.glareSuppression)],
          ['resolution', resolution],
          ['resolution_limit', resolutionLimit],
          ['bitrate_level', optionalString(args.bitrateLevel)],
          ['bitrate', boundedInt(args.bitrate, 10, 150000)],
          ['fps', args.fps === undefined ? undefined : Math.min(120, Math.max(15, numberOr(args.fps, 30)))],
          ['bit_depth', args.bitDepth === undefined ? undefined : optionalInt(args.bitDepth)],
          ['codec', optionalString(args.codec)],
          ['pix_fmt', optionalString(args.pixFmt)],
          ['dynamic_range', optionalString(args.dynamicRange)],
          ['media_output_destination', optionalString(args.mediaOutputDestination)],
          ['client_token', clientToken],
        ])
        const result = await volcJson(ctx, VOLC_ENDPOINTS.enhanceVideo, { json: body, signal: exec.signal, timeoutMs: 120_000 })
        const summary = submitSummary(result, prepared)
        const waitMs = waitOf(args.waitMs, 0)
        if (waitMs <= 0) return json(summary)
        const taskId = taskIdOfVolc(result)
        if (!taskId) throw new Error('MediaKit 没有返回 task_id')
        const polled = await pollVolcTask(ctx, taskId, exec.signal, waitMs)
        return json({
          ...summary,
          status: polled.status,
          ...(polled.videoUrl === undefined ? {} : { outputUrl: polled.videoUrl }),
          response: polled.response,
        })
      },
    }),
    tool({
      name: 'volc_video_enhance_generative',
      description: '生成式画质增强（Diffusion 大模型版）：在修复压缩、噪点、老化像素的同时生成补全纹理细节，输入最高 1080p，输出 720p/1080p/2k/4k。适合低清素材重建、面部与纹理细节补全；只做稳健修复、不想引入生成细节时改用 volc_video_enhance。',
      parameters: {
        video: { type: 'string', required: true, description: '本机绝对路径，或 http(s)/mediakit://、vod://、tos:// 地址' },
        resolution: { type: 'string', enum: ['720p', '1080p', '2k', '4k'], description: '输出分辨率，默认 720p' },
        bitrateLevel: { type: 'string', enum: ['low', 'medium', 'high'], description: '码率档位' },
        bitrate: { type: 'number', description: '目标码率 kbps 10-150000' },
        fps: { type: 'number', description: '目标帧率 15-120' },
        mediaOutputDestination: { type: 'string', description: 'vod://空间名 或 tos://桶名' },
        clientToken: { type: 'string', description: '幂等 token，最多 64 个 ASCII 字符' },
        waitMs: { type: 'number', description: '轮询等待毫秒，默认 0 只提交' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const clientToken = optionalString(args.clientToken)
        if (clientToken !== undefined && clientToken.length > 64) throw new Error('clientToken 不能超过 64 个 ASCII 字符')
        const prepared = await uploadVolcVideo(ctx, strOf(args.video), exec.signal)
        const body = bodyWithVideo(prepared.videoUrl, [
          ['resolution', optionalString(args.resolution)],
          ['bitrate_level', optionalString(args.bitrateLevel)],
          ['bitrate', boundedInt(args.bitrate, 10, 150000)],
          ['fps', args.fps === undefined ? undefined : Math.min(120, Math.max(15, numberOr(args.fps, 30)))],
          ['media_output_destination', optionalString(args.mediaOutputDestination)],
          ['client_token', clientToken],
        ])
        const result = await volcJson(ctx, VOLC_ENDPOINTS.enhanceVideoGenerative, { json: body, signal: exec.signal, timeoutMs: 120_000 })
        const summary = submitSummary(result, prepared)
        const waitMs = waitOf(args.waitMs, 0)
        if (waitMs <= 0) return json(summary)
        const taskId = taskIdOfVolc(result)
        if (!taskId) throw new Error('MediaKit 没有返回 task_id')
        const polled = await pollVolcTask(ctx, taskId, exec.signal, waitMs)
        return json({
          ...summary,
          status: polled.status,
          ...(polled.videoUrl === undefined ? {} : { outputUrl: polled.videoUrl }),
          response: polled.response,
        })
      },
    }),
    tool({
      name: 'volc_mediakit_cancel',
      description: '终止一个仍在排队或处理中的火山 AI MediaKit 异步任务。用户撤回、换参数重提或任务卡住时使用；已完成的任务不能撤销。',
      parameters: {
        taskId: { type: 'string', required: true, description: '要取消的 task_id' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const taskId = strOf(args.taskId).trim()
        if (!taskId) throw new Error('请提供 taskId')
        const result = await volcJson(ctx, VOLC_ENDPOINTS.cancel, { json: { task_id: taskId }, signal: exec.signal, timeoutMs: 45_000 })
        return json({ taskId, response: result })
      },
    }),
    tool({
      name: 'volc_mediakit_task',
      description: '查询火山 AI MediaKit 任意异步任务的状态、结果与产物地址；返回 mediaUrl/videoUrl、识别文本或结构化结果。命名工具与 volc_mediakit_call 提交后都可继续用它轮询。',
      parameters: {
        taskId: { type: 'string', required: true, description: '提交任务返回的 task_id' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const taskId = strOf(args.taskId).trim()
        if (!taskId) throw new Error('请提供 taskId')
        const response = await queryVolcTask(ctx, taskId, exec.signal)
        const status = statusOfVolc(response)
        const mediaUrl = mediaUrlOfVolc(response)
        const text = textOfVolc(response)
        return json({
          taskId,
          status,
          ...(mediaUrl === undefined ? {} : { videoUrl: mediaUrl, mediaUrl }),
          ...(text === undefined ? {} : { text }),
          result: object(response.result),
          response,
        })
      },
    }),
  ]
}
