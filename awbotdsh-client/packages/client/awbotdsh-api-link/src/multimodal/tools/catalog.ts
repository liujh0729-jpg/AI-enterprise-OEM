import { VOLC_MEDIA_CATALOG, type VolcMediaEndpoint } from '../volc/catalog.js'
import { mediaUrlOfVolc, pollVolcTask, statusOfVolc, taskIdOfVolc, uploadVolcMedia, volcJson } from '../volc/engine.js'
import { json, numberOr, object, output, tool, waitOf } from '../toolkit.js'
import { strOf } from '../toolkit.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'


interface NamedEndpoint {
  readonly tool: string
  readonly slug: string
  readonly description: string
  readonly useWhen: string
}

const NAMED_ENDPOINTS: readonly NamedEndpoint[] = [
  { tool: 'volc_erase_subtitle_pro', slug: 'erase-video-subtitle-pro', description: '精细化字幕擦除：高质量无痕擦除视频字幕。', useWhen: '成片需要干净交付、字幕区域复杂或背景运动明显时优先用专业版。' },
  { tool: 'volc_erase_subtitle', slug: 'erase-video-subtitle', description: '标准版字幕擦除：快速移除视频字幕。', useWhen: '只需快速去掉硬字幕、可接受轻微痕迹或用于预览时使用。' },
  { tool: 'volc_video_ocr_subtitle', slug: 'submit-video-recognition-subtitle-ocrtask-api', description: '视频 OCR 识别字幕，输出字幕时间轴。', useWhen: '需要提取画面里的硬字幕文本和时间轴，而不是擦除字幕时使用。' },
  { tool: 'volc_segment_scenes', slug: 'segment-scenes', description: '场景切分：按镜头变化切分视频。', useWhen: '需要按镜头/场景边界切条，或为后续切片、高光、混剪定位时间点时使用。' },
  { tool: 'volc_semantic_segment', slug: 'semantic-segment', description: '智能语义切片基础版。', useWhen: '按语义主题切分长视频、成本优先时使用。' },
  { tool: 'volc_semantic_segment_pro', slug: 'semantic-segment-pro', description: '智能语义切片专业版。', useWhen: '语义边界要求更准，或基础版结果不理想时使用。' },
  { tool: 'volc_highlights_microdrama', slug: 'generate-highlights-microdrama', description: '高光智剪（影视）。', useWhen: '影视素材要自动找冲突、反转、爽点并剪成高光片段时使用。' },
  { tool: 'volc_highlights_movie', slug: 'generate-highlights-movie', description: '高光智剪（影视拆条）。', useWhen: '电影/电视剧要拆条、找名场面或生成短视频物料时使用。' },
  { tool: 'volc_matte_greenscreen', slug: 'matte-greenscreen-video', description: '视频绿幕抠图。', useWhen: '素材是绿幕/蓝幕，需要输出带透明通道的主体时使用。' },
  { tool: 'volc_matte_portrait', slug: 'matte-portrait-video', description: '视频人像抠图。', useWhen: '需要从实景视频中分离人物，做背景替换或人像合成时使用。' },
  { tool: 'volc_analyze_storyline', slug: 'analyze-video-storyline', description: '剧情故事线分析。', useWhen: '需要理解剧情结构、人物关系、事件顺序，为解说或二创提供结构化信息时使用。' },
  { tool: 'volc_drama_script', slug: 'drama-script', description: '剧本还原。', useWhen: '需要把成片还原成带场景、台词、动作的剧本时使用。' },
  { tool: 'volc_drama_recap', slug: 'drama-recap', description: '解说视频生成。', useWhen: '需要把长剧集自动生成横版解说视频时使用。' },
  { tool: 'volc_drama_recap_vertical', slug: 'drama-recap-vertical', description: '解说视频生成（影视行业模型）。', useWhen: '需要竖版影视解说、投流素材或影视行业专用模板时使用。' },
  { tool: 'volc_martencode_video', slug: 'martencode-video', description: '极智超清视频增强。', useWhen: '老片、低清、压缩严重的视频需要极智超清修复时使用。' },
  { tool: 'volc_lip_sync', slug: 'lip-sync', description: '视频口型对齐。', useWhen: '换配音、翻译配音或改台词后，需要让人物口型与新音频对齐时使用。' },
  { tool: 'volc_deep_motion_capture', slug: 'submit-deep-motion-capture-task-api', description: '深度动作捕捉。', useWhen: '需要从视频提取人体/手势动作数据，驱动数字人或动画时使用。' },
  { tool: 'volc_smart_erase', slug: 'submit-smart-erase-task-api', description: '智能擦除（自动/手动）。', useWhen: '要去掉画面中的物体、路人、台标、贴纸或指定区域时使用。' },
]

