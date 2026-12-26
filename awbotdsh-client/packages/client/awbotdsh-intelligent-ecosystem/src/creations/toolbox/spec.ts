/**
 * 创作域·原生工具箱目录：工具种类、分组、字段与菜单。
 * 种类名对齐旧创作插件 `awbotdsh-media` 的 `ToolKind`；
 * `available` 由执行器是否已接入决定（`service.ts`）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/toolbox/spec
 */

/** 工具菜单分组。 */
export type ToolGroupId = 'text' | 'content-creation'

/** 工具需要的模型类别（仅用于目录展示与筛选）。 */
export type ToolModelKind = 'text' | 'image' | 'video' | 'audio' | 'music' | 'vision' | 'asr'

/** 工具接受的素材类型。 */
export type ToolAcceptKind = 'image' | 'video' | 'audio' | 'video-or-image' | 'audio-or-video'

/** 工具字段描述：界面按此渲染表单。 */
export interface ToolField {
  key: string
  label: string
  type: 'text' | 'textarea' | 'number' | 'select' | 'file'
  required?: boolean
  hint?: string
  options?: Array<{ value: string; label: string }>
}

/** 单个工具定义。 */
export interface ToolDef {
  kind: ToolKind
  title: string
  desc: string
  group?: ToolGroupId
  category?: 'image'
  accept: ToolAcceptKind | null
  modelKind?: ToolModelKind
  fields: readonly ToolField[]
}

/** 左侧菜单条目：独立工具或分组。 */
export type ToolNavEntry =
  | { type: 'tool'; kind: ToolKind; title: string }
  | { type: 'group'; id: ToolGroupId; title: string; members: readonly ToolKind[] }

/** 全部工具种类（与旧创作插件保持一致，执行器分批接入）。 */
export type ToolKind =
  | 'oral-script'
  | 'video-clone'
  | 'video-mix'
  | 'narration-smart-edit'
  | 'whiteboard-animation'
  | 'explainer-video'
  | 'article-video'
  | 'channel-short-video'
  | 'video-idea'
  | 'voice-clone'
  | 'video-dubbing'
  | 'music-create'
  | 'lip-sync'
  | 'replace-person'
  | 'replace-product'
  | 'video-watermark'
  | 'image-watermark'
  | 'media-copywrite'
  | 'video-reverse-script'
  | 'face-swap-live'
  | 'motion-blockbuster'
  | 'image-generate'
  | 'image-edit'
  | 'image-restore'
  | 'image-smart-erase'
  | 'image-layer-split'
  | 'image-cutout'
  | 'image-expand'
  | 'image-face-swap'
  | 'image-outfit'
  | 'image-inpaint'
  | 'image-style'
  | 'image-bg-replace'
  | 'image-describe'
  | 'image-colorize'
  | 'image-product-shot'
  | 'image-id-photo'
  | 'image-sketch-to-image'
  | 'image-watermark-batch'
  | 'image-slice'
  | 'image-collage'
  | 'image-expression'
  | 'image-watermark-stamp'
  | 'image-text-translate'
  | 'image-ask'
  | 'image-compare'
  | 'poster'
  | 'short-video-plan'
  | 'char-sheet'
  | 'novel-storyboard'
  | 'novel-evaluate'
  | 'edit-workbench'
  | 'color-motion-preset'
  | 'publish-review'
  | 'pixelate'
  | 'depth-stack'
  | 'video-restore'
  | 'dynamic-captions'
  | 'viral-template'
  | 'video-smart-erase'
  | 'video-subtitle-erase'
  | 'caption-polish'
  | 'voiceover-edit'
  | 'silence-cut'
  | 'video-trimmer'
  | 'rank-board'
  | 'video-health'
  | 'beat-cut'
  | 'comment-sticker'
  | 'highlight-clip'
  | 'branding'
  | 'audio-enhance'

export const TOOL_GROUPS: Readonly<Record<ToolGroupId, { id: ToolGroupId; title: string; desc: string }>> = {
  text: { id: 'text', title: '文本创作', desc: '不依赖外部程序的文本类工具：规划、口播稿、文案、评估与审阅。' },
  'content-creation': { id: 'content-creation', title: '内容生成', desc: '文章、渠道短视频等内容生成类工具。' },
}

/** 纯文本类工具的公共字段。 */
const TEXT_FIELDS: readonly ToolField[] = [
  { key: 'topic', label: '主题 / 素材', type: 'textarea', required: true, hint: '要创作的题目、素材或原始文本。' },
  { key: 'requirement', label: '额外要求', type: 'text', hint: '可选：风格、篇幅、受众等要求。' },
]

