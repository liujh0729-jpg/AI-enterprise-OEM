/**
 * 创作模型目录：把宿主「设置 → 模型」里的 provider/模型聚合成**一份**目录快照，
 * 供四个目录接口（`/models`、`/model-catalog`、`/media-models`、`/tools/models`）
 * 与面板、节点、工具共用（ARCHITECTURE.md §4.5、§5.2）。
 *
 * 能力与渠道只来自宿主目录：宿主声明的 `inputModalities` 优先，id 正则归类只作为
 * 带 `basis` 的兜底；尺寸、分辨率、质量一律标 `source: 'default'`，不声称模型声明过。
 *
 * @module model-catalog
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CapabilityKind, ModelRef } from '../contract/model.js'
import type { DramaSettings } from '../types.js'
import {
  classifyCapabilities,
  creationDefaultOf,
  globalDefaultOf,
  hostModelDefaults,
  MEDIA_KINDS,
  missingModelError,
  MODEL_DEFAULT_CATEGORIES,
  modelRefOf,
  readModelDirectory,
  type CapabilityBasis,
  type HostModelDefault,
  type MediaKind,
  type ModelCategory,
  type ModelChoice,
  type ToolMediaKind,
  type ToolModelBadge,
  type ToolModelOption,
} from '../toolbox/models.js'

/** 目录里出现的能力分类；顺序即面板展示顺序。 */
export type CatalogCapability = CapabilityKind

export type { CapabilityBasis }

/** 每条模型记录的能力来源，便于界面区分 id 归类与宿主声明的模态。 */
export type CatalogEntryBasis = CapabilityBasis

/** 一个来源为宿主目录的模型，附带按事实推出的能力分类。 */
export interface ModelCatalogEntry {
  /** 目录内唯一键：`provider|模型 id`。 */
  id: string
  /** provider 接受的原模型 id。 */
  modelId: string
  /** 契约引用：`{ provider, model }`（ARCHITECTURE.md §4.5）。 */
  ref: ModelRef
  name: string
  /** provider 路由 id。 */
  provider: string
  /** provider 展示名，即「渠道」。 */
  channel: string
  description?: string
  /** 宿主声明的输入模态；空数组表示宿主未声明，不代表模型不支持。 */
  inputModalities: readonly string[]
  badge?: ToolModelBadge
  /** 宿主解析出的上下文容量；未声明时缺省。 */
  contextWindow?: number
  /** 单次请求输出上限；未声明时缺省。 */
  maxTokens?: number
  capabilities: readonly CatalogCapability[]
  /** 每个能力的判定依据。 */
  capabilityBasis: readonly CapabilityBasis[]
  /** 本记录来自宿主模型目录，不是本插件编造。 */
  source: 'host'
}

/** 目录建议项：只表示本插件给出的默认值，不代表模型声明。 */
export interface CatalogOption {
  readonly id: string
  readonly label: string
  /** 永远为 `default`：该值来自目录建议而非模型能力声明。 */
  readonly source: 'default'
  /** 图片尺寸建议的参考正方形边长（像素），仅作展示提示。 */
  readonly pixels?: number
}

/** 一个 capability 分类下命中的模型键。 */
export interface CatalogCategoryGroup {
  readonly kind: CatalogCapability
  readonly label: string
  readonly modelIds: readonly string[]
}

/** 一个宿主渠道及其模型数量。 */
export interface CatalogChannel {
  readonly id: string
  readonly name: string
  readonly modelCount: number
}

/** 目录默认与宿主默认的合并结果。 */
export interface CatalogDefaults {
  /** 宿主「设置 → 模型」/平台下发的分类默认（只读）。 */
  readonly global: Record<ModelCategory, HostModelDefault>
  /** 创作设置里显式选择的分类默认；空串表示继承全局默认。 */
  readonly creation: Record<ModelCategory, string>
}

