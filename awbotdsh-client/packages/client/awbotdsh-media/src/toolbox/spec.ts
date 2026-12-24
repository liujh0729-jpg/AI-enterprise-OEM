/** Hidden workspace that lets the toolbox run without a canvas project. */
export const TOOLS_WORKSPACE_ID = '__tools__'

/** One project tool exposed by the native toolbox. */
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

/** Model catalog a tool form reads its picker from. */
export type ToolModelKind = 'video' | 'image' | 'audio' | 'music' | 'vision' | 'asr' | 'text'

/** Media kinds a tool accepts as batch input. */
export type AcceptKind = 'image' | 'video' | 'audio' | 'video-or-image' | 'audio-or-video'

/** Menu group whose members share one entry and switch submit type inside it. */
export type ToolGroupId = 'explainer-class' | 'content-creation'

/** Static metadata for one tool: menu copy, picker catalog, batch media and task types. */
export interface ToolDef {
  readonly kind: ToolKind
  readonly titleKey: string
  readonly descKey: string
  /** 主要 AI 能力；纯本地工具（ffmpeg / 渲染）不声明。 */
  readonly modelKind?: ToolModelKind
  readonly accept: AcceptKind | null
  readonly taskTypes: readonly string[]
  readonly group?: ToolGroupId
  /** Image tools live under the sidebar's image-creation entry; absent means video. */
  readonly category?: 'image'
}

/** Menu group copy shared by its member tools. */
export interface ToolGroupDef {
  readonly id: ToolGroupId
  readonly titleKey: string
  readonly descKey: string
  readonly typeLabelKey: string
  readonly defaultKind: ToolKind
}

/** One left-menu entry: a standalone tool or a group with member types. */
export type ToolNavEntry =
  | { readonly type: 'tool'; readonly kind: ToolKind; readonly titleKey: string }
  | { readonly type: 'group'; readonly id: ToolGroupId; readonly titleKey: string; readonly members: readonly ToolKind[] }

export const TOOL_GROUPS: Readonly<Record<ToolGroupId, ToolGroupDef>> = {
  'explainer-class': {
    id: 'explainer-class',
    titleKey: 'toolbox.group.explainer-class.title',
    descKey: 'toolbox.group.explainer-class.desc',
    typeLabelKey: 'toolbox.group.explainer-class.typeLabel',
    defaultKind: 'whiteboard-animation',
  },
  'content-creation': {
    id: 'content-creation',
    titleKey: 'toolbox.group.content-creation.title',
    descKey: 'toolbox.group.content-creation.desc',
    typeLabelKey: 'toolbox.group.content-creation.typeLabel',
    defaultKind: 'article-video',
  },
}

