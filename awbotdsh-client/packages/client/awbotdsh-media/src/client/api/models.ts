/**
 * 模型目录（Models 上下文）。
 *
 * 能力元数据只来自宿主目录；客户端不内置模型清单、不猜默认值。
 * 目录里带着 `error` 时仍算成功读取（宿主可用但没有模型服务），由页面提示；
 * 请求本身失败才抛出统一错误。
 */
import { getJson, isRecord } from '../http.js'
import { toApiError } from './errors.js'
import { API_PATHS } from './paths.js'
import { fetchState } from './state.js'
import {
  NO_MODEL_DEFAULTS,
  TOOL_MODEL_KINDS,
  type HostModelCatalog,
  type HostModelProvider,
  type ImageModelDefaults,
  type ModelRef,
  type ToolModelCatalog,
  type ToolModelKind,
  type ToolModelOption,
} from './dto.js'

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function options(value: unknown): ToolModelOption[] {
  const rows = Array.isArray(value) ? value : []
  const list: ToolModelOption[] = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    const id = text(row.id)
    if (!id) continue
    // 目录给的细节原样带过去，缺值才省字段。
    const provider = text(row.provider)
    const channel = text(row.channel)
    const description = text(row.description)
    const contextWindow = typeof row.contextWindow === 'number' ? row.contextWindow : undefined
    const maxTokens = typeof row.maxTokens === 'number' ? row.maxTokens : undefined
    const inputModalities = Array.isArray(row.inputModalities)
      ? row.inputModalities.filter((item): item is string => typeof item === 'string')
      : undefined
    list.push({
      id,
      name: text(row.name) || id,
      ...(provider ? { provider } : {}),
      ...(channel ? { channel } : {}),
      ...(description ? { description } : {}),
      ...(inputModalities === undefined ? {} : { inputModalities }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    })
  }
  return list
}

/** 归一化宿主模型目录：缺字段即空列表，不补模型。 */
function normalizeCatalog(payload: unknown): ToolModelCatalog {
  const raw = isRecord(payload) ? payload : {}
  const rawDefaults = isRecord(raw.defaults) ? raw.defaults : {}
  const defaults: Partial<Record<ToolModelKind, string>> = {}
  for (const kind of TOOL_MODEL_KINDS) {
    const id = text(rawDefaults[kind])
    if (id) defaults[kind] = id
  }
  const selection = isRecord(raw.defaultText) ? raw.defaultText : {}
  const provider = text(selection.provider)
  const model = text(selection.model)
  const error = text(raw.error)
  return {
    text: options(raw.text),
    image: options(raw.image),
    video: options(raw.video),
    audio: options(raw.audio),
    music: options(raw.music),
    asr: options(raw.asr),
    vision: options(raw.vision),
    defaultText: provider && model ? { provider, model } : null,
    ...(Object.keys(defaults).length > 0 ? { defaults } : {}),
    ...(error ? { error } : {}),
  }
}

/**
 * 读取工具页与编辑器共用的模型目录。
 * @throws ApiError 目录接口不可用时。
 */
export async function fetchModelCatalog(): Promise<ToolModelCatalog> {
  try {
    return normalizeCatalog(await getJson<unknown>(API_PATHS.tools.models))
  } catch (error) {
    throw toApiError(error)
  }
}

/**
 * 读取宿主模型目录，用于展示模型背后的渠道。
 *
 * 目录是可选的：没有 LLM 服务的宿主返回空目录，接口不可达按 `null` 返回，
 * 页面据此不显示渠道而不是报错。
 */
export async function fetchHostModelCatalog(): Promise<HostModelCatalog | null> {
  try {
    const payload = await getJson<unknown>(API_PATHS.models)
    const raw = isRecord(payload) ? payload : {}
    const providers: HostModelProvider[] = []
    for (const row of Array.isArray(raw.providers) ? raw.providers : []) {
      if (!isRecord(row)) continue
      const id = text(row.id)
      if (!id) continue
      providers.push({ id, name: text(row.name) || id, models: options(row.models) })
    }
    const selection = isRecord(raw.defaultSelection) ? raw.defaultSelection : {}
    const provider = text(selection.provider)
    const model = text(selection.model)
    const defaultSelection: ModelRef | null = provider && model ? { provider, model } : null
    return { providers, defaultSelection }
  } catch {
    return null
  }
}

/**
 * 读取编辑器继承的图像模型默认（创作设置 → 宿主默认）。
 *
 * 状态接口不可用或没有模型字段时按空默认返回；空默认让编辑器显式报
 * “请先选择模型”，不会退回目录首项。
 */
export async function fetchImageModelDefaults(): Promise<ImageModelDefaults> {
  try {
    const state = await fetchState()
    const settings = isRecord(state.settings) ? state.settings : {}
    const defaults = isRecord(state.modelDefaults) ? state.modelDefaults : {}
    const image = isRecord(defaults.image) ? defaults.image : {}
    return { creation: text(settings.imageModel), host: text(image.model) }
  } catch {
    return NO_MODEL_DEFAULTS
  }
}