/**
 * 统一目录响应：四个目录接口共享的**唯一**目录形状。
 *
 * 旧接口字段（`providers`、`defaults`、`text`、`media` 等）由
 * {@link modelsLegacyFields} / {@link mediaLegacyFields} / {@link toolboxLegacyFields}
 * 叠加在本形状之上，保留兼容而不各自遍历宿主目录。
 */
export interface ModelCatalogPayload {
  readonly channels: readonly CatalogChannel[]
  readonly models: readonly ModelCatalogEntry[]
  readonly categories: readonly CatalogCategoryGroup[]
  /** 创作/全局分类默认；旧 `/model-catalog` 里的 `defaults` 见 {@link CapabilityCatalogPayload}。 */
  readonly modelDefaults: CatalogDefaults
  readonly resolutionOptions: {
    readonly image: readonly CatalogOption[]
    readonly video: readonly CatalogOption[]
  }
  readonly imageSizeOptions: readonly CatalogOption[]
  readonly qualityOptions: readonly CatalogOption[]
  /** 尺寸/分辨率/质量建议的统一来源标记。 */
  readonly optionSource: 'default'
  /** 按媒体能力分组的可选项（含渠道与 `basis`），工具页与媒体目录共用。 */
  readonly pickers: Readonly<Record<MediaKind, readonly ToolModelOption[]>>
  /** 文本模型可选项；`id` 为 `provider|model`。 */
  readonly textModels: readonly ToolModelOption[]
  /** 宿主「设置 → 模型」的文本默认选择；没有文本服务时为 null。 */
  readonly textSelection: ModelRef | null
  /** 目录完全不可用时的引导文案；有模型时不出现。 */
  readonly error?: string
}

/**
 * `GET /api/drama/model-catalog` 的响应：统一目录 + 旧字段 `defaults`。
 * `defaults` 与 `modelDefaults` 同值，仅保留旧调用方的读法。
 */
export interface CapabilityCatalogPayload extends ModelCatalogPayload {
  readonly defaults: CatalogDefaults
}

/**
 * 面板顺序的分类列表，用于目录里的能力分组。
 *
 * 只取真正的能力分类：`repair` 是设置里的默认分类而不是目录能力，`asr` 在面板归入
 * `other`（音频分类）展示，因此两者都不在这里出现。默认值的键见
 * `MODEL_DEFAULT_CATEGORIES`。
 */
const CATEGORIES: readonly CatalogCapability[] = MODEL_DEFAULT_CATEGORIES
  .filter((kind): kind is CatalogCapability => kind !== 'repair' && kind !== 'asr')

/** 能力分类的中文标签。 */
const CAPABILITY_LABEL: Record<CatalogCapability, string> = {
  text: '文本',
  image: '图片',
  video: '视频',
  audio: '语音',
  music: '音乐',
  asr: '字幕识别',
  vision: '视觉理解',
  embedding: '向量',
  enhance: '超清增强',
  threeD: '3D 模型',
}

const IMAGE_SIZES: readonly CatalogOption[] = [
  { id: '0.5K', label: '0.5K', source: 'default', pixels: 512 },
  { id: '1K', label: '1K', source: 'default', pixels: 1024 },
  { id: '2K', label: '2K', source: 'default', pixels: 2048 },
  { id: '4K', label: '4K', source: 'default', pixels: 4096 },
]

const VIDEO_RESOLUTIONS: readonly CatalogOption[] = [
  { id: '480p', label: '480p', source: 'default' },
  { id: '720p', label: '720p', source: 'default' },
  { id: '1080p', label: '1080p', source: 'default' },
]

const IMAGE_QUALITIES: readonly CatalogOption[] = [
  { id: 'standard', label: '标准', source: 'default' },
  { id: 'high', label: '高清', source: 'default' },
]

/**
 * 图片尺寸的目录默认建议（0.5K/1K/2K/4K）。
 * @returns 复制后的建议列表，每项 `source: 'default'`。
 */