/** Menu order is this array's order; groups collapse to their first member's position. */
export const TOOLS: readonly ToolDef[] = [
  { kind: 'image-generate', titleKey: 'toolbox.tool.image-generate.title', descKey: 'toolbox.tool.image-generate.desc', modelKind: 'image', accept: null, taskTypes: ['freezone_image_gen'], category: 'image' },
  { kind: 'image-edit', titleKey: 'toolbox.tool.image-edit.title', descKey: 'toolbox.tool.image-edit.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-watermark', titleKey: 'toolbox.tool.image-watermark.title', descKey: 'toolbox.tool.image-watermark.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-restore', titleKey: 'toolbox.tool.image-restore.title', descKey: 'toolbox.tool.image-restore.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-smart-erase', titleKey: 'toolbox.tool.image-smart-erase.title', descKey: 'toolbox.tool.image-smart-erase.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-layer-split', titleKey: 'toolbox.tool.image-layer-split.title', descKey: 'toolbox.tool.image-layer-split.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-cutout', titleKey: 'toolbox.tool.image-cutout.title', descKey: 'toolbox.tool.image-cutout.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-expand', titleKey: 'toolbox.tool.image-expand.title', descKey: 'toolbox.tool.image-expand.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-face-swap', titleKey: 'toolbox.tool.image-face-swap.title', descKey: 'toolbox.tool.image-face-swap.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-outfit', titleKey: 'toolbox.tool.image-outfit.title', descKey: 'toolbox.tool.image-outfit.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-inpaint', titleKey: 'toolbox.tool.image-inpaint.title', descKey: 'toolbox.tool.image-inpaint.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-style', titleKey: 'toolbox.tool.image-style.title', descKey: 'toolbox.tool.image-style.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-bg-replace', titleKey: 'toolbox.tool.image-bg-replace.title', descKey: 'toolbox.tool.image-bg-replace.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-describe', titleKey: 'toolbox.tool.image-describe.title', descKey: 'toolbox.tool.image-describe.desc', modelKind: 'vision', accept: 'image', taskTypes: ['freezone_image_describe'], category: 'image' },
  { kind: 'image-colorize', titleKey: 'toolbox.tool.image-colorize.title', descKey: 'toolbox.tool.image-colorize.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-product-shot', titleKey: 'toolbox.tool.image-product-shot.title', descKey: 'toolbox.tool.image-product-shot.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-id-photo', titleKey: 'toolbox.tool.image-id-photo.title', descKey: 'toolbox.tool.image-id-photo.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-sketch-to-image', titleKey: 'toolbox.tool.image-sketch-to-image.title', descKey: 'toolbox.tool.image-sketch-to-image.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-watermark-batch', titleKey: 'toolbox.tool.image-watermark-batch.title', descKey: 'toolbox.tool.image-watermark-batch.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_watermark_batch'], category: 'image' },
  { kind: 'image-slice', titleKey: 'toolbox.tool.image-slice.title', descKey: 'toolbox.tool.image-slice.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_slice'], category: 'image' },
  { kind: 'image-collage', titleKey: 'toolbox.tool.image-collage.title', descKey: 'toolbox.tool.image-collage.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_collage'], category: 'image' },
  { kind: 'image-expression', titleKey: 'toolbox.tool.image-expression.title', descKey: 'toolbox.tool.image-expression.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-watermark-stamp', titleKey: 'toolbox.tool.image-watermark-stamp.title', descKey: 'toolbox.tool.image-watermark-stamp.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_stamp'], category: 'image' },
  { kind: 'image-text-translate', titleKey: 'toolbox.tool.image-text-translate.title', descKey: 'toolbox.tool.image-text-translate.desc', modelKind: 'vision', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'image-ask', titleKey: 'toolbox.tool.image-ask.title', descKey: 'toolbox.tool.image-ask.desc', modelKind: 'vision', accept: 'image', taskTypes: ['freezone_image_ask'], category: 'image' },
  { kind: 'image-compare', titleKey: 'toolbox.tool.image-compare.title', descKey: 'toolbox.tool.image-compare.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_compare'], category: 'image' },
  { kind: 'poster', titleKey: 'toolbox.tool.poster.title', descKey: 'toolbox.tool.poster.desc', accept: null, taskTypes: [], category: 'image' },
  { kind: 'short-video-plan', titleKey: 'toolbox.tool.short-video-plan.title', descKey: 'toolbox.tool.short-video-plan.desc', modelKind: 'text', accept: null, taskTypes: ['freezone_short_video_plan'] },
  { kind: 'char-sheet', titleKey: 'toolbox.tool.char-sheet.title', descKey: 'toolbox.tool.char-sheet.desc', modelKind: 'image', accept: null, taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'novel-storyboard', titleKey: 'toolbox.tool.novel-storyboard.title', descKey: 'toolbox.tool.novel-storyboard.desc', accept: null, taskTypes: [] },
  { kind: 'novel-evaluate', titleKey: 'toolbox.tool.novel-evaluate.title', descKey: 'toolbox.tool.novel-evaluate.desc', modelKind: 'text', accept: null, taskTypes: ['freezone_novel_evaluate'] },
  { kind: 'edit-workbench', titleKey: 'toolbox.tool.edit-workbench.title', descKey: 'toolbox.tool.edit-workbench.desc', accept: 'video', taskTypes: [] },
  { kind: 'color-motion-preset', titleKey: 'toolbox.tool.color-motion-preset.title', descKey: 'toolbox.tool.color-motion-preset.desc', accept: null, taskTypes: [] },
  { kind: 'publish-review', titleKey: 'toolbox.tool.publish-review.title', descKey: 'toolbox.tool.publish-review.desc', accept: null, taskTypes: [] },
  { kind: 'pixelate', titleKey: 'toolbox.tool.pixelate.title', descKey: 'toolbox.tool.pixelate.desc', accept: 'image', taskTypes: [], category: 'image' },
  { kind: 'depth-stack', titleKey: 'toolbox.tool.depth-stack.title', descKey: 'toolbox.tool.depth-stack.desc', modelKind: 'image', accept: 'image', taskTypes: ['freezone_edit'], category: 'image' },
  { kind: 'oral-script', titleKey: 'toolbox.tool.oral-script.title', descKey: 'toolbox.tool.oral-script.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_oral_script'] },
  { kind: 'article-video', titleKey: 'toolbox.tool.article-video.title', descKey: 'toolbox.tool.article-video.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_article_write'], group: 'content-creation' },
  { kind: 'channel-short-video', titleKey: 'toolbox.tool.channel-short-video.title', descKey: 'toolbox.tool.channel-short-video.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_channel_short_video'], group: 'content-creation' },
  { kind: 'media-copywrite', titleKey: 'toolbox.tool.media-copywrite.title', descKey: 'toolbox.tool.media-copywrite.desc', modelKind: 'asr', accept: null, taskTypes: ['freezone_media_copywrite', 'freezone_douyin_copywrite'] },
  { kind: 'video-clone', titleKey: 'toolbox.tool.video-clone.title', descKey: 'toolbox.tool.video-clone.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_clone'] },
  { kind: 'video-mix', titleKey: 'toolbox.tool.video-mix.title', descKey: 'toolbox.tool.video-mix.desc', modelKind: 'audio', accept: 'video-or-image', taskTypes: ['freezone_video_mix'] },
  { kind: 'narration-smart-edit', titleKey: 'toolbox.tool.narration-smart-edit.title', descKey: 'toolbox.tool.narration-smart-edit.desc', modelKind: 'asr', accept: 'video', taskTypes: ['freezone_narration_smart_edit'] },
  { kind: 'video-idea', titleKey: 'toolbox.tool.video-idea.title', descKey: 'toolbox.tool.video-idea.desc', modelKind: 'video', accept: null, taskTypes: ['freezone_video_idea'] },
  { kind: 'voice-clone', titleKey: 'toolbox.tool.voice-clone.title', descKey: 'toolbox.tool.voice-clone.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_audio_speech'] },
  { kind: 'video-dubbing', titleKey: 'toolbox.tool.video-dubbing.title', descKey: 'toolbox.tool.video-dubbing.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_video_dubbing'] },
  { kind: 'lip-sync', titleKey: 'toolbox.tool.lip-sync.title', descKey: 'toolbox.tool.lip-sync.desc', modelKind: 'video', accept: 'video-or-image', taskTypes: ['freezone_video_gen'] },
  { kind: 'replace-person', titleKey: 'toolbox.tool.replace-person.title', descKey: 'toolbox.tool.replace-person.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'replace-product', titleKey: 'toolbox.tool.replace-product.title', descKey: 'toolbox.tool.replace-product.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'video-watermark', titleKey: 'toolbox.tool.video-watermark.title', descKey: 'toolbox.tool.video-watermark.desc', accept: 'video', taskTypes: ['freezone_video_erase', 'freezone_video_gen'] },
  { kind: 'video-restore', titleKey: 'toolbox.tool.video-restore.title', descKey: 'toolbox.tool.video-restore.desc', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'dynamic-captions', titleKey: 'toolbox.tool.dynamic-captions.title', descKey: 'toolbox.tool.dynamic-captions.desc', modelKind: 'asr', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'viral-template', titleKey: 'toolbox.tool.viral-template.title', descKey: 'toolbox.tool.viral-template.desc', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'video-smart-erase', titleKey: 'toolbox.tool.video-smart-erase.title', descKey: 'toolbox.tool.video-smart-erase.desc', modelKind: 'image', accept: 'video', taskTypes: ['freezone_video_erase'] },
  { kind: 'video-subtitle-erase', titleKey: 'toolbox.tool.video-subtitle-erase.title', descKey: 'toolbox.tool.video-subtitle-erase.desc', accept: 'video', taskTypes: ['freezone_video_erase'] },
  { kind: 'video-reverse-script', titleKey: 'toolbox.tool.video-reverse-script.title', descKey: 'toolbox.tool.video-reverse-script.desc', modelKind: 'vision', accept: null, taskTypes: ['freezone_video_script_reverse'] },
  { kind: 'face-swap-live', titleKey: 'toolbox.tool.face-swap-live.title', descKey: 'toolbox.tool.face-swap-live.desc', accept: null, taskTypes: [] },
  { kind: 'motion-blockbuster', titleKey: 'toolbox.tool.motion-blockbuster.title', descKey: 'toolbox.tool.motion-blockbuster.desc', modelKind: 'asr', accept: null, taskTypes: ['freezone_motion_stills', 'freezone_motion_render', 'freezone_motion_draft'] },
  { kind: 'whiteboard-animation', titleKey: 'toolbox.tool.whiteboard-animation.title', descKey: 'toolbox.tool.whiteboard-animation.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_whiteboard_animation'], group: 'explainer-class' },
  { kind: 'explainer-video', titleKey: 'toolbox.tool.explainer-video.title', descKey: 'toolbox.tool.explainer-video.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_explainer_video'], group: 'explainer-class' },
  { kind: 'music-create', titleKey: 'toolbox.tool.music-create.title', descKey: 'toolbox.tool.music-create.desc', modelKind: 'music', accept: null, taskTypes: ['freezone_music_generate'] },
  { kind: 'caption-polish', titleKey: 'toolbox.tool.caption-polish.title', descKey: 'toolbox.tool.caption-polish.desc', modelKind: 'asr', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'voiceover-edit', titleKey: 'toolbox.tool.voiceover-edit.title', descKey: 'toolbox.tool.voiceover-edit.desc', modelKind: 'audio', accept: 'video', taskTypes: ['freezone_audio_speech'] },
  { kind: 'silence-cut', titleKey: 'toolbox.tool.silence-cut.title', descKey: 'toolbox.tool.silence-cut.desc', accept: 'video', taskTypes: [] },
  { kind: 'video-trimmer', titleKey: 'toolbox.tool.video-trimmer.title', descKey: 'toolbox.tool.video-trimmer.desc', accept: 'video', taskTypes: [] },
  { kind: 'rank-board', titleKey: 'toolbox.tool.rank-board.title', descKey: 'toolbox.tool.rank-board.desc', accept: null, taskTypes: [] },
  { kind: 'video-health', titleKey: 'toolbox.tool.video-health.title', descKey: 'toolbox.tool.video-health.desc', accept: 'video', taskTypes: [] },
  { kind: 'beat-cut', titleKey: 'toolbox.tool.beat-cut.title', descKey: 'toolbox.tool.beat-cut.desc', accept: 'video', taskTypes: [] },
  { kind: 'audio-enhance', titleKey: 'toolbox.tool.audio-enhance.title', descKey: 'toolbox.tool.audio-enhance.desc', accept: 'video-or-image', taskTypes: [] },
  { kind: 'comment-sticker', titleKey: 'toolbox.tool.comment-sticker.title', descKey: 'toolbox.tool.comment-sticker.desc', accept: null, taskTypes: [] },
  { kind: 'highlight-clip', titleKey: 'toolbox.tool.highlight-clip.title', descKey: 'toolbox.tool.highlight-clip.desc', modelKind: 'asr', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'branding', titleKey: 'toolbox.tool.branding.title', descKey: 'toolbox.tool.branding.desc', accept: 'video', taskTypes: [] },
]

