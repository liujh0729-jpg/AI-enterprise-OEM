/**
 * Presentation metadata and pure list helpers for the native toolbox page.
 *
 * The host catalog decides what a tool *is*; this module only adds the browsing
 * layers the page needs: category filters, environment requirements, search,
 * recent-use ordering and small model-picker helpers. Nothing here calls the
 * backend, so every decision stays unit-testable without a DOM or a host.
 */

/** Filter buckets shown above the tool list. */
export type ToolCategory = 'video' | 'image' | 'audio' | 'text' | 'post'

/** Local environment a tool needs on the user's machine, shown as a small tag. */
export type ToolEnvironment = 'ffmpeg' | 'browser' | 'gateway' | 'engine'

/** One category filter; `labelKey` is a toolbox locale key. */
export interface ToolCategoryDef {
  readonly id: ToolCategory
  readonly labelKey: string
}

/** Category filters in display order; `all` is rendered separately. */
export const TOOL_CATEGORIES: readonly ToolCategoryDef[] = [
  { id: 'video', labelKey: 'toolbox.category.video' },
  { id: 'image', labelKey: 'toolbox.category.image' },
  { id: 'audio', labelKey: 'toolbox.category.audio' },
  { id: 'text', labelKey: 'toolbox.category.text' },
  { id: 'post', labelKey: 'toolbox.category.post' },
]

/** Facts one tool contributes to the list beyond the host catalog. */
export interface ToolFacts {
  /** Buckets this tool belongs to; a tool may serve more than one. */
  readonly categories: readonly ToolCategory[]
  /** Local prerequisites mirrored from the tool's executor (see src/toolbox/impl). */
  readonly environments: readonly ToolEnvironment[]
}

/**
 * Browsing facts per tool kind.
 *
 * Categories describe what the user works on, so a post-production tool that
 * edits video lists both `video` and `post`. Environments mirror the executor:
 * ffmpeg for local media pipelines, the bundled Chromium for HTML frame
 * rendering, the media gateway for the dubbing service and the bundled face
 * engine for the live face swap. Keep this in sync when a tool changes engine.
 */
export const TOOL_FACTS: Readonly<Record<string, ToolFacts>> = {
  'oral-script': { categories: ['text'], environments: [] },
  'article-video': { categories: ['text'], environments: [] },
  'channel-short-video': { categories: ['video'], environments: ['ffmpeg', 'browser'] },
  'media-copywrite': { categories: ['audio', 'text'], environments: [] },
  'video-clone': { categories: ['video'], environments: ['ffmpeg'] },
  'video-mix': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'narration-smart-edit': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'video-idea': { categories: ['video'], environments: ['ffmpeg'] },
  'voice-clone': { categories: ['audio'], environments: [] },
  'audio-enhance': { categories: ['audio', 'video'], environments: ['ffmpeg'] },
  'video-dubbing': { categories: ['audio', 'video'], environments: ['ffmpeg', 'gateway'] },
  'lip-sync': { categories: ['video'], environments: [] },
  'replace-person': { categories: ['video'], environments: [] },
  'replace-product': { categories: ['video'], environments: [] },
  'video-watermark': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'video-restore': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'dynamic-captions': { categories: ['video', 'post', 'text'], environments: ['ffmpeg'] },
  'viral-template': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'video-smart-erase': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'video-subtitle-erase': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'image-generate': { categories: ['image'], environments: [] },
  'image-edit': { categories: ['image'], environments: [] },
  'image-watermark': { categories: ['image', 'post'], environments: ['ffmpeg'] },
  'image-restore': { categories: ['image', 'post'], environments: [] },
  'image-smart-erase': { categories: ['image', 'post'], environments: [] },
  'image-layer-split': { categories: ['image', 'post'], environments: ['ffmpeg'] },
  'image-cutout': { categories: ['image', 'post'], environments: [] },
  'image-expand': { categories: ['image', 'post'], environments: ['ffmpeg'] },
  'image-face-swap': { categories: ['image'], environments: [] },
  'image-outfit': { categories: ['image'], environments: [] },
  'image-inpaint': { categories: ['image'], environments: [] },
  'image-style': { categories: ['image'], environments: [] },
  'image-bg-replace': { categories: ['image'], environments: [] },
  'image-colorize': { categories: ['image', 'post'], environments: [] },
  'image-describe': { categories: ['image', 'text'], environments: [] },
  'image-product-shot': { categories: ['image'], environments: [] },
  'image-id-photo': { categories: ['image'], environments: [] },
  'image-sketch-to-image': { categories: ['image'], environments: [] },
  'image-watermark-batch': { categories: ['image', 'post'], environments: [] },
  'image-slice': { categories: ['image', 'post'], environments: ['ffmpeg'] },
  'image-collage': { categories: ['image', 'post'], environments: ['ffmpeg'] },
  'image-expression': { categories: ['image'], environments: [] },
  'image-watermark-stamp': { categories: ['image', 'post'], environments: ['ffmpeg'] },
  'image-text-translate': { categories: ['image', 'text'], environments: [] },
  'image-ask': { categories: ['image', 'text'], environments: [] },
  'image-compare': { categories: ['image'], environments: [] },
  'video-reverse-script': { categories: ['video', 'text'], environments: [] },
  'face-swap-live': { categories: ['video'], environments: ['engine'] },
  'motion-blockbuster': { categories: ['video', 'post'], environments: ['browser', 'ffmpeg'] },
  'whiteboard-animation': { categories: ['video'], environments: ['browser', 'ffmpeg'] },
  'explainer-video': { categories: ['video'], environments: ['browser', 'ffmpeg'] },
  'music-create': { categories: ['audio'], environments: [] },
  'caption-polish': { categories: ['video', 'post', 'text'], environments: ['ffmpeg'] },
  'voiceover-edit': { categories: ['video', 'audio'], environments: ['ffmpeg'] },
  'silence-cut': { categories: ['video', 'audio'], environments: ['ffmpeg'] },
  'video-trimmer': { categories: ['video', 'audio'], environments: ['ffmpeg'] },
  'rank-board': { categories: ['video', 'text'], environments: ['browser'] },
  poster: { categories: ['image', 'text'], environments: ['browser'] },
  'short-video-plan': { categories: ['text'], environments: [] },
  'char-sheet': { categories: ['image'], environments: [] },
  'novel-storyboard': { categories: ['text'], environments: [] },
  'novel-evaluate': { categories: ['text'], environments: [] },
  'edit-workbench': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'color-motion-preset': { categories: ['video', 'post'], environments: [] },
  'publish-review': { categories: ['text', 'post'], environments: [] },
  pixelate: { categories: ['image'], environments: ['ffmpeg'] },
  'depth-stack': { categories: ['image'], environments: [] },
  'video-health': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'beat-cut': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'comment-sticker': { categories: ['video', 'text'], environments: ['browser'] },
  'highlight-clip': { categories: ['video', 'post'], environments: ['ffmpeg'] },
  'branding': { categories: ['video', 'post'], environments: ['ffmpeg'] },
}