export function imageSizeOptions(): CatalogOption[] {
  return IMAGE_SIZES.map(option => ({ ...option }))
}

/**
 * 图片质量的目录默认建议（standard/high）。
 * @returns 复制后的建议列表，每项 `source: 'default'`。
 */
export function qualityOptions(): CatalogOption[] {
  return IMAGE_QUALITIES.map(option => ({ ...option }))
}

/**
 * 按分类给出分辨率建议：图片复用尺寸建议，视频给 480p/720p/1080p。
 * 这些值只是目录默认，不代表任何模型声明支持它们。
 * @param kind - `image` 或 `video`。
 * @returns 该分类的建议列表。
 */
export function modelResolutionOptions(kind: 'image' | 'video'): CatalogOption[] {
  return kind === 'image' ? imageSizeOptions() : VIDEO_RESOLUTIONS.map(option => ({ ...option }))
}

/** 目录不可用时的统一引导文案：去掉硬编码域名，只指向设置入口。 */
function directoryErrorOf(error: string): string {
  const reason = error.replace(/https?:\/\/\S+/gi, '').trim()
  const hint = '请到「设置 → 模型」检查已配置的模型与渠道'
  return reason ? `未发现可用模型（${reason}）：${hint}` : `未发现可用模型：${hint}`
}

/** 工具页的媒体目录告警：只在没有任何媒体模型时出现。 */
function mediaDirectoryError(error?: string): string {
  const reason = (error ?? '').replace(/https?:\/\/\S+/gi, '').trim()
  const hint = '请到「设置 → 模型」检查已配置的模型与渠道'
  return reason ? `未发现可用的媒体模型（${reason}）：${hint}` : `未发现可用的媒体模型：${hint}`
}

/**
 * 聚合宿主模型目录与能力分类，并附上目录默认与创作/全局默认。
 * @param ctx - 宿主上下文，暴露 `llm` 目录、平台默认与默认模型服务。
 * @param settings - 创作设置；缺省时创作默认全部为空（纯继承全局）。
 * @returns 完整的能力目录响应（统一目录 + 旧字段 `defaults`）。
 */
export async function buildModelCatalog(ctx: Context, settings?: DramaSettings): Promise<CapabilityCatalogPayload> {
  const directory = await readModelDirectory(ctx)
  const models: ModelCatalogEntry[] = directory.records.map((record) => {
    const { capabilities, basis } = classifyCapabilities(record.modelId, record.inputModalities)
    return {
      id: record.id,
      modelId: record.modelId,
      ref: { provider: record.provider, model: record.modelId },
      name: record.name,
      provider: record.provider,
      channel: record.channel,
      ...(record.description ? { description: record.description } : {}),
      inputModalities: record.inputModalities,
      ...(record.badge === undefined ? {} : { badge: record.badge }),
      ...(record.contextWindow === undefined ? {} : { contextWindow: record.contextWindow }),
      ...(record.maxTokens === undefined ? {} : { maxTokens: record.maxTokens }),
      capabilities,
      capabilityBasis: basis,
      source: 'host',
    }
  })
  const channels: CatalogChannel[] = directory.channels.map(channel => ({ ...channel }))
  const categories: CatalogCategoryGroup[] = CATEGORIES.map(kind => ({
    kind,
    label: CAPABILITY_LABEL[kind],
    modelIds: models.filter(model => model.capabilities.includes(kind)).map(model => model.id),
  }))
  const creation = {} as Record<ModelCategory, string>
  for (const category of MODEL_DEFAULT_CATEGORIES) {
    creation[category] = settings === undefined ? '' : creationDefaultOf(settings, category)
  }
  const modelDefaults: CatalogDefaults = { global: hostModelDefaults(ctx), creation }
  return {
    channels,
    models,
    categories,
    modelDefaults,
    defaults: modelDefaults,
    resolutionOptions: {
      image: modelResolutionOptions('image'),
      video: modelResolutionOptions('video'),
    },
    imageSizeOptions: imageSizeOptions(),
    qualityOptions: qualityOptions(),
    optionSource: 'default',
    pickers: directory.pickers,
    textModels: directory.text,
    textSelection: directory.textSelection,
    ...(models.length === 0 ? { error: directoryErrorOf(directory.error) } : {}),
  }
}