function buildToolNav(tools: readonly ToolDef[]): ToolNavEntry[] {
  const out: ToolNavEntry[] = []
  const emitted = new Set<ToolGroupId>()
  for (const tool of tools) {
    if (tool.group === undefined) {
      out.push({ type: 'tool', kind: tool.kind, titleKey: tool.titleKey })
      continue
    }
    if (emitted.has(tool.group)) continue
    emitted.add(tool.group)
    out.push({
      type: 'group',
      id: tool.group,
      titleKey: TOOL_GROUPS[tool.group].titleKey,
      members: toolGroupMembers(tools, tool.group),
    })
  }
  return out
}

/** Left-menu roster derived from {@link TOOLS}; never maintain a second ordering list. */
export const TOOL_NAV: readonly ToolNavEntry[] = buildToolNav(TOOLS)

/** 原生工具名：`aipdd_drama_<kind>`；旧名保留，不作为新名字扩展。 */
export function agentToolName(kind: ToolKind): string {
  return `aipdd_drama_${kind.split('-').join('_')}`
}

/** 契约分组名（ARCHITECTURE.md §5.2、docs/CONTRACT.md §2）。 */
export type CreationToolGroup = 'creation_models' | 'creation_tools'

/** 模型目录分组别名；`drama_models` 作为兼容名继续提供。 */
export const MODEL_TOOL_ALIAS = 'creation_models'