const CATEGORY_LABELS: Record<string, string> = {
  video: '视频基础处理',
  editing: '视频剪辑与合成',
  enhancement: '画质增强与转码',
  cleanup: '擦除、抠图与去背景',
  watermark: '水印添加与提取',
  image: '图像处理',
  audio: '音频与语音',
  understanding: '理解、识别与质检',
  story: '剧情、高光与解说',
  generation: '生成式媒体',
  metadata: '元数据标识',
}

const NAMED_BY_SLUG = new Map(NAMED_ENDPOINTS.map(item => [item.slug, item.tool]))

function endpointOf(slug: string): VolcMediaEndpoint {
  const entry = VOLC_MEDIA_CATALOG.find(item => item.slug === slug)
  if (entry === undefined) throw new Error(`未知的 MediaKit 端点：${slug}；先用 volc_mediakit_catalog 查询`)
  return entry
}

/** Infer which generic media argument an Agent should pass for one endpoint. */
function mediaArgOf(entry: VolcMediaEndpoint): string {
  const text = `${entry.slug} ${entry.title}`
  if (/音视频|audio-video|mux-audio-video/.test(text)) return 'video + audio'
  if (/音频|语音|audio|speech|voice/.test(text) && !/视频|video/.test(text)) return 'audio'
  if (/图像|图片|image|photo/.test(text) && !/视频|video/.test(text)) return 'image'
  return 'video'
}

async function callEndpoint(
  ctx: Context,
  entry: VolcMediaEndpoint,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = { ...object(args.options) }
  const mediaFields = [
    ['video', 'video_url'],
    ['audio', 'audio_url'],
    ['image', 'image_url'],
  ] as const
  for (const [arg, field] of mediaFields) {
    const value = strOf(args[arg]).trim()
    if (!value || Object.hasOwn(body, field)) continue
    const prepared = await uploadVolcMedia(ctx, value, signal)
    body[field] = prepared.mediaUrl
  }
  const result = await volcJson(ctx, entry.path, { json: body, signal, timeoutMs: 180_000 })
  const taskId = taskIdOfVolc(result) ?? ''
  const response: Record<string, unknown> = {
    endpoint: entry.slug,
    title: entry.title,
    requestId: strOf(result.request_id),
    ...(taskId ? { taskId, status: statusOfVolc(result) || 'submitted' } : { response: result }),
  }
  const direct = mediaUrlOfVolc(result)
  if (direct !== undefined) response.mediaUrl = direct
  if (!taskId) return response
  const waitMs = waitOf(args.waitMs, 0)
  if (waitMs <= 0) return response
  const polled = await pollVolcTask(ctx, taskId, signal, waitMs)
  return {
    ...response,
    status: polled.status,
    ...(polled.mediaUrl === undefined ? {} : { mediaUrl: polled.mediaUrl }),
    response: polled.response,
  }
}

