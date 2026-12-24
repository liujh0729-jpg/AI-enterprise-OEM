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
  /** 宿主对模型的可读描述；未声明时缺省。 */
  readonly description?: string
  /** 已声明的输入模态；空表示宿主未声明。 */
  readonly inputModalities?: readonly string[]
  /** 上下文窗口（tokens）；宿主未声明时缺省。 */
  readonly contextWindow?: number
  /** 单次请求输出上限；宿主未声明时缺省。 */
  readonly maxTokens?: number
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
  /** Context capacity the host resolved, when it discloses one. */
  readonly contextWindow?: number
  /** Per-request output cap the host resolved, when it discloses one. */
  readonly maxTokens?: number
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

/**
 * Media capability whose default model can be resolved from the host catalog.
 * `repair` is included because 设置 → 模型 persists a default for it too, even
 * though the host directory has no picker list for it.
 */
export type ToolMediaKind = MediaKind | 'repair'

/** User-facing name of each media capability in picker labels and "configure a model" errors. */
export const MODEL_KIND_LABEL: Record<ToolMediaKind, string> = {
  image: '图片',
  video: '视频',
  audio: '语音',
  music: '音乐',
  asr: '字幕识别',
  vision: '视觉理解',
  embedding: '向量',
  enhance: '超清',
  repair: '分镜修复',
  threeD: '3D 模型',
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
export const MEDIA_KINDS: readonly MediaKind[] = ['image', 'video', 'audio', 'music', 'asr', 'vision', 'embedding', 'enhance', 'threeD']

/** Media pickers grouped by capability; every picker list is present, even when empty. */
export type MediaLists = Record<MediaKind, ToolModelOption[]>

function emptyMedia(): MediaLists {
  return { image: [], video: [], audio: [], music: [], asr: [], vision: [], embedding: [], enhance: [], threeD: [] }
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
  // 3D 生成模型（如 Hy3D / Hunyuan3D / Tripo / Meshy）在图片、视频之前归类，避免含 "3d" 的图片名误判。
  if (/hy3d|hunyuan3d|tripo|meshy|trellis|rodin|sf3d|stable[-_ ]?fast[-_ ]?3d|image[-_ ]?to[-_ ]?3d/i.test(id)) return 'threeD'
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
  // 宿主显式声明输入模态时，它是否证：只收文本的模型不可能是视觉模型，
  // 名字里的 vl/vision 不能盖过宿主声明。
  const declared = modalities.length > 0
  const acceptsImage = modalities.includes('image')
  if (declared && !acceptsImage) {
    const visionAt = capabilities.indexOf('vision')
    if (visionAt >= 0) {
      capabilities.splice(visionAt, 1)
      basis.splice(visionAt, 1)
    }
    return { capabilities, basis }
  }
  // 只有宿主显式声明图片输入时才补视觉能力；不按模型名猜测多模态。
  if (acceptsImage && !capabilities.includes('vision') && (kind === undefined || kind === 'text')) {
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
      readonly contextWindow?: number
      readonly maxTokens?: number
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
        ...(item.contextWindow === undefined ? {} : { contextWindow: item.contextWindow }),
        ...(item.maxTokens === undefined ? {} : { maxTokens: item.maxTokens }),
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
    const { capabilities, basis } = classifyCapabilities(record.modelId, record.inputModalities)
    // 文本列表收文本/视觉模型，以及名字无法归类的模型（宿主目录里的模型默认是聊天模型）；
    // 已明确归类为图像、视频、语音、音乐、识别的模型不能出现在「文案模型」这类选择里。
    const mediaOnly = capabilities.length > 0 && !capabilities.includes('text') && !capabilities.includes('vision')
    // 每个选项都带上宿主已声明的细节，消费方不必再回查目录。
    const details = {
      ...(record.description === undefined ? {} : { description: record.description }),
      inputModalities: record.inputModalities,
      ...(record.contextWindow === undefined ? {} : { contextWindow: record.contextWindow }),
      ...(record.maxTokens === undefined ? {} : { maxTokens: record.maxTokens }),
    }
    if (!mediaOnly) {
      text.push({ id: record.id, name: `${record.channel} / ${record.name}`, ...details })
    }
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
        ...details,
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

/**
 * Category keys of 设置 → 模型's default settings, as published by the
 * `awbotdshModelDefaults` service: every {@link ModelCategory} (the panel tabs
 * plus `asr`). `other` is display-only and never persisted, so it is not a key.
 */
export type ModelDefaultKind = ModelCategory

/** One category default: the channel (may be empty) and the model id. */
export interface ModelDefaultRef {
  readonly provider: string
  readonly model: string
}

/** Shape of the optional `awbotdshModelDefaults` Cordis service owned by 设置 → 模型. */
interface ModelDefaultsService {
  get(kind: ModelDefaultKind): ModelDefaultRef | null
}

/**
 * Read the optional `awbotdshModelDefaults` service.
 *
 * The service belongs to the client's model settings, not to this plugin: when
 * it is not installed (or its getter fails) there are no category defaults and
 * every caller falls back to the platform default.
 * @param ctx - host context.
 * @returns the service, or undefined when it is unavailable.
 */
export function modelDefaultsService(ctx: Context): ModelDefaultsService | undefined {
  try {
    return ctx.get('awbotdshModelDefaults') as ModelDefaultsService | undefined
  } catch {
    return undefined
  }
}

/**
 * One category default published by 设置 → 模型.
 * @param ctx - host context.
 * @param kind - category key.
 * @returns `{ provider, model }`, or undefined when unset/unavailable; an empty model means unset.
 */
export function clientModelDefaultOf(ctx: Context, kind: ModelDefaultKind): ModelDefaultRef | undefined {
  let value: ModelDefaultRef | null | undefined
  try {
    value = modelDefaultsService(ctx)?.get(kind)
  } catch {
    // 分类默认服务报错与未接入同义：该分类没有可继承的默认。
    value = undefined
  }
  const provider = (value?.provider ?? '').trim()
  const model = (value?.model ?? '').trim()
  return model ? { provider, model } : undefined
}

/**
 * Global default for one category as a submit value.
 *
 * 设置 → 模型's category default comes first, then the platform default. Text and
 * repair keep `provider|model` when a channel is known so the value matches a row
 * in the settings list.
 * @param ctx - host context.
 * @param kind - category key.
 * @returns the default value, or an empty string when no layer publishes one.
 */
export function globalDefaultOf(ctx: Context, kind: ModelDefaultKind): string {
  const own = clientModelDefaultOf(ctx, kind)
  if (own) return own.provider && (kind === 'text' || kind === 'repair') ? `${own.provider}|${own.model}` : own.model
  return (hostPlatformDefaults(ctx)[kind] ?? '').trim()
}

/**
 * Categories of 设置 → 模型 → 分类模型设置 that can hold a persisted default.
 *
 * The panel's `other` tab is display-only: it groups what the host directory
 * lists without a persisted category, so it is not a category here and can never
 * hold a default. `asr` has no tab of its own and belongs to the audio category,
 * but keeps its key because the media pickers still address subtitle
 * recognition by that name.
 */
export type ModelCategory = CapabilityKind | 'repair'

/**
 * Every defaults key, in panel tab order with `asr` last: the nine tabs
 * (image/video/audio/music/text/vision/repair/embedding/enhance) plus `asr`.
 * `other` is absent by design.
 */
const MODEL_CATEGORIES: readonly ModelCategory[] = ['image', 'video', 'audio', 'music', 'text', 'vision', 'repair', 'embedding', 'enhance', 'threeD', 'asr']

/**
 * Categories the platform model settings publishes a default for.
 * Music, repair, embedding and super-resolution have no platform default, so a
 * creation setting for them can only inherit the client's category default.
 */
const PLATFORM_DEFAULT_CATEGORIES: readonly ModelCategory[] = ['text', 'vision', 'image', 'video', 'audio']

/**
 * Keys 设置 → 模型 persists a default for: the nine panel tabs plus `asr`, which
 * shares the audio category but stays addressable. `other` is absent.
 */
export const MODEL_DEFAULT_CATEGORIES: readonly ModelCategory[] = MODEL_CATEGORIES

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
  readonly source: 'model-defaults' | 'agent-default' | 'platform' | ''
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
 *
 * Precedence per category: 设置 → 模型's `awbotdshModelDefaults` default, then the
 * platform model settings; text additionally prefers the host default selection,
 * which carries a channel. A category with any of those sources is inheritable
 * even when the platform publishes nothing for it (music, repair, embedding,
 * enhance). Anything the host cannot publish reads back as empty.
 * @param ctx - host context exposing the llm, default-model, platform and model-defaults bridges.
 * @returns one entry per settings category, never undefined.
 */
export function hostModelDefaults(ctx: Context): Record<ModelCategory, HostModelDefault> {
  const platform = hostPlatformDefaults(ctx)
  const defaults = {} as Record<ModelCategory, HostModelDefault>
  for (const category of MODEL_CATEGORIES) {
    const own = clientModelDefaultOf(ctx, category)
    const platformModel = PLATFORM_DEFAULT_CATEGORIES.includes(category) ? (platform[category] ?? '').trim() : ''
    const inheritable = own !== undefined || PLATFORM_DEFAULT_CATEGORIES.includes(category)
    if (own) {
      const keyed = own.provider && (category === 'text' || category === 'repair')
      defaults[category] = {
        model: own.model,
        provider: own.provider,
        value: keyed ? `${own.provider}|${own.model}` : own.model,
        source: 'model-defaults',
        inheritable,
      }
    } else if (platformModel) {
      defaults[category] = { model: platformModel, provider: '', value: platformModel, source: 'platform', inheritable }
    } else {
      defaults[category] = { model: '', provider: '', value: '', source: '', inheritable }
    }
  }
  // 文本默认来自宿主「设置 → 模型」的选择（带渠道），比平台模型 id 更完整；
  // 但「设置 → 模型」的分类默认更具体，已有时不再被它覆盖。
  const agent = defaults.text.source === 'model-defaults' ? null : hostTextSelection(ctx)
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
 * @returns the model id (`provider|model` for text and repair), or an empty string when unset.
 */
export function creationDefaultOf(settings: DramaSettings, kind: ModelDefaultKind): string {
  if (kind === 'text') {
    const text = settings.textSelection
    return text?.provider && text.model ? `${text.provider}|${text.model}` : ''
  }
  if (kind === 'repair') {
    const repair = settings.repairSelection
    return repair?.provider && repair.model ? `${repair.provider}|${repair.model}` : ''
  }
  if (kind === 'vision') return (settings.visionSelection?.model ?? '').trim()
  if (kind === 'image') return settings.imageModel.trim()
  if (kind === 'video') return settings.videoModel.trim()
  if (kind === 'audio') return settings.ttsModel.trim()
  if (kind === 'music') return settings.musicModel.trim()
  if (kind === 'embedding') return settings.embeddingModel.trim()
  if (kind === 'enhance') return settings.enhanceModel.trim()
  if (kind === 'threeD') return settings.model3dModel.trim()
  // 字幕识别没有创作专属默认，只能跟随宿主目录。
  return ''
}

/**
 * Pick one model for a capability from Settings → Models.
 *
 * The global layer is 设置 → 模型's category default first, then the platform
 * default; a configured directory alone does not preselect anything, matching
 * "no default until the user chooses one".
 * @param ctx - host context exposing the model-default and platform services.
 * @param kind - capability the call needs.
 * @returns the configured default; undefined when no layer publishes one.
 */
export function pickHostModel(ctx: Context, kind: ModelDefaultKind): string | undefined {
  const preferred = globalDefaultOf(ctx, kind)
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
 * 显式 → 创作默认 → 全局默认（`awbotdshModelDefaults` 分类默认先于平台默认）；
 * 三者都没有时返回 `undefined`，由调用方抛统一的 {@link missingModelError}。
 * 这里**从不**回退到目录里的第一个模型。
 * @param settings - 创作设置；缺省即没有创作默认。
 * @param kind - 需要的能力。
 * @param explicit - 调用方/节点给出的显式模型。
 * @param global - 已解析的全局默认（见 {@link globalDefaultOf}）。
 * @returns 命中的模型与来源层，或 undefined。
 */
export function modelChoiceOf(
  settings: DramaSettings | undefined,
  kind: ModelDefaultKind,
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