/** 工具箱分组别名；`aipdd_drama_*` 逐工具名作为兼容名继续提供。 */
export const TOOL_GROUP_ALIAS = 'creation_tools'

/** 架构 §5.2 的工具上下文；工具 schema 封闭，只能作为旁路元数据存在。 */
export type CreationToolContext =
  | 'creation_project'
  | 'creation_story'
  | 'creation_canvas'
  | 'creation_generate'
  | 'creation_job'
  | 'creation_library'
  | 'creation_models'
  | 'creation_stage'
  | 'creation_garment'
  | 'creation_tools'

/** 按上下文暴露的别名工具名；路由与执行仍在 tools.ts，旧 `drama_*` 名不变。 */
export const CONTEXT_TOOL_ALIASES = [
  'creation_project',
  'creation_story',
  'creation_canvas',
  'creation_generate',
  'creation_job',
  'creation_library',
] as const

/** One context alias tool name. */
export type ContextToolAlias = (typeof CONTEXT_TOOL_ALIASES)[number]

/** 旧 `drama_*` 名 → 上下文；兼容层只做映射，不改名。 */
const LEGACY_TOOL_CONTEXTS: Readonly<Record<string, CreationToolContext>> = {
  drama_check: 'creation_project',
  drama_projects: 'creation_project',
  drama_project: 'creation_project',
  drama_ingest: 'creation_story',
  drama_episodes: 'creation_story',
  drama_story: 'creation_story',
  drama_script: 'creation_story',
  drama_plan: 'creation_story',
  drama_prompts: 'creation_story',
  drama_media: 'creation_generate',
  drama_run: 'creation_generate',
  drama_assets: 'creation_library',
  drama_models: 'creation_models',
  drama_tos: 'creation_library',
  drama_research: 'creation_story',
  drama_status: 'creation_job',
  drama_cancel: 'creation_job',
  drama_resume: 'creation_job',
  drama_canvas: 'creation_canvas',
  drama_node_config: 'creation_canvas',
}

