import {
  ARK_DEFAULT_BASE_URL,
  ARK_ENDPOINTS,
  ARK_KEY_REFS,
  arkBaseUrl,
  arkImageResults,
  arkJson,
  arkTaskStatus,
  arkVideoUrl,
  hasArkKey,
  pollArkVideo,
  queryArkVideoTask,
} from '../volc/ark.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { array, json, output, tool, waitOf, object } from '../toolkit.js'
import { strOf } from '../toolkit.js'


const SEEDANCE_MODEL = 'doubao-seedance-2-5-260628'
const SEEDREAM_MODEL = 'doubao-seedream-5-0-pro-260628'

function arkReference(value: unknown, label: string): string {
  const text = strOf(value).trim()
  if (!text) return ''
  if (!/^(?:https?|asset):\/\//i.test(text)) {
    throw new Error(`${label}必须是公网 http(s) URL 或 asset:// 素材地址；方舟直连不接受本机路径`)
  }
  return text
}

function contentOf(args: Record<string, unknown>): Array<Record<string, unknown>> {
  const content = array(args.content).map(entry => object(entry))
  if (content.length > 0) return content
  const prompt = strOf(args.prompt).trim()
  if (prompt) content.push({ type: 'text', text: prompt })
  const imageRole = strOf(args.imageRole).trim()
  const first = arkReference(args.imageUrl, '参考图')
  if (first) content.push({ type: 'image_url', image_url: { url: first }, ...(imageRole ? { role: imageRole } : {}) })
  for (const item of array(args.images).slice(0, 30)) {
    const url = arkReference(item, '参考图')
    if (url) content.push({ type: 'image_url', image_url: { url }, ...(imageRole ? { role: imageRole } : {}) })
  }
  for (const item of array(args.videos).slice(0, 10)) {
    const url = arkReference(item, '参考视频')
    if (url) content.push({ type: 'video_url', video_url: { url }, role: 'reference_video' })
  }
  for (const item of array(args.audios).slice(0, 10)) {
    const url = arkReference(item, '参考音频')
    if (url) content.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' })
  }
  return content
}

function withCommon(params: Record<string, unknown>, args: Record<string, unknown>): Record<string, unknown> {
  return {
    ...object(args.options),
    ...params,
    ...(args.duration === undefined ? {} : { duration: args.duration }),
    ...(args.ratio === undefined ? {} : { ratio: strOf(args.ratio) }),
    ...(args.resolution === undefined ? {} : { resolution: strOf(args.resolution) }),
    ...(args.generateAudio === undefined ? {} : { generate_audio: args.generateAudio === true }),
    ...(args.seed === undefined ? {} : { seed: args.seed }),
    ...(args.watermark === undefined ? {} : { watermark: args.watermark === true }),
    ...(args.returnLastFrame === undefined ? {} : { return_last_frame: args.returnLastFrame === true }),
    ...(args.taskType === undefined ? {} : { omni_reference_task_type: strOf(args.taskType) }),
  }
}