/** Facts of one tool kind; an unknown kind contributes no filter or tag. */
export function toolFacts(kind: string): ToolFacts {
  const facts = Object.hasOwn(TOOL_FACTS, kind) ? TOOL_FACTS[kind] : undefined
  return facts ?? { categories: [], environments: [] }
}

/** Whether a tool may run: no executor, no model, or ready. */
export type ToolAvailability = 'ready' | 'missing-executor' | 'missing-model'

/** Inputs the page has when deciding availability. */
export interface AvailabilityInput {
  /** The host catalog reported a native executor for this tool. */
  readonly available: boolean
  /** At least one visible model field must be filled. */
  readonly needsModel: boolean
  /** Models offered for the tool's picker; null while the catalog is loading. */
  readonly modelCount: number | null
}

/**
 * Decide the availability badge of one tool.
 * @param input - executor flag, model requirement and picker size.
 * @returns `missing-executor` without an executor, `missing-model` when the
 * required picker is empty, otherwise `ready`.
 */
export function toolAvailability(input: AvailabilityInput): ToolAvailability {
  if (!input.available) return 'missing-executor'
  if (input.needsModel && input.modelCount === 0) return 'missing-model'
  return 'ready'
}

/** One tool as the list renders it: no catalog types, only display text. */
export interface ToolSearchItem {
  readonly kind: string
  /** Localized tool name. */
  readonly title: string
  /** Localized one-line use. */
  readonly desc: string
  /** Localized extra search terms (space separated). */
  readonly keywords: string
  readonly categories: readonly ToolCategory[]
  readonly environments: readonly ToolEnvironment[]
  /** Localized input description, for example “输入视频”. */
  readonly input: string
  readonly availability: ToolAvailability
}

/** Options of {@link filterTools}. */
export interface FilterToolsOptions {
  readonly query?: string
  /** Active category filter; `all` keeps every bucket. */
  readonly category?: ToolCategory | 'all'
  /** Tool kinds, most recently used first. */
  readonly recent?: readonly string[]
}

/** Lowercase and collapse whitespace so search ignores case and spacing. */
export function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function haystack(item: ToolSearchItem): string {
  return normalizeText([
    item.title,
    item.desc,
    item.keywords,
    item.kind.replace(/[-_]+/g, ' '),
    ...item.categories,
  ].join(' '))
}

/**
 * Whether an item matches a whitespace-separated query.
 * @param item - one rendered tool.
 * @param query - user input; empty matches everything.
 * @returns true when every query token appears in the name, use, keywords or kind.
 */
export function matchesQuery(item: ToolSearchItem, query: string): boolean {
  const normalized = normalizeText(query)
  if (normalized === '') return true
  const text = haystack(item)
  return normalized.split(' ').every(token => text.includes(token))
}

/**
 * Stable-order sort that lifts recently used tools to the front.
 * @param items - tools in their original order.
 * @param recent - kinds, most recent first.
 * @returns a new array; untouched tools keep their original relative order.
 */