/**
 * 每个已注册工具所属的上下文。
 *
 * 宿主 `ToolDefinition` schema 封闭，不能携带额外字段，所以上下文只放在这张旁路表里；
 * `creation_tools` 的 list 会把它原样列出，别名工具与旧名都在表内。
 */
export const TOOL_CONTEXTS: Readonly<Record<string, CreationToolContext>> = {
  ...LEGACY_TOOL_CONTEXTS,
  ...Object.fromEntries(TOOLS.map(tool => [agentToolName(tool.kind), 'creation_tools' as const])),
  [MODEL_TOOL_ALIAS]: 'creation_models',
  [TOOL_GROUP_ALIAS]: 'creation_tools',
  ...Object.fromEntries(CONTEXT_TOOL_ALIASES.map(name => [name, name])),
  creation_stage: 'creation_stage',
  creation_garment: 'creation_garment',
  // 直接注册的 creation_* 工具：与同名上下文分组对应，别名工具仍只列旧名。
  creation_style: 'creation_project',
  creation_prompt_preset: 'creation_project',
  creation_settings: 'creation_project',
  creation_beat: 'creation_story',
  creation_asset: 'creation_library',
  creation_white_model: 'creation_library',
  creation_aipddcut_automation: 'creation_tools',
  creation_toolbox_task: 'creation_tools',
}

/**
 * 一个工具在契约分组里的位置。
 *
 * 宿主 `ToolDefinition` 只接受 name/description/parameters（schema 封闭，额外键会被
 * 拒绝），所以分组元数据放在这张旁路表里：schema 不变，别名工具可以据此列出分组。
 */
export interface ToolContextMeta {
  readonly group: CreationToolGroup
  /** 实际注册的工具名。 */
  readonly name: string
  /** 稳定的分组说明，供别名工具与提示词引用。 */
  readonly context: string
}

/** 每个原生工具所属的契约分组；与 `aipdd_drama_*` 一一对应。 */
export const TOOL_CONTEXT: Readonly<Record<ToolKind, ToolContextMeta>> = Object.fromEntries(
  TOOLS.map(tool => [tool.kind, {
    group: 'creation_tools' as const,
    name: agentToolName(tool.kind),
    context: 'creation_tools：本机工具箱（媒体走 AIPDD/算力网关，文本走 DSH 模型网关）',
  }]),
) as Record<ToolKind, ToolContextMeta>

/** Look up one tool definition; throws for unknown kinds. */
export function toolByKind(kind: ToolKind): ToolDef {
  const tool = TOOLS.find(entry => entry.kind === kind)
  if (tool === undefined) throw new Error(`unknown toolbox tool: ${kind}`)
  return tool
}

/** Member kinds of one group in declaration order. */
export function toolGroupMembers(tools: readonly ToolDef[], group: ToolGroupId): ToolKind[] {
  return tools.filter(tool => tool.group === group).map(tool => tool.kind)
}

/** Whether a string names a tool this build implements. */
export function isToolKind(value: unknown): value is ToolKind {
  return typeof value === 'string' && TOOLS.some(tool => tool.kind === value)
}
