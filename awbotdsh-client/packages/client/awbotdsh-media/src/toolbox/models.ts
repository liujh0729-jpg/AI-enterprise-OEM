import type { Context } from '@deepseek-ai/cordis'
import type { CapabilityKind, ModelRef } from '../contract/model.js'
import type { DramaSettings } from '../types.js'

/** Selector badge advertised by the host catalog for one model. */
export interface ToolModelBadge {
  readonly text: string
  readonly tone: string
}

/**
 * 一条能力判定的依据（ARCHITECTURE.md §4.5）：
 * `input-modalities` 是宿主声明的模态，`model-id` 只是 id 正则归类的兜底。
 */
export type CapabilityBasis = 'input-modalities' | 'model-id'

/** One selectable model in a toolbox picker. */
export interface ToolModelOption {
  readonly id: string
  readonly name: string
  /** Provider route id; filled from the host catalog when listed for media pickers. */
  readonly provider?: string
  /** Provider display name a picker shows as the model's channel. */
  readonly channel?: string
  /** Provider-authored badge, when the catalog advertises one. */
  readonly badge?: ToolModelBadge
  /** 该能力为什么落在这个模型上；缺省表示宿主与 id 都没给出依据。 */
  readonly basis?: CapabilityBasis
}

/** One model as advertised by the host directory, with its channel. */
export interface HostModelRecord {
  /** Directory-wide key: `provider|model`. */
  readonly id: string
  /** Model id the provider accepts. */
  readonly modelId: string
  readonly name: string
  /** Provider route id. */
  readonly provider: string
  /** Provider display name, shown as the channel. */
  readonly channel: string
  readonly description?: string
  /** Modalities the host declared; empty means undeclared, not unsupported. */
  readonly inputModalities: readonly string[]
  readonly badge?: ToolModelBadge
}

export interface HostModelChannel {
  readonly id: string
  readonly name: string
  readonly modelCount: number
}

/**
 * The host model directory after one traversal. Failures are reported instead of
 * thrown, so callers can keep working with whatever providers did answer.
 */
export interface HostModelDirectory {
  readonly records: readonly HostModelRecord[]
  readonly channels: readonly HostModelChannel[]
  /** Provider-listing failure text; empty when the directory answered. */
  readonly error: string
}

function isMusic(id: string): boolean {
  return /music|minimax|suno|udio/i.test(id)
}

/**
 * Media capability a picker or a media call needs. `text` stays separate: it is
 * chosen from the host default selection, never classified out of a model id.
 */
export type MediaKind = Exclude<CapabilityKind, 'text'>

/** Media capability whose default model can be resolved from the host catalog. */
export type ToolMediaKind = 'image' | 'video' | 'audio' | 'music' | 'asr' | 'vision'

/** User-facing name of each media capability in picker labels and "configure a model" errors. */
export const MODEL_KIND_LABEL: Record<ToolMediaKind, string> = {
  image: '图片',
  video: '视频',
  audio: '语音',
  music: '音乐',
  asr: '字幕识别',
  vision: '视觉理解',
}

/**
 * One shared "no model configured" failure. The toolbox picker and the media
 * stages both report a missing model with this exact text, so the same missing
 * configuration never surfaces as two different messages.
 * @param kind - media capability that has no model.
 * @returns the guidance message pointing at Settings → Models.
 */
export function missingModelError(kind: ToolMediaKind): string {
  const label = MODEL_KIND_LABEL[kind]
  return `还没有可用的${label}模型：请到「设置 → 模型」添加并选择一个${label}模型后重试`
}

/** Every media capability, in picker order. */
export const MEDIA_KINDS: readonly MediaKind[] = ['image', 'video', 'audio', 'music', 'asr', 'vision', 'embedding', 'enhance']

/** Media pickers grouped by capability; every picker list is present, even when empty. */
export type MediaLists = Record<MediaKind, ToolModelOption[]>

function emptyMedia(): MediaLists {
  return { image: [], video: [], audio: [], music: [], asr: [], vision: [], embedding: [], enhance: [] }
}

/**
 * Read the display text of a catalog badge; localized entries prefer Chinese,
 * then English. Anything that is not a string reads as absent.
 * @param value - badge text as advertised (a string or a locale map).
 * @returns the chosen text, or an empty string.
 */
function badgeText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return ''
  const record = value as Record<string, unknown>
  for (const locale of ['zh-CN', 'zh', 'en']) {
    const text = record[locale]
    if (typeof text === 'string' && text.trim()) return text.trim()
  }
  return ''
}

/**
 * Normalize the host badge into a picker-friendly label.
 * @param value - `{ text, tone }` as advertised by the model catalog.
 * @returns `{ text, tone }` with a non-empty text, or undefined when the model has no badge.
 */
