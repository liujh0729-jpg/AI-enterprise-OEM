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
  | 'video-restore'
  | 'dynamic-captions'
  | 'viral-template'
  | 'video-smart-erase'
  | 'video-subtitle-erase'

/** Model catalog a tool form reads its picker from. */
export type ToolModelKind = 'video' | 'image' | 'audio' | 'music' | 'vision' | 'asr'

/** Media kinds a tool accepts as batch input. */
export type AcceptKind = 'image' | 'video' | 'audio' | 'video-or-image'

/** Menu group whose members share one entry and switch submit type inside it. */
export type ToolGroupId = 'explainer-class' | 'content-creation'

/** Static metadata for one tool: menu copy, picker catalog, batch media and task types. */
export interface ToolDef {
  readonly kind: ToolKind
  readonly titleKey: string
  readonly descKey: string
  readonly modelKind: ToolModelKind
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
  { kind: 'oral-script', titleKey: 'toolbox.tool.oral-script.title', descKey: 'toolbox.tool.oral-script.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_oral_script'] },
  { kind: 'article-video', titleKey: 'toolbox.tool.article-video.title', descKey: 'toolbox.tool.article-video.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_article_write'], group: 'content-creation' },
  { kind: 'channel-short-video', titleKey: 'toolbox.tool.channel-short-video.title', descKey: 'toolbox.tool.channel-short-video.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_channel_short_video'], group: 'content-creation' },
  { kind: 'media-copywrite', titleKey: 'toolbox.tool.media-copywrite.title', descKey: 'toolbox.tool.media-copywrite.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_media_copywrite', 'freezone_douyin_copywrite'] },
  { kind: 'video-clone', titleKey: 'toolbox.tool.video-clone.title', descKey: 'toolbox.tool.video-clone.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_clone'] },
  { kind: 'video-mix', titleKey: 'toolbox.tool.video-mix.title', descKey: 'toolbox.tool.video-mix.desc', modelKind: 'audio', accept: 'video-or-image', taskTypes: ['freezone_video_mix'] },
  { kind: 'narration-smart-edit', titleKey: 'toolbox.tool.narration-smart-edit.title', descKey: 'toolbox.tool.narration-smart-edit.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_narration_smart_edit'] },
  { kind: 'video-idea', titleKey: 'toolbox.tool.video-idea.title', descKey: 'toolbox.tool.video-idea.desc', modelKind: 'video', accept: null, taskTypes: ['freezone_video_idea'] },
  { kind: 'voice-clone', titleKey: 'toolbox.tool.voice-clone.title', descKey: 'toolbox.tool.voice-clone.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_audio_speech'] },
  { kind: 'video-dubbing', titleKey: 'toolbox.tool.video-dubbing.title', descKey: 'toolbox.tool.video-dubbing.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_video_dubbing'] },
  { kind: 'lip-sync', titleKey: 'toolbox.tool.lip-sync.title', descKey: 'toolbox.tool.lip-sync.desc', modelKind: 'video', accept: 'video-or-image', taskTypes: ['freezone_video_gen'] },
  { kind: 'replace-person', titleKey: 'toolbox.tool.replace-person.title', descKey: 'toolbox.tool.replace-person.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'replace-product', titleKey: 'toolbox.tool.replace-product.title', descKey: 'toolbox.tool.replace-product.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'video-watermark', titleKey: 'toolbox.tool.video-watermark.title', descKey: 'toolbox.tool.video-watermark.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_erase', 'freezone_video_gen'] },
  { kind: 'video-restore', titleKey: 'toolbox.tool.video-restore.title', descKey: 'toolbox.tool.video-restore.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'dynamic-captions', titleKey: 'toolbox.tool.dynamic-captions.title', descKey: 'toolbox.tool.dynamic-captions.desc', modelKind: 'asr', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'viral-template', titleKey: 'toolbox.tool.viral-template.title', descKey: 'toolbox.tool.viral-template.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_gen'] },
  { kind: 'video-smart-erase', titleKey: 'toolbox.tool.video-smart-erase.title', descKey: 'toolbox.tool.video-smart-erase.desc', modelKind: 'image', accept: 'video', taskTypes: ['freezone_video_erase'] },
  { kind: 'video-subtitle-erase', titleKey: 'toolbox.tool.video-subtitle-erase.title', descKey: 'toolbox.tool.video-subtitle-erase.desc', modelKind: 'video', accept: 'video', taskTypes: ['freezone_video_erase'] },
  { kind: 'video-reverse-script', titleKey: 'toolbox.tool.video-reverse-script.title', descKey: 'toolbox.tool.video-reverse-script.desc', modelKind: 'vision', accept: null, taskTypes: ['freezone_video_script_reverse'] },
  { kind: 'face-swap-live', titleKey: 'toolbox.tool.face-swap-live.title', descKey: 'toolbox.tool.face-swap-live.desc', modelKind: 'video', accept: null, taskTypes: [] },
  { kind: 'motion-blockbuster', titleKey: 'toolbox.tool.motion-blockbuster.title', descKey: 'toolbox.tool.motion-blockbuster.desc', modelKind: 'video', accept: null, taskTypes: ['freezone_motion_stills', 'freezone_motion_render', 'freezone_motion_draft'] },
  { kind: 'whiteboard-animation', titleKey: 'toolbox.tool.whiteboard-animation.title', descKey: 'toolbox.tool.whiteboard-animation.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_whiteboard_animation'], group: 'explainer-class' },
  { kind: 'explainer-video', titleKey: 'toolbox.tool.explainer-video.title', descKey: 'toolbox.tool.explainer-video.desc', modelKind: 'audio', accept: null, taskTypes: ['freezone_explainer_video'], group: 'explainer-class' },
  { kind: 'music-create', titleKey: 'toolbox.tool.music-create.title', descKey: 'toolbox.tool.music-create.desc', modelKind: 'music', accept: null, taskTypes: ['freezone_music_generate'] },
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
