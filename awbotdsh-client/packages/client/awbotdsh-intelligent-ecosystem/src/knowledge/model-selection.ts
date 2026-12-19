import type { Host, Snapshot } from './types.js'
import { redacted } from './knowledge-prompts.js'
import { list, record, strOf } from './narrow.js'

/** Provider-directory slice of the host LLM service used for advertised metadata only. */
interface LlmDirectory {
  listProviders?(): unknown
  listModels?(provider: string): unknown
}
/** Default-model selection source injected by the host. */
interface DefaultModelSource {
  currentSelection?(): unknown
}
export interface ModelChoice { provider: string; model: string }
/** 目录条目：选择本身加宿主已声明的细节，消费方不必再回查目录。 */
export interface CatalogModelChoice extends ModelChoice {
  name: string
  description?: string
  inputModalities?: readonly string[]
  contextWindow?: number
  maxTokens?: number
}
export interface ModelCatalog {
  models: CatalogModelChoice[]
  defaultModel?: ModelChoice
  warning?: string
}
export function modelChoice(value: unknown): ModelChoice | null {
  if (value == null) return null
  if (typeof value !== 'object') throw new Error('无效整理模型')
  const input = value as ModelChoice
  for (const key of ['provider', 'model'] as const) {
    if (typeof input[key] !== 'string' || !input[key].trim() || input[key].length > 200 || /[\u0000-\u001f]/.test(input[key])) throw new Error('无效整理模型')
  }
  return { provider: input.provider, model: input.model }
}

async function bounded<T>(work: Promise<T>, milliseconds = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([work, new Promise<never>((_resolve, reject) => { timer = setTimeout(() =>{  reject(new Error('模型目录读取超时')) }, milliseconds) })]) }
  finally { if (timer !== undefined) clearTimeout(timer) }
}

/**
 * AI 整理只做纯文本任务：排除图片、视频、语音、音乐、向量与超分模型。
 * 宿主目录只有输入模态，没有输出类型，因此按 id 兜底；无法归类的模型保留。
 */
export function isTextCapableModel(id: string, modalities: readonly string[] = []): boolean {
  const value = id.toLowerCase()
  if (/embed/i.test(value)) return false
  if (/upscale|super[-_ ]?res|enhance|martencode|topaz|seedvr|esrgan/i.test(value)) return false
  if (/whisper|transcrib|\basr\b/i.test(value)) return false
  if (/image|dall[-_ ]?e|flux|seedream|imagen|t2i|midjourney|stable[-_ ]?diffusion|sdxl/i.test(value)) return false
  if (/video|veo|sora|kling|seedance|t2v|i2v|runway|pika|luma/i.test(value)) return false
  if (/tts|speech|audio|music|suno|udio/i.test(value) && !/gpt-4o-audio|omni/i.test(value)) return false
  return !(modalities.length > 0 && !modalities.includes('text'))
}

/** Uses advertised metadata only. Never reads provider configuration or credentials. */
export async function hostModelCatalog(llm: LlmDirectory | undefined, defaults?: DefaultModelSource): Promise<ModelCatalog> {
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
    return { models: [], warning: '宿主未提供模型目录，仍可跟随宿主模型。' }
  }
  const models: ModelCatalog['models'] = []
  let failed = false
  try {
    const providers = list(await bounded(Promise.resolve(llm.listProviders())))
    // 回调闭包内不保留对 llm 成员的类型收窄，这里显式以 llm 为接收者调用。
    const listModelsOf = (providerId: string): unknown => llm.listModels?.(providerId)
    await Promise.all(providers.map(async (provider) => {
      try {
        const providerId = strOf(record(provider).id)
        const rows = list(await bounded(Promise.resolve(listModelsOf(providerId))))
        for (const item of rows) {
          const row = record(item)
          const modelId = strOf(row.id)
          const modalities = Array.isArray(row.inputModalities) ? row.inputModalities.map(strOf) : []
          if (!isTextCapableModel(modelId, modalities)) continue
          const choice = modelChoice({ provider: row.provider, model: modelId })
          if (choice && !models.some(model => model.provider === choice.provider && model.model === choice.model)) {
            const description = strOf(row.description)
            const contextWindow = Number(row.contextWindow)
            const maxTokens = Number(row.maxTokens)
            models.push({
              ...choice,
              name: redacted(strOf(row.name) || modelId).slice(0, 200),
              ...(description ? { description } : {}),
              ...(modalities.length ? { inputModalities: modalities } : {}),
              ...(Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
              ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { maxTokens } : {}),
            })
          }
        }
      } catch { failed = true }
    }))
  } catch { failed = true }
  let defaultModel: ModelChoice | undefined
  try { defaultModel = modelChoice(defaults?.currentSelection?.()) || undefined } catch { /* Optional default metadata. */ }
  return { models: models.sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name)),
    defaultModel, ...(failed ? { warning: '部分宿主模型目录暂不可读取；已指定模型不会自动回退。' } : {}) }
}

export async function organizeModel(host: Host, selected: unknown, fallback?: Snapshot['model']) {
  const choice = modelChoice(selected)
  if (!choice) return fallback
  if (!host.listModels) throw new Error('无法核验指定整理模型，请重新选择或改为跟随宿主。')
  const catalog = await host.listModels()
  if (!catalog.models.some(item => item.provider === choice.provider && item.model === choice.model)) {
    throw new Error('指定整理模型已不可用，请重新选择或改为跟随宿主。')
  }
  return choice
}