/** `/api/drama/models` 的旧字段：`providers` 是「设置 → 模型」的树形读法。 */
export interface ModelsLegacyFields {
  readonly providers: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly models: ReadonlyArray<{ readonly id: string; readonly name: string }>
  }>
  readonly defaultSelection: ModelRef | null
  readonly selected: unknown
}

/**
 * 从统一目录投影 `/api/drama/models` 的旧字段（不重新遍历宿主目录）。
 * @param payload - 统一目录响应。
 * @param selected - 旧字段 `selected` 的取值（创作设置的文本选择）。
 * @returns `providers`、`defaultSelection`、`selected`。
 */
export function modelsLegacyFields(payload: CapabilityCatalogPayload, selected: unknown): ModelsLegacyFields {
  const providers = payload.channels.map(channel => ({
    id: channel.id,
    name: channel.name,
    models: payload.models
      .filter(record => record.provider === channel.id)
      .map(record => ({ id: record.modelId, name: record.name })),
  }))
  return { providers, defaultSelection: payload.textSelection, selected }
}

/** `/api/drama/media-models` 的旧字段。 */
export interface MediaLegacyFields {
  /** 旧字段 `text` 是文本默认选择；文本模型列表见 `textModels`。 */
  readonly text: ModelRef | null
  readonly media: { readonly groups: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>> }
  readonly selected: unknown
  readonly error?: string
}

/**
 * 从统一目录投影 `/api/drama/media-models` 的旧字段。
 * @param payload - 统一目录响应。
 * @param selected - 旧字段 `selected` 的取值（仅 HTTP 适配器需要，工具结果不得携带）。
 * @returns 兼容旧面板的 `text`、`media.groups`、`selected` 与空目录告警。
 */
export function mediaLegacyFields(payload: CapabilityCatalogPayload, selected: unknown): MediaLegacyFields {
  const groups: Record<string, Array<Record<string, unknown>>> = {}
  for (const kind of MEDIA_KINDS) {
    const options = payload.pickers[kind]
    if (options.length === 0) continue
    groups[kind] = options.map(option => ({
      id: option.id,
      name: option.name,
      ...(option.provider === undefined ? {} : { provider: option.provider }),
      ...(option.channel === undefined ? {} : { channel: option.channel }),
      ...(option.badge === undefined ? {} : { badge: option.badge }),
      ...(option.basis === undefined ? {} : { basis: option.basis }),
    }))
  }
  // 文本模型也在 groups.text 里：面板的模型下拉都走同一套取列表逻辑，缺了它文本选择永远为空。
  // 选项细节（提供商、渠道、徽标、依据、模态、上下文）整条保留，缺值才省字段。
  if (payload.textModels.length > 0) {
    groups.text = payload.textModels.map(option => ({ ...option }))
  }
  const empty = Object.keys(groups).length === 0
  return {
    text: payload.textSelection,
    media: { groups },
    selected,
    ...(empty ? { error: mediaDirectoryError(payload.error) } : {}),
  }
}

/** `/api/drama/tools/models` 的响应：统一目录 + 工具页旧字段。 */
export interface ToolboxCatalogPayload extends Omit<CapabilityCatalogPayload, 'defaults'> {
  readonly text: readonly ToolModelOption[]
  readonly image: readonly ToolModelOption[]
  readonly video: readonly ToolModelOption[]
  readonly audio: readonly ToolModelOption[]
  readonly music: readonly ToolModelOption[]
  readonly asr: readonly ToolModelOption[]
  readonly vision: readonly ToolModelOption[]
  readonly defaultText: ModelRef | null
  /** 预选值：只有创作默认、宿主默认或平台默认才会出现在这里，目录首项永远不预选。 */
  readonly defaults: Partial<Record<'text' | MediaKind, string>>
  readonly error?: string
}