export function sortByRecent<T extends { readonly kind: string }>(items: readonly T[], recent: readonly string[]): T[] {
  return items
    .map((item, index) => ({ item, index, rank: recent.indexOf(item.kind) }))
    .sort((left, right) => {
      const leftRank = left.rank < 0 ? Number.MAX_SAFE_INTEGER : left.rank
      const rightRank = right.rank < 0 ? Number.MAX_SAFE_INTEGER : right.rank
      return leftRank === rightRank ? left.index - right.index : leftRank - rightRank
    })
    .map(entry => entry.item)
}

/**
 * Apply the search box, the category filter and recent-use ordering.
 * @param items - every tool the page can show.
 * @param options - query, active category and recent kinds.
 * @returns matching tools, recently used ones first.
 */
export function filterTools(items: readonly ToolSearchItem[], options: FilterToolsOptions = {}): ToolSearchItem[] {
  const category = options.category ?? 'all'
  const matched = items.filter(item =>
    (category === 'all' || item.categories.includes(category)) && matchesQuery(item, options.query ?? ''))
  return sortByRecent(matched, options.recent ?? [])
}

/** Storage key holding the recent tool kinds. */
export const RECENT_TOOLS_KEY = 'drama.toolbox.recent'

/** How many recent tools are remembered and highlighted. */
export const RECENT_TOOLS_LIMIT = 6

/**
 * Move one kind to the front of the recent list.
 * @param current - previous kinds, most recent first.
 * @param kind - kind the user just picked.
 * @returns a new list without duplicates, capped at {@link RECENT_TOOLS_LIMIT}.
 */
export function pushRecentTool(current: readonly string[], kind: string): string[] {
  return [kind, ...current.filter(entry => entry !== kind)].slice(0, RECENT_TOOLS_LIMIT)
}

/** The subset of Web Storage the recent list needs. */
export interface RecentStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * Read the remembered tool kinds.
 * @param storage - Web Storage, or null when the page has none.
 * @returns known kinds, most recent first; malformed or unreadable state yields an empty list.
 */
export function readRecentTools(storage: RecentStorage | null): string[] {
  if (storage === null) return []
  try {
    const raw = storage.getItem(RECENT_TOOLS_KEY)
    if (raw === null) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is string => typeof entry === 'string').slice(0, RECENT_TOOLS_LIMIT)
  } catch {
    return []
  }
}

/**
 * Persist the recent list; a full or blocked storage must never break the page.
 * @param storage - Web Storage, or null when the page has none.
 * @param kinds - kinds to remember, most recent first.
 */
export function writeRecentTools(storage: RecentStorage | null, kinds: readonly string[]): void {
  if (storage === null) return
  try {
    storage.setItem(RECENT_TOOLS_KEY, JSON.stringify(kinds.slice(0, RECENT_TOOLS_LIMIT)))
  } catch {
    // Private mode or a full quota: recents stay in memory for this session.
  }
}

/** Placeholder value of the model picker's “follow settings” option. */
export const FOLLOW_MODEL_VALUE = '\u0000follow-settings'

/**
 * Split a picker label into its channel and model name.
 * @param choice - option as served by `/api/drama/tools/models`.
 * @returns channel when the label carries one (`渠道 / 模型` or `provider|model`), otherwise an empty channel.
 */
export function splitModelChoice(choice: { readonly id: string; readonly name: string }): { channel: string; model: string } {
  const separator = choice.name.indexOf(' / ')
  if (separator > 0) return { channel: choice.name.slice(0, separator).trim(), model: choice.name.slice(separator + 3).trim() }
  const bar = choice.id.indexOf('|')
  if (bar > 0) return { channel: choice.id.slice(0, bar).trim(), model: choice.id.slice(bar + 1).trim() }
  return { channel: '', model: (choice.name || choice.id).trim() }
}

/** Shape of a task the failure helper accepts. */
export interface FailureReasonTask {
  readonly error?: string
}

/**
 * Failure text shown and copied under a failed task.
 * @param task - task snapshot from the list endpoint.
 * @returns the trimmed error, or an empty string when the task has none.
 */
export function taskFailureText(task: FailureReasonTask): string {
  return (task.error ?? '').trim()
}

/** Minimal clipboard face so the copy helper is testable without a browser. */
export interface ClipboardLike {
  writeText(text: string): Promise<void>
}

/** The page clipboard, if this runtime exposes one; runtimes without `navigator` yield undefined. */
function pageClipboard(): ClipboardLike | undefined {
  const scope = globalThis as { navigator?: { clipboard?: ClipboardLike } }
  return scope.navigator?.clipboard
}

/**
 * Copy text through the async clipboard API.
 * @param text - text to copy.
 * @param clipboard - clipboard implementation; defaults to the page's, when present.
 * @returns whether the copy succeeded; unavailable or rejected clipboard yields false.
 */
export async function copyText(
  text: string,
  clipboard: ClipboardLike | undefined = pageClipboard(),
): Promise<boolean> {
  if (clipboard === undefined || text === '') return false
  try {
    await clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