export function arkTools(ctx: Context): ToolDefinition[] {
  return [
    tool({
      name: 'volc_ark_capabilities',
      description: '查看火山方舟 ARK 是否已配置，以及 Seedance 视频生成、Seedream 图片生成、任务查询端点与默认模型。方舟能力只认 ARK_API_KEY / VOLCENGINE_ARK_API_KEY，与 MediaKit Key 不通用；生成前先调用它确认。',
      parameters: {},
      output,
      async execute() {
        const base = arkBaseUrl()
        return json({
          configured: await hasArkKey(ctx),
          baseUrl: base,
          defaultBaseUrl: ARK_DEFAULT_BASE_URL,
          credentials: ARK_KEY_REFS,
          endpoints: {
            seedance: `${base}${ARK_ENDPOINTS.videoTasks}`,
            seedanceTask: `${base}${ARK_ENDPOINTS.videoTasks}/{id}`,
            seedream: `${base}${ARK_ENDPOINTS.images}`,
          },
          models: { seedance: SEEDANCE_MODEL, seedream: SEEDREAM_MODEL },
        })
      },
    }),
    tool({
      name: 'volc_seedance_generate',
      description: '火山方舟 Doubao-Seedance 视频生成，POST /contents/generations/tasks：支持文生视频、首帧/尾帧、多参考图（最多 30）、参考视频（10）、参考音频（10）、编辑和延长；可选 duration、ratio、resolution、generateAudio、seed、watermark、returnLastFrame、taskType(auto/reference/edit/extend)。参考素材必须是公网 http(s) 或 asset://，不接受本机路径；返回 taskId，可用 volc_ark_video_task 查询。',
      parameters: {
        prompt: { type: 'string', description: '视频提示词' },
        imageUrl: { type: 'string', description: '参考图公网 URL 或 asset:// 地址' },
        images: { type: 'array', items: { type: 'string' }, description: '多张参考图 URL，最多 30 张' },
        videos: { type: 'array', items: { type: 'string' }, description: '参考视频 URL，最多 10 个' },
        audios: { type: 'array', items: { type: 'string' }, description: '参考音频 URL，最多 10 段' },
        imageRole: { type: 'string', description: '参考图角色，例如 first_frame、last_frame' },
        content: { type: 'array', items: { type: 'object', additionalProperties: true }, description: '直接传方舟 content 数组，优先于 prompt/images/videos/audios' },
        model: { type: 'string', description: `模型或推理接入点 ID，默认 ${SEEDANCE_MODEL}` },
        duration: { type: 'number', description: '时长秒；编辑任务用 -1' },
        ratio: { type: 'string', description: '画幅，如 16:9、9:16、adaptive' },
        resolution: { type: 'string', description: '分辨率，如 720p、1080p' },
        generateAudio: { type: 'boolean', description: '是否生成同步音频' },
        seed: { type: 'number', description: '随机种子 -1 到 2147483647' },
        watermark: { type: 'boolean', description: '是否添加 AI 生成水印' },
        returnLastFrame: { type: 'boolean', description: '是否返回尾帧图像' },
        taskType: { type: 'string', enum: ['auto', 'reference', 'edit', 'extend'], description: 'Seedance 2.5 任务类型' },
        options: { type: 'object', additionalProperties: true, description: '方舟视频生成接口的其余字段' },
        waitMs: { type: 'number', description: '轮询等待毫秒，默认 0 只提交' },
      },
      output,
      async execute(args, exec) {
        if (!(await hasArkKey(ctx))) throw new Error('尚未配置 ARK_API_KEY（或 VOLCENGINE_ARK_API_KEY）')
        const content = contentOf(args)
        if (content.length === 0) throw new Error('请提供 prompt、参考素材或 content')
        const result = await arkJson(ctx, ARK_ENDPOINTS.videoTasks, {
          json: withCommon({ model: args.model || SEEDANCE_MODEL, content }, args),
          signal: exec.signal,
          timeoutMs: 120_000,
        })
        const taskId = strOf(result.id || result.task_id).trim()
        if (!taskId) return json({ response: result })
        const response: Record<string, unknown> = { taskId, status: arkTaskStatus(result) || 'queued' }
        const direct = arkVideoUrl(result)
        if (direct !== undefined) response.videoUrl = direct
        const waitMs = waitOf(args.waitMs, 0)
        if (waitMs <= 0) return json(response)
        const polled = await pollArkVideo(ctx, taskId, exec.signal, waitMs)
        return json({
          ...response,
          status: polled.status,
          ...(polled.videoUrl === undefined ? {} : { videoUrl: polled.videoUrl }),
          response: polled.response,
        })
      },
    }),
    tool({
      name: 'volc_seedream_generate',
      description: '火山方舟 Doubao-Seedream 图片生成，POST /images/generations：prompt 必填，可传公网参考图做人像/风格/商品参考，支持 size、responseFormat(url/b64_json)、watermark 和官方扩展字段。适合高质感海报、电商图和参考图生成；参考图不接受本机路径。',
      parameters: {
        prompt: { type: 'string', required: true, description: '图片提示词' },
        image: { type: 'string', description: '参考图公网 URL 或 asset:// 地址，用于图生图' },
        model: { type: 'string', description: `模型或推理接入点 ID，默认 ${SEEDREAM_MODEL}` },
        size: { type: 'string', description: '输出尺寸，如 1024x1024' },
        responseFormat: { type: 'string', enum: ['url', 'b64_json'], description: '返回 URL 或 base64' },
        watermark: { type: 'boolean', description: '是否添加水印' },
        options: { type: 'object', additionalProperties: true, description: '方舟图片生成接口的其余字段' },
      },
      output,
      async execute(args, exec) {
        if (!(await hasArkKey(ctx))) throw new Error('尚未配置 ARK_API_KEY（或 VOLCENGINE_ARK_API_KEY）')
        const prompt = strOf(args.prompt).trim()
        if (!prompt) throw new Error('请提供 prompt')
        const image = arkReference(args.image, '参考图')
        const result = await arkJson(ctx, ARK_ENDPOINTS.images, {
          json: {
            ...object(args.options),
            model: args.model || SEEDREAM_MODEL,
            prompt,
            ...(image ? { image } : {}),
            ...(args.size ? { size: args.size } : {}),
            ...(args.responseFormat ? { response_format: args.responseFormat } : {}),
            ...(args.watermark === undefined ? {} : { watermark: args.watermark }),
          },
          signal: exec.signal,
          timeoutMs: 180_000,
        })
        return json({ model: args.model || SEEDREAM_MODEL, images: await arkImageResults(result), response: result })
      },
    }),
    tool({
      name: 'volc_ark_video_task',
      description: '查询火山方舟 Seedance 视频任务，GET /contents/generations/tasks/{id}：返回 status、videoUrl 和原始 response。volc_seedance_generate 返回 taskId 而 waitMs=0 时用它继续等待或恢复查询。',
      parameters: {
        taskId: { type: 'string', required: true, description: '方舟视频任务 id，通常以 cgt- 开头' },
      },
      output,
      async execute(args, exec) {
        const taskId = strOf(args.taskId).trim()
        if (!taskId) throw new Error('请提供 taskId')
        const response = await queryArkVideoTask(ctx, taskId, exec.signal)
        const videoUrl = arkVideoUrl(response)
        return json({
          taskId,
          status: arkTaskStatus(response),
          ...(videoUrl === undefined ? {} : { videoUrl }),
          response,
        })
      },
    }),
  ]
}
