import type { Context } from '@deepseek-ai/cordis'

/** One selectable model in a toolbox picker. */
export interface ToolModelOption {
  readonly id: string
  readonly name: string
}

/** Picker catalogs served to the native tools page. */
export interface ToolboxModelCatalog {
  readonly text: readonly ToolModelOption[]
  readonly image: readonly ToolModelOption[]
  readonly video: readonly ToolModelOption[]
  readonly audio: readonly ToolModelOption[]
  readonly music: readonly ToolModelOption[]
  readonly asr: readonly ToolModelOption[]
  readonly vision: readonly ToolModelOption[]
  readonly defaultText: { readonly provider: string; readonly model: string } | null
  /** Preselected model per picker kind; opening a tool shows these instead of silently using them. */
  readonly defaults: Partial<Record<'text' | 'image' | 'video' | 'audio' | 'music' | 'asr' | 'vision', string>>
  readonly error?: string
}

function isMusic(id: string): boolean {
  return /music|minimax|suno|udio/i.test(id)
}

/** Media pickers fed from the host model directory. */
export type MediaKind = 'image' | 'video' | 'audio' | 'music' | 'asr' | 'vision'

const MEDIA_KINDS: readonly MediaKind[] = ['image', 'video', 'audio', 'music', 'asr', 'vision']

type MediaLists = Record<MediaKind, ToolModelOption[]>

function emptyMedia(): MediaLists {
  return { image: [], video: [], audio: [], music: [], asr: [], vision: [] }
}

/**
 * Classify one model id into a media capability, mirroring the AIPDD kind rules.
 * @param id - model id as advertised by the provider.
 * @returns the media capability, `text` for a plain chat model, or undefined when unknown.
 */
function inferMediaKind(id: string): MediaKind | 'text' | undefined {
  if (/whisper|transcrib|\basr\b/i.test(id)) return 'asr'
  if (/image|dall|flux|seedream|imagen|t2i/i.test(id)) return 'image'
  if (/video|veo|sora|kling|seedance|t2v|i2v/i.test(id)) return 'video'
  if (/tts|speech|audio/i.test(id) || isMusic(id)) return isMusic(id) ? 'music' : 'audio'
  if (/chat|llm|gpt|gemini|claude|deepseek|qwen|glm|kimi|doubao|hunyuan/i.test(id)) {
    return /vision|vl|omni|multimodal|gpt-4o|gemini/i.test(id) ? 'vision' : 'text'
  }
  return undefined
}

/**
 * Collect media-capable models from the host model directory, which is the
 * provider/model list configured under Settings → Models.
 * @param ctx - host context exposing the llm service.
 * @returns one option list per media capability; empty when nothing matches.
 */
export async function hostMediaModels(ctx: Context): Promise<MediaLists> {
  const lists = emptyMedia()
  try {
    for (const provider of ctx.llm.listProviders()) {
      try {
        for (const item of await ctx.llm.listModels(provider.id)) {
          const kind = inferMediaKind(item.id)
          if (kind === undefined || kind === 'text') continue
          if (lists[kind].some(option => option.id === item.id)) continue
          lists[kind].push({ id: item.id, name: `${provider.name || provider.id} / ${item.name || item.id}` })
        }
      } catch {
        // One provider directory failing must not hide the others.
      }
    }
  } catch {
    // No model directory in this deployment: callers report that no model is configured.
  }
  return lists
}

/** Per-capability defaults configured in the platform model settings. */
function platformModelDefaults(ctx: Context): Record<string, string> {
  return (ctx.get('awbotdshPlatformModel') as { defaults?: () => Record<string, string> } | undefined)?.defaults?.() ?? {}
}

/**
 * Pick one model for a media capability from Settings → Models.
 * @param ctx - host context exposing the llm service.
 * @param kind - media capability the call needs.
 * @returns the platform-configured default or the first matching model; undefined when none is configured.
 */