/** Preselect the configured text model when the catalog offers it. */
function textDefaultId(models: readonly ToolModelOption[], fallback: ModelRef | null, wanted: string | undefined): string {
  if (wanted === undefined) return fallback === null ? '' : `${fallback.provider}|${fallback.model}`
  return models.find(option => option.id === wanted || option.id.endsWith(`|${wanted}`))?.id ?? (fallback === null ? '' : `${fallback.provider}|${fallback.model}`)
}

/**
 * 工具页选模型目录：从统一目录投影 picker 列表与预选值。
 *
 * 预选只来自创作默认、全局默认（`awbotdshModelDefaults` 分类默认先于平台默认）
 * 与宿主文本默认；目录里列出的模型本身不构成默认，也不会把目录首项当成默认。
 * @param ctx - 宿主上下文。
 * @param settings - 创作设置；其分类默认先于全局默认。
 * @returns 工具页目录响应。
 */
export async function toolboxModels(ctx: Context, settings?: DramaSettings): Promise<ToolboxCatalogPayload> {
  const catalog = await buildModelCatalog(ctx, settings)
  const { defaults: _catalogDefaults, ...unified } = catalog
  const defaults: ToolboxCatalogPayload['defaults'] = {}
  const ownText = settings === undefined ? '' : creationDefaultOf(settings, 'text')
  const textValue = textDefaultId(catalog.textModels, catalog.textSelection, ownText || globalDefaultOf(ctx, 'text'))
  if (textValue) defaults.text = textValue
  const hasMedia = MEDIA_KINDS.some(kind => catalog.pickers[kind].length > 0)
  if (hasMedia) {
    for (const kind of MEDIA_KINDS) {
      const options = catalog.pickers[kind]
      const own = settings === undefined ? '' : creationDefaultOf(settings, kind)
      if (own && options.some(option => option.id === own)) {
        defaults[kind] = own
        continue
      }
      const inherited = globalDefaultOf(ctx, kind)
      if (inherited !== '' && options.some(option => option.id === inherited)) defaults[kind] = inherited
    }
  }
  return {
    ...unified,
    text: catalog.textModels,
    image: catalog.pickers.image,
    video: catalog.pickers.video,
    audio: catalog.pickers.audio,
    music: catalog.pickers.music,
    asr: catalog.pickers.asr,
    vision: catalog.pickers.vision,
    defaultText: catalog.textSelection,
    defaults,
    ...(hasMedia ? {} : { error: mediaDirectoryError(catalog.error) }),
  }
}

/** 模型工具回给模型的一条目录记录：只有 ID、渠道与依据。 */
export interface ModelToolEntry {
  readonly provider: string
  readonly model: string
  readonly channel: string
  readonly capabilities: readonly CatalogCapability[]
  readonly basis: readonly CapabilityBasis[]
}

/** 模型工具回给模型的一条分类默认。 */
export interface ModelToolDefaults {
  readonly global: Readonly<Partial<Record<ModelCategory, ModelRef | null>>>
  readonly creation: Readonly<Partial<Record<ModelCategory, string>>>
}

/** 模型工具（`creation_models` / `drama_models`）可回给模型的稳定视图。 */
export interface ModelToolView {
  readonly channels: ReadonlyArray<{ readonly id: string; readonly name: string; readonly modelCount: number }>
  /** 目录里的模型条目；不用 `models` 这个键名，避免与“整库”泄漏形状混淆。 */
  readonly entries: readonly ModelToolEntry[]
  readonly categories: ReadonlyArray<{ readonly kind: CatalogCapability; readonly label: string; readonly refs: readonly ModelRef[] }>
  readonly defaults: ModelToolDefaults
  readonly textSelection: ModelRef | null
  readonly error?: string
}