/** 工具目录：第一批 6 个文本工具已接入执行器，其余工具保留目录项待后续批次接入。 */
export const TOOLS: readonly ToolDef[] = [
  {
    kind: 'short-video-plan', title: '短视频脚本规划', desc: '按主题出短视频选题、分镜节奏与开场钩子。',
    group: 'text', accept: null, modelKind: 'text', fields: TEXT_FIELDS,
  },
  {
    kind: 'oral-script', title: '口播稿', desc: '把主题或素材写成可直接念的短视频口播逐字稿。',
    group: 'text', accept: null, modelKind: 'text', fields: TEXT_FIELDS,
  },
  {
    kind: 'media-copywrite', title: '文案改写', desc: '把素材改写成适合短视频 / 社媒发布的文案。',
    group: 'text', accept: null, modelKind: 'text', fields: TEXT_FIELDS,
  },
  {
    kind: 'article-video', title: '公众号文章', desc: '把主题写成公众号文章（Markdown + 合规 HTML）。',
    group: 'content-creation', accept: null, modelKind: 'text', fields: TEXT_FIELDS,
  },
  {
    kind: 'novel-evaluate', title: '故事评估', desc: '评估小说 / 故事的开篇吸引力、节奏与改进建议。',
    group: 'text', accept: null, modelKind: 'text', fields: TEXT_FIELDS,
  },
  {
    kind: 'publish-review', title: '发布前审阅', desc: '检查文案的合规风险、错别字与标题吸引力。',
    group: 'text', accept: null, modelKind: 'text', fields: TEXT_FIELDS,
  },
  { kind: 'video-idea', title: '短视频选题', desc: '按素材生成短视频选题。', group: 'text', accept: null, modelKind: 'text', fields: TEXT_FIELDS },
  { kind: 'channel-short-video', title: '渠道短视频', desc: '按渠道生成短视频脚本与文案。', group: 'content-creation', accept: null, modelKind: 'text', fields: TEXT_FIELDS },
  { kind: 'explainer-video', title: '解说视频', desc: '生成解说视频脚本。', group: 'text', accept: null, modelKind: 'text', fields: TEXT_FIELDS },
  { kind: 'whiteboard-animation', title: '白板动画', desc: '生成白板动画脚本。', group: 'content-creation', accept: null, modelKind: 'text', fields: TEXT_FIELDS },
  { kind: 'novel-storyboard', title: '小说分镜', desc: '把小说片段拆成分镜。', group: 'text', accept: null, modelKind: 'text', fields: TEXT_FIELDS },
  { kind: 'video-health', title: '视频体检', desc: '对视频脚本做节奏与信息密度体检。', group: 'text', accept: 'video', modelKind: 'text', fields: TEXT_FIELDS },
  { kind: 'image-generate', title: '文生图', desc: '按提示词生成图片并存入图片产物库。', category: 'image', accept: null, modelKind: 'image', fields: [
    { key: 'prompt', label: '图片提示词', type: 'textarea', required: true },
    { key: 'name', label: '文件名', type: 'text' },
  ] },
  { kind: 'image-describe', title: '图片反推提示词', desc: '看图输出提示词。', category: 'image', accept: 'image', modelKind: 'vision', fields: TEXT_FIELDS },
  { kind: 'image-ask', title: '图片问答', desc: '对图片提问。', category: 'image', accept: 'image', modelKind: 'vision', fields: TEXT_FIELDS },
  { kind: 'poster', title: '算法式海报', desc: '按主题生成 SVG 海报。', category: 'image', accept: null, modelKind: 'text', fields: TEXT_FIELDS },
]

/** 工具菜单：独立工具按顺序排列；分组工具收进一个分组条目。 */
export const TOOL_NAV: readonly ToolNavEntry[] = (() => {
  const out: ToolNavEntry[] = []
  const emitted = new Set<ToolGroupId>()
  for (const tool of TOOLS) {
    if (tool.group === undefined) {
      out.push({ type: 'tool', kind: tool.kind, title: tool.title })
      continue
    }
    if (emitted.has(tool.group)) continue
    emitted.add(tool.group)
    out.push({
      type: 'group',
      id: tool.group,
      title: TOOL_GROUPS[tool.group].title,
      members: TOOLS.filter(item => item.group === tool.group).map(item => item.kind),
    })
  }
  return out
})()

const TOOL_KINDS = new Set<string>(TOOLS.map(tool => tool.kind))

/** 是否为已知工具种类。 */
export function isToolKind (value: unknown): value is ToolKind {
  return typeof value === 'string' && TOOL_KINDS.has(value)
}

/** 按种类取工具定义；未知种类抛出可行动错误。 */
export function toolByKind (kind: ToolKind): ToolDef {
  const found = TOOLS.find(tool => tool.kind === kind)
  if (!found) throw new Error(`未知工具：${kind}`)
  return found
}