export async function pickHostModel(ctx: Context, kind: MediaKind): Promise<string | undefined> {
  const preferred = platformModelDefaults(ctx)[kind]?.trim()
  if (preferred) return preferred
  const lists = await hostMediaModels(ctx)
  return lists[kind][0]?.id
}

/** Preselect the platform-configured text model when the catalog offers it. */
function textDefaultId(models: readonly ToolModelOption[], fallback: string, wanted: string | undefined): string {
  if (wanted === undefined) return fallback
  return models.find(option => option.id === wanted || option.id.endsWith(`|${wanted}`))?.id ?? fallback
}

/**
 * Catalog failure text for an unavailable or empty media directory.
 * URLs are stripped so the message never names a hardcoded host.
 * @param error - the underlying failure, when one was raised.
 * @returns a message that points the user at the model settings.
 */
function mediaDirectoryError(error?: Error): string {
  const reason = (error?.message ?? '').replace(/https?:\/\/\S+/gi, '').trim()
  const hint = '请到「设置 → 模型」检查已配置的模型与渠道'
  return reason ? `未发现可用的媒体模型（${reason}）：${hint}` : `未发现可用的媒体模型：${hint}`
}

async function textModels(ctx: Context): Promise<{ models: ToolModelOption[]; defaultText: ToolboxModelCatalog['defaultText'] }> {
  const models: ToolModelOption[] = []
  try {
    const rows = ctx.llm.listProviders()
    for (const provider of rows) {
      try {
        const listed = await ctx.llm.listModels(provider.id)
        for (const item of listed) {
          models.push({ id: `${provider.id}|${item.id}`, name: `${provider.name || provider.id} / ${item.name || item.id}` })
        }
      } catch {
        // 单个 provider 目录失败不影响其他 provider
      }
    }
  } catch {
    // 模型目录不可用时页面仍可跟随默认模型
  }
  let defaultText: ToolboxModelCatalog['defaultText'] = null
  try {
    const selection = ctx.agentDefaultModel.currentSelection()
    if (selection.provider && selection.model) defaultText = { provider: selection.provider, model: selection.model }
  } catch {
    // 默认模型服务未接入
  }
  return { models, defaultText }
}

/** Whether the host directory classified any model into a media picker. */
function hasMedia(lists: MediaLists): boolean {
  return MEDIA_KINDS.some(kind => lists[kind].length > 0)
}

/** Preselect the first listed option of every non-empty media kind. */
function mediaDefaults(lists: MediaLists): ToolboxModelCatalog['defaults'] {
  const defaults: ToolboxModelCatalog['defaults'] = {}
  for (const kind of MEDIA_KINDS) {
    const first = lists[kind][0]
    if (first !== undefined) defaults[kind] = first.id
  }
  return defaults
}

/**
 * Read every picker catalog the native tools page needs.
 * Text and media kinds both come from the host model directory (Settings → Models);
 * nothing is fetched from a separate media gateway here.
 * @param ctx - host context exposing the llm service.
 * @returns the picker catalog, with an error only when no media model was found.
 */
export async function toolboxModels(ctx: Context): Promise<ToolboxModelCatalog> {
  const text = await textModels(ctx)
  const textDefault = text.defaultText ? `${text.defaultText.provider}|${text.defaultText.model}` : (text.models[0]?.id ?? '')
  const platformDefaults = platformModelDefaults(ctx)
  const defaults: ToolboxModelCatalog['defaults'] = { text: textDefaultId(text.models, textDefault, platformDefaults.text) }
  const host = await hostMediaModels(ctx)
  const base = { text: text.models, defaultText: text.defaultText }
  if (hasMedia(host)) {
    Object.assign(defaults, mediaDefaults(host))
    for (const kind of MEDIA_KINDS) {
      const id = platformDefaults[kind]
      if (id !== undefined && host[kind].some(option => option.id === id)) defaults[kind] = id
    }
    return { ...base, ...host, defaults }
  }
  return { ...base, ...emptyMedia(), defaults, error: mediaDirectoryError() }
}