export function catalogTools(ctx: Context): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    tool({
      name: 'volc_mediakit_catalog',
      description: 'AI MediaKit 全量 98 个媒体处理端点目录，供 Agent 先检索再调用。每个条目含中文功能摘要、分类、请求路径、官方文档、推荐媒体参数和可直接调用的命名工具。先用关键词搜“字幕/擦除/抠图/切片/高光/转码/图像/音频/理解”，不要凭猜测拼端点。',
      parameters: {
        query: { type: 'string', description: '关键词，匹配 slug、中文标题、官方摘要、分类与路径；留空返回分类统计和首批条目' },
        category: { type: 'string', description: '按分类过滤：video/editing/enhancement/cleanup/watermark/image/audio/understanding/story/generation/metadata' },
        limit: { type: 'number', description: '最多返回条数，默认 30，最大 98' },
      },
      output,
      execute(args: Record<string, unknown>): Promise<string> {
        const query = strOf(args.query).trim().toLowerCase()
        const category = strOf(args.category).trim().toLowerCase()
        const limit = Math.max(1, Math.min(98, Math.round(numberOr(args.limit, 30))))
        const counts = VOLC_MEDIA_CATALOG.reduce<Record<string, number>>((result, entry) => {
          result[entry.category] = (result[entry.category] ?? 0) + 1
          return result
        }, {})
        const categories = Object.entries(counts).map(([id, count]) => ({ id, label: CATEGORY_LABELS[id] ?? id, count }))
        const matched = VOLC_MEDIA_CATALOG
          .filter(entry => !category || entry.category === category)
          .filter((entry) => {
            if (!query) return true
            const haystack = `${entry.slug} ${entry.title} ${entry.summary} ${entry.path} ${entry.category} ${CATEGORY_LABELS[entry.category] ?? ''}`.toLowerCase()
            return haystack.includes(query)
          })
          .slice(0, limit)
          .map(entry => ({
            ...entry,
            categoryLabel: CATEGORY_LABELS[entry.category] ?? entry.category,
            mediaArg: mediaArgOf(entry),
            namedTool: NAMED_BY_SLUG.get(entry.slug) ?? null,
            callWith: NAMED_BY_SLUG.get(entry.slug) ?? 'volc_mediakit_call',
          }))
        return Promise.resolve(json({
          total: VOLC_MEDIA_CATALOG.length,
          returned: matched.length,
          categories,
          guide: '命名工具直接传 video/audio/image；其余端点用 volc_mediakit_call 并传 endpoint=slug。端点特有的业务字段放 options，字段名与官方文档一致。',
          endpoints: matched,
        }))
      },
    }),
    tool({
      name: 'volc_mediakit_call',
      description: '通用 AI MediaKit 媒体处理调用器：按目录 slug 提交任意端点（擦字幕、抠图、切片、高光、混剪、转码、图像编辑、音频处理、理解识别等），自动上传本机视频/音频/图片并返回 taskId。先用 volc_mediakit_catalog 拿到 slug、摘要和文档，再把端点专有字段放进 options；异步任务可用 volc_mediakit_task 查询、volc_mediakit_cancel 取消。',
      parameters: {
        endpoint: { type: 'string', required: true, description: '目录中的 slug，例如 erase-video-subtitle-pro、matte-portrait-video、transcode-video' },
        video: { type: 'string', description: '本机视频绝对路径，或 http(s)/mediakit://、vod://、tos:// 地址；自动写入 video_url' },
        audio: { type: 'string', description: '本机音频绝对路径或 URL；自动写入 audio_url' },
        image: { type: 'string', description: '本机图片绝对路径或 URL；自动写入 image_url' },
        options: { type: 'object', additionalProperties: true, description: '端点文档中的业务字段原样透传，例如模型、时间范围、输出规格、水印参数' },
        waitMs: { type: 'number', description: '异步任务轮询等待毫秒，默认 0 只提交；传 600000 表示最多等 10 分钟' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const entry = endpointOf(strOf(args.endpoint).trim())
        return json(await callEndpoint(ctx, entry, args, exec.signal))
      },
    }),
  ]

  for (const named of NAMED_ENDPOINTS) {
    const entry = endpointOf(named.slug)
    tools.push(tool({
      name: named.tool,
      description: `${named.description} 适用：${named.useWhen} 输入本机视频/音频/图片或公网 URL，自动上传；输出异步 taskId，waitMs>0 时自动轮询并给出 mediaUrl。端点 ${entry.path}，官方文档 ${entry.docUrl}。`,
      parameters: {
        video: { type: 'string', required: true, description: '本机视频绝对路径，或 http(s)/mediakit://、vod://、tos:// 地址' },
        audio: { type: 'string', description: '需要音频输入的端点可传本机音频或 URL' },
        image: { type: 'string', description: '需要图片输入的端点可传本机图片或 URL' },
        options: { type: 'object', additionalProperties: true, description: '端点文档中的其余字段，例如模型、时间范围、输出参数' },
        waitMs: { type: 'number', description: '轮询等待毫秒，默认 0 只提交' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        return json(await callEndpoint(ctx, entry, args, exec.signal))
      },
    }))
  }
  return tools
}
