import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ParameterPropertySpec, ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { DramaService } from '../service.js'
import type { ToolField } from './fields.js'
import { EXECUTORS } from './registry.js'
import { TOOLS, type ToolKind } from './spec.js'

const output = {
  schema: { type: 'string' } as const,
  // 内容块的 type 必须是字面量，否则推断成 string 后不满足 ContentBlock。
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
} as const

/** `projectId` is the one parameter every toolbox tool requires. */
const projectParameter: ParameterPropertySpec = { type: 'string', description: '插件项目 id（必填）' }

function recordOf(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

/** 参数值是任意 JSON 值：只把字符串与数字当作文本，其余视为空。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

const DESCRIPTION: Record<ToolKind, string> = {
  'oral-script': '短视频口播稿：处境 + 素材 → 可直接念的逐字稿（含标题候选、净台词 txt）。',
  'article-video': '公众号文章：主题/素材 → Markdown → 公众号合规 HTML（span leaf），返回 HTML 与警告。',
  'channel-short-video': '渠道短视频：素材 → 渠道脚本 + 配音 + 竖屏成片 + 封面。',
  'media-copywrite': '音视频提取文案：链接/上传视频/上传音频 → ASR 文案 txt；可改写为自己的文案（语气/产品/提示词）。链接下载需要 yt-dlp。',
  'video-clone': '视频复刻：参考视频 → 关键帧拆镜 → 逐镜生成 → 拼接成片。',
  'video-mix': '混剪短视频：素材池 + 口播文案 → 配音/字幕/混剪成片。',
  'narration-smart-edit': '口播智能剪辑：静音剪、口误剪、字幕、B-roll、垫音与成片。',
  'video-idea': '一句话生成短视频：分段执行——先出分镜脚本，再出角色/场景图供修改，最后逐镜生成并拼接。',
  'voice-clone': '人声复刻：上传参考音频复刻声线，按行文本批量合成语音。',
  'video-dubbing': '视频配音：先提取原台词供确认；再用参考音频配音、替换整条音轨，可清除原字幕。',
  'lip-sync': '对口型视频：参考音频 + 底图/视频 → 对口型视频（附件自动上传平台数字资产）。',
  'replace-person': '替换视频人物：原视频 + 人物参考图 → 替换人物（附件自动上传平台数字资产）。',
  'replace-product': '替换视频产品：原视频 + 产品参考图 → 替换产品（附件自动上传平台数字资产）。',
  'video-watermark': '视频去水印：按归一化框选区域用 ffmpeg 本地擦除。',
  'image-generate': '文生图：提示词 → AIPDD 图像模型生成图片并保存到项目素材。',
  'image-edit': '图生图：1–4 张参考图 + 编辑提示词 → 改风格、换背景或局部修改。',
  'image-watermark': '图片去水印：批量图生图擦除水印、全部文字或图标。',
  'image-restore': '图片超清修复：低清图片 → 超清与细节修复（通用/纹理/人像侧重）。',
  'image-smart-erase': '图片智能全消：批量清理字幕、图标、角标、水印等叠加层，可限定范围。',
  'video-restore': '视频超清修复：批量放大到 720P/1080P/2K，本地重编码并可选降噪；已是高分辨率则跳过。',
  'dynamic-captions': '动态字幕：识别口播 → 生成带样式的字幕并烧录进视频，另存 SRT/ASS 供剪映使用。',
  'viral-template': '网感模板：给视频加开场钩子卡、进度条与结尾引导，可选强调色。',
  'video-smart-erase': '视频智能全消：逐帧擦除字幕、图标、角标、水印，可限定范围与抽帧间隔；较慢。',
  'video-subtitle-erase': '视频去字幕：框选字幕区域，本地 delogo 快速擦除并保留原音轨。',
  'video-reverse-script': '视频反推剧本：关键帧 → 视觉模型 → 分镜 txt。',
  'face-swap-live': '换脸直播控制：查看/启停本机换脸引擎、上传人脸、修改参数。',
  'motion-blockbuster': '动效大片：文本写 MG 页面 → 随包 Chromium 逐帧 → ffmpeg 成片。',
  'whiteboard-animation': '白板动画：口播文案 → 分镜线稿 → 逐幕揭示 + 配音成片。',
  'explainer-video': '科普讲解：参考资料 → 章节解说词 → 逐帧 MG + 配音成片。',
  'music-create': '音乐创作：一句话/歌词/纯音乐/翻唱/哼唱，经 DSH 算力网关生成。',
}

function parameterFor(field: ToolField): ParameterPropertySpec {
  const range = field.min === undefined && field.max === undefined
    ? ''
    : `（范围 ${field.min === undefined ? '' : String(field.min)}–${field.max === undefined ? '' : String(field.max)}）`
  // 不标注 base 的类型：ParameterPropertySpec 要求每个分支都带自己的 type，
  // 公共的 description 交由下面各 return 分支去匹配对应的 spec。
  const base = { description: range === '' ? field.label.zh : `${field.label.zh}${range}` }
  // The value-schema DSL accepts only type/enum/const on scalars; bounds stay in the description
  // and the executor clamps them.
  if (field.type === 'number') return { ...base, type: 'number' }
  if (field.type === 'switch') return { ...base, type: 'boolean' }
  if (field.type === 'select') return { ...base, type: 'string', enum: field.options?.map(option => option.value) ?? [] }
  if (field.type === 'upload') {
    return field.multiple
      ? { ...base, type: 'array', items: { type: 'string' }, description: `${field.label.zh}：本机文件绝对路径，可多个` }
      : { ...base, type: 'string', description: `${field.label.zh}：本机文件绝对路径` }
  }
  return { ...base, type: 'string' }
}

function toolName(kind: ToolKind): string {
  return `aipdd_drama_${kind.split('-').join('_')}`
}

function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

/** Native Agent tools: one per toolbox executor, sharing the page's DSH implementation. */
export function toolboxTools(service: DramaService): ToolDefinition[] {
  return TOOLS.flatMap((spec) => {
    const executor = EXECUTORS[spec.kind]
    if (executor === undefined) return []
    const parameters: Record<string, ParameterPropertySpec> = { projectId: projectParameter }
    for (const field of executor.fields) parameters[field.key] = parameterFor(field)
    return [defineTool({
      name: toolName(spec.kind),
      description: `${DESCRIPTION[spec.kind]}（原生实现；文本走 DSH 模型网关，媒体走 AIPDD/算力网关）。`,
      parameters,
      output,
      async execute(rawArgs: unknown, exec): Promise<string> {
        const args = recordOf(rawArgs)
        const projectId = asText(args.projectId).trim()
        if (!projectId) throw new Error('请提供 projectId')
        const input: Record<string, unknown> = {}
        for (const field of executor.fields) {
          const value = args[field.key]
          if (value === undefined || value === null || value === '') continue
          if (field.type !== 'upload') {
            input[field.key] = value
            continue
          }
          const paths = (Array.isArray(value) ? value : [value]).map(item => asText(item).trim()).filter(Boolean)
          const uploaded: Awaited<ReturnType<DramaService['toolboxImport']>>[] = []
          for (const path of paths) uploaded.push(await service.toolboxImport(projectId, path))
          if (field.multiple) input[field.key] = uploaded
          else if (uploaded[0] !== undefined) input[field.key] = uploaded[0]
        }
        return safeJson(await service.toolboxRunNow(projectId, spec.kind, input, exec.signal, exec.agent?.id))
      },
    })]
  })
}