export function toolModelBadge(value: unknown): ToolModelBadge | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const text = badgeText(record.text)
  if (!text) return undefined
  const tone = typeof record.tone === 'string' && record.tone.trim() ? record.tone.trim() : 'neutral'
  return { text, tone }
}

/**
 * Classify one model id into a media capability, mirroring the AIPDD kind rules.
 * Only id text is consulted; the catalog never claims a capability the host
 * did not advertise through the model id or its input modalities.
 * @param id - model id as advertised by the provider.
 * @returns the media capability, `text` for a plain chat model, or undefined when unknown.
 */
export function classifyModelId(id: string): MediaKind | 'text' | undefined {
  // Embedding ids often contain "text" ("text-embedding-3"), so classify them first.
  if (/embed/i.test(id)) return 'embedding'
  // Super-resolution/enhancement models may be image or video based, so classify them before media.
  if (/upscale|super[-_ ]?res|enhance|martencode|topaz|seedvr|esrgan/i.test(id)) return 'enhance'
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
 * 一个模型在宿主目录里得到的能力与逐项依据（能力判定的唯一实现）。
 *
 * 宿主声明的输入模态优先；只有宿主没声明（或声明为文本输入）时才让 id 归类兜底，
 * 且每条能力都带 `basis`，界面与工具结果都能说明依据。宿主与 id 都没给出依据时返回空。
 * @param modelId - provider 接受的模型 id。
 * @param modalities - 宿主声明的输入模态。
 * @returns 能力列表与同序依据列表。
 */
export function classifyCapabilities(
  modelId: string,
  modalities: readonly string[],
): { capabilities: CapabilityKind[]; basis: CapabilityBasis[] } {
  const kind = classifyModelId(modelId)
  const capabilities: CapabilityKind[] = kind === undefined ? [] : [kind]
  const basis: CapabilityBasis[] = kind === undefined ? [] : ['model-id']
  // 只有宿主显式声明图片输入时才补视觉能力；不按模型名猜测多模态。
  if (modalities.includes('image') && !capabilities.includes('vision') && (kind === undefined || kind === 'text')) {
    capabilities.push('vision')
    basis.push('input-modalities')
  }
  return { capabilities, basis }
}

/**
 * Traverse the host model directory once: provider routes, their models and
 * the channel counts. A failing provider is skipped; a failing directory
 * returns its message so callers can explain the empty catalog.
 * @param ctx - host context exposing the llm service.
 * @returns every model the host advertises, plus per-channel counts.
 */
export async function readHostModels(ctx: Context): Promise<HostModelDirectory> {
  const records: HostModelRecord[] = []
  const channels: HostModelChannel[] = []
  let error = ''
  let providers: readonly { readonly id: string; readonly name?: string }[] = []
  try {
    providers = ctx.llm.listProviders()
  } catch (raised) {
    error = raised instanceof Error ? raised.message : String(raised)
  }
  for (const provider of providers) {
    const channel = provider.name || provider.id
    let listed: readonly {
      readonly id: string
      readonly name?: string
      readonly description?: string
      readonly inputModalities?: readonly string[]
      readonly badge?: unknown
    }[] = []
    try {
      listed = await ctx.llm.listModels(provider.id)
    } catch {
      // One channel failing must not hide the models of the others.
      listed = []
    }
    for (const item of listed) {
      const badge = toolModelBadge(item.badge)
      records.push({
        id: `${provider.id}|${item.id}`,
        modelId: item.id,
        name: item.name || item.id,
        provider: provider.id,
        channel,
        ...(item.description ? { description: item.description } : {}),
        inputModalities: [...(item.inputModalities ?? [])],
        ...(badge === undefined ? {} : { badge }),
      })
    }
    channels.push({ id: provider.id, name: channel, modelCount: listed.length })
  }
  return { records, channels, error }
}

/**
 * 单源模型目录：一次宿主遍历产出的记录、渠道、按能力分组的可选项与文本默认。
 *
 * 四个目录接口（`/models`、`/model-catalog`、`/media-models`、`/tools/models`）
 * 都从这份快照投影，不再各自遍历宿主目录、也不各自实现能力判定。
 */
export interface ModelDirectory {
  readonly records: readonly HostModelRecord[]
  readonly channels: readonly HostModelChannel[]
  /** 按媒体能力分组的可选项；能力与 `basis` 都来自宿主目录。 */
  readonly pickers: Readonly<Record<MediaKind, readonly ToolModelOption[]>>
  /** 文本模型可选项：提交值为 `provider|model`。 */
  readonly text: readonly ToolModelOption[]
  /** 宿主「设置 → 模型」的文本默认选择。 */
  readonly textSelection: ModelRef | null
  /** provider 目录读取失败文本；空串表示目录已应答。 */
  readonly error: string
}

/**
 * Read the single-source model directory shared by every catalog endpoint.
 * Classification happens here once, so no consumer re-implements capability
 * rules and no consumer can fall back to "the first model in the directory".
 * @param ctx - host context exposing the llm service.
 * @returns records, channels, pickers and the host text selection.
 */
export async function readModelDirectory(ctx: Context): Promise<ModelDirectory> {
  const directory = await readHostModels(ctx)
  const pickers = emptyMedia()
  const text: ToolModelOption[] = []
  for (const record of directory.records) {
    text.push({ id: record.id, name: `${record.channel} / ${record.name}` })
    const { capabilities, basis } = classifyCapabilities(record.modelId, record.inputModalities)
    for (const [index, capability] of capabilities.entries()) {
      if (capability === 'text') continue
      const list = pickers[capability]
      // 一个模型在一个能力列表里只出现一次。
      if (list.some(option => option.id === record.modelId)) continue
      const reason = basis[index]
      list.push({
        id: record.modelId,
        name: `${record.channel} / ${record.name}`,
        provider: record.provider,
        channel: record.channel,
        ...(record.badge === undefined ? {} : { badge: record.badge }),
        ...(reason === undefined ? {} : { basis: reason }),
      })
    }
  }
  return {
    records: directory.records,
    channels: directory.channels,
    pickers,
    text,
    textSelection: hostTextSelection(ctx),
    error: directory.error,
  }
}

/**
 * Collect media-capable models from the host model directory, which is the
 * provider/model list configured under Settings → Models.
 * @param ctx - host context exposing the llm service.
 * @returns one option list per media capability; empty when nothing matches.
 * @deprecated 直接用 {@link readModelDirectory} 的 `pickers`，避免二次遍历目录。
 */
export async function hostMediaModels(ctx: Context): Promise<MediaLists> {
  const directory = await readModelDirectory(ctx)
  return { ...emptyMedia(), ...directory.pickers } as MediaLists
}

/** Per-capability defaults configured in the platform model settings. */
export function hostPlatformDefaults(ctx: Context): Record<string, string> {
  return (ctx.get('awbotdshPlatformModel') as { defaults?: () => Record<string, string> } | undefined)?.defaults?.() ?? {}
}

/** Categories of 设置 → 模型 → 分类模型设置, in panel order. */
export type ModelCategory = CapabilityKind

/** Every category, so the panel never has to guess which ones inherit. */
const MODEL_CATEGORIES: readonly ModelCategory[] = ['image', 'video', 'audio', 'music', 'text', 'vision', 'embedding', 'enhance']

/**
 * Categories the platform model settings publishes a default for.
 * Music, embedding and super-resolution have no platform default, so a
 * creation setting for them can never inherit one.
 */
const PLATFORM_DEFAULT_CATEGORIES: readonly ModelCategory[] = ['text', 'vision', 'image', 'video', 'audio']

/**
 * One host/platform default a creation setting may inherit.
 * The creation settings stay the plugin's own copy; this is read-only host state.
 */
export interface HostModelDefault {
  /** Model id; text and vision rows keep the `provider|model` row value as well. */
  readonly model: string
  readonly provider: string
  /** Value that matches a row in the settings list (`provider|model` for text). */
  readonly value: string
  /** Host reading that produced the default; empty when the host has none. */
  readonly source: 'agent-default' | 'platform' | ''
  /** Whether this category can inherit a host default at all. */
  readonly inheritable: boolean
}

/** Default text selection of 设置 → 模型, or null when the host service is unavailable. */
export function hostTextSelection(ctx: Context): ModelRef | null {
  try {
    const selection = ctx.agentDefaultModel.currentSelection()
    const provider = selection.provider.trim()
    const model = selection.model.trim()
    return provider && model ? { provider, model } : null
  } catch {
    // 默认模型服务未接入：该分类没有可继承的全局默认
    return null
  }
}

/**
 * Host-side per-category defaults the creation settings inherit when they are empty.
 * Text comes from the host default selection, the media kinds from the platform
 * model settings; anything the host cannot publish reads back as empty.
 * @param ctx - host context exposing the llm, default-model and platform bridges.
 * @returns one entry per settings category, never undefined.
 */
export function hostModelDefaults(ctx: Context): Record<ModelCategory, HostModelDefault> {
  const platform = hostPlatformDefaults(ctx)
  const defaults = {} as Record<ModelCategory, HostModelDefault>
  for (const category of MODEL_CATEGORIES) {
    const inheritable = PLATFORM_DEFAULT_CATEGORIES.includes(category)
    const model = inheritable ? (platform[category] ?? '').trim() : ''
    defaults[category] = model
      ? { model, provider: '', value: model, source: 'platform', inheritable }
      : { model: '', provider: '', value: '', source: '', inheritable }
  }
  // 文本默认来自宿主「设置 → 模型」的选择（带渠道），比平台下发的模型 id 更完整。
  const agent = hostTextSelection(ctx)
  if (agent) {
    defaults.text = {
      model: agent.model,
      provider: agent.provider,
      value: `${agent.provider}|${agent.model}`,
      source: 'agent-default',
      inheritable: true,
    }
  }
  return defaults
}

/**
 * The creation plugin's own default for one category, read from its settings.
 * @param settings - creation settings; an empty field means "inherit the host default".
 * @param kind - settings category (or picker kind) to read.
 * @returns the model id (`provider|model` for text), or an empty string when unset.
 */
export function creationDefaultOf(settings: DramaSettings, kind: MediaKind | 'text'): string {
  if (kind === 'text') {
    const text = settings.textSelection
    return text?.provider && text.model ? `${text.provider}|${text.model}` : ''
  }
  if (kind === 'vision') return (settings.visionSelection?.model ?? '').trim()
  if (kind === 'image') return settings.imageModel.trim()
  if (kind === 'video') return settings.videoModel.trim()
  if (kind === 'audio') return settings.ttsModel.trim()
  if (kind === 'music') return settings.musicModel.trim()
  if (kind === 'embedding') return settings.embeddingModel.trim()
  if (kind === 'enhance') return settings.enhanceModel.trim()
  // 字幕识别没有创作专属默认，只能跟随宿主目录。
  return ''
}

/**
 * Pick one model for a media capability from Settings → Models.
 * Only an explicit platform default is used; a configured directory alone does
 * not preselect anything, matching "no default until the user chooses one".
 * @param ctx - host context exposing the llm service.
 * @param kind - media capability the call needs.
 * @returns the platform-configured default; undefined when the user has none.
 */
export function pickHostModel(ctx: Context, kind: MediaKind): string | undefined {
  const preferred = hostPlatformDefaults(ctx)[kind]?.trim()
  return preferred || undefined
}

/** One resolved model plus the layer that produced it. */
export interface ModelChoice {
  /** Model id to send with the request (`provider|model` when the layer carries a channel). */
  readonly model: string
  /** `explicit` 调用方给出；`creation` 创作设置默认；`global` 宿主/平台默认。 */
  readonly source: 'explicit' | 'creation' | 'global'
}

/**
 * 解析一次调用实际使用的模型（ARCHITECTURE.md §4.2 的固定顺序）。
 *
 * 显式 → 创作默认 → 全局默认；三者都没有时返回 `undefined`，由调用方抛统一的
 * {@link missingModelError}。这里**从不**回退到目录里的第一个模型。
 * @param settings - 创作设置；缺省即没有创作默认。
 * @param kind - 需要的能力。
 * @param explicit - 调用方/节点给出的显式模型。
 * @param global - 宿主或平台发布的全局默认。
 * @returns 命中的模型与来源层，或 undefined。
 */
export function modelChoiceOf(
  settings: DramaSettings | undefined,
  kind: MediaKind,
  explicit?: string,
  global?: string,
): ModelChoice | undefined {
  const requested = (explicit ?? '').trim()
  if (requested) return { model: requested, source: 'explicit' }
  const creation = settings === undefined ? '' : creationDefaultOf(settings, kind).trim()
  if (creation) return { model: creation, source: 'creation' }
  const inherited = (global ?? '').trim()
  if (inherited) return { model: inherited, source: 'global' }
  return undefined
}

/**
 * 把提交值解析成契约里的 {@link ModelRef}：优先 `<provider>|<model>`，
 * 其次 `<provider>:<model>`；只有模型 id 时用调用方给出的渠道/路由兜底。
 * @param value - 模型提交值。
 * @param fallbackProvider - 没有 provider 前缀时的路由 id（例如 `aipdd` 或 `local`）。
 * @returns 契约形状的模型引用。
 */
export function modelRefOf(value: string, fallbackProvider: string): ModelRef {
  const raw = value.trim()
  const bar = raw.indexOf('|')
  if (bar > 0 && bar < raw.length - 1) return { provider: raw.slice(0, bar), model: raw.slice(bar + 1) }
  const colon = raw.indexOf(':')
  if (colon > 0 && colon < raw.length - 1) return { provider: raw.slice(0, colon), model: raw.slice(colon + 1) }
  return { provider: fallbackProvider, model: raw }
}