/**
 * 从统一目录投影模型工具的稳定视图：只有 ID、渠道、能力与依据，
 * 不含设置快照、凭据或任何内部路径（ARCHITECTURE.md §5.2）。
 * @param payload - 统一目录响应。
 * @returns 模型工具结果。
 */
export function modelToolView(payload: CapabilityCatalogPayload): ModelToolView {
  const global = {} as Partial<Record<ModelCategory, ModelRef | null>>
  for (const [category, value] of Object.entries(payload.modelDefaults.global) as Array<[ModelCategory, HostModelDefault]>) {
    global[category] = value.model ? refOfModel(payload, value.provider, value.model) : null
  }
  const creation = {} as Partial<Record<ModelCategory, string>>
  for (const [category, value] of Object.entries(payload.modelDefaults.creation) as Array<[ModelCategory, string]>) {
    if (value) creation[category] = value
  }
  return {
    channels: payload.channels.map(channel => ({ id: channel.id, name: channel.name, modelCount: channel.modelCount })),
    entries: payload.models.map(entry => ({
      provider: entry.provider,
      model: entry.modelId,
      channel: entry.channel,
      capabilities: entry.capabilities,
      basis: entry.capabilityBasis,
    })),
    categories: payload.categories
      .filter(group => group.modelIds.length > 0)
      .map(group => ({
        kind: group.kind,
        label: group.label,
        refs: payload.models
          .filter(entry => group.modelIds.includes(entry.id))
          .map(entry => entry.ref),
      })),
    defaults: { global, creation },
    textSelection: payload.textSelection,
    ...(payload.error === undefined ? {} : { error: payload.error }),
  }
}

/** 没有 provider 的默认只带模型 id；从目录里补出渠道，目录里也没有才回落到 `host`。 */
function refOfModel(payload: CapabilityCatalogPayload, provider: string, model: string): ModelRef {
  if (provider) return modelRefOf(model, provider)
  const record = payload.models.find(entry => entry.modelId === model || entry.id === model)
  return modelRefOf(model, record?.provider ?? 'host')
}

/**
 * 从目录快照解析一次调用要用的模型：显式 → 创作默认（目录里的记录）→ 全局默认。
 * 三层都没有时抛统一的 {@link missingModelError}；绝不回退到目录首个模型。
 * @param payload - 统一目录响应。
 * @param kind - 需要的能力。
 * @param explicit - 显式模型。
 * @returns 命中的模型与来源层。
 * @throws 三层都没有时抛统一缺模型错误，并给出「设置 → 模型」入口。
 */
export function resolveDirectoryModel(
  payload: CapabilityCatalogPayload,
  kind: ToolMediaKind,
  explicit?: string,
): { readonly choice: ModelChoice; readonly resolvedModel: ModelRef } {
  const requested = (explicit ?? '').trim()
  if (requested) return { choice: { model: requested, source: 'explicit' }, resolvedModel: refOfModel(payload, '', requested) }
  // 目录来自宿主/旧接口，分类键可能缺失；缺键按「该层没有默认」处理，继续往下解析。
  const creation = ((payload.modelDefaults.creation as Partial<Record<ToolMediaKind, string>>)[kind] ?? '').trim()
  if (creation) return { choice: { model: creation, source: 'creation' }, resolvedModel: refOfModel(payload, '', creation) }
  const global = (payload.modelDefaults.global as Partial<Record<ToolMediaKind, HostModelDefault>>)[kind]
  if (global !== undefined && global.value.trim()) {
    return { choice: { model: global.value, source: 'global' }, resolvedModel: refOfModel(payload, global.provider, global.value) }
  }
  throw new Error(missingModelError(kind))
}
