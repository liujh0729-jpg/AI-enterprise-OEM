import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type { MessageId, RequestMessage } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { TextSelection } from './types.ts'

export interface CompleteInput {
  system: string
  user: string
  maxTokens?: number
  signal?: AbortSignal | undefined
}

export interface ModelOption {
  id: string
  name: string
  /** 宿主声明的输入模态；缺省表示未声明。 */
  inputModalities?: string[]
  /** 供应商给的短标签（如「快」「推理」），只用于显示。 */
  badge?: { text: string; tone: string }
}

export interface ProviderOption {
  id: string
  name: string
  models: ModelOption[]
  /** platform＝连接平台后同步的「模型设置」渠道；local＝本机自己加的非平台供应商。 */
  source?: 'platform' | 'local'
}

export interface ModelCatalog {
  providers: ProviderOption[]
  defaultSelection: TextSelection | null
}

export interface LlmRunner {
  catalog(): Promise<ModelCatalog>
  /** 显式选择优先；否则用设置里的解析模型；再回退宿主默认模型。 */
  selection(preferred?: TextSelection | null): TextSelection
  complete(input: CompleteInput, preferred?: TextSelection | null): Promise<string>
  json(input: CompleteInput, preferred?: TextSelection | null): Promise<unknown>
}

/** 本文件唯一需要的设置面；洞察与营销的 Settings 都带这个字段。 */
export interface LlmSettingsSource {
  parserSelection?: TextSelection | null
}

export interface LlmRunnerOptions {
  /** 未绑定任何模型时的报错文案；各业务给可行动的指引。 */
  selectionHint?: string
  /** 被 max-tokens 截断时是否自动续写；营销长文生成开启。 */
  continuation?: boolean
  /** 供应商列表是否标注 platform/local 来源。 */
  labelProviderSource?: boolean
}

/** 平台同步的供应商 id：aipdd（AIPDD 渠道与工作台授权共用）、awbotdsh-platform（非 AIPDD 授权）与 awbotdsh-platform-<渠道>。 */
export function isPlatformProviderId(id: string): boolean {
  return id === 'aipdd' || id === 'awbotdsh-platform' || id.startsWith('awbotdsh-platform-')
}

/**
 * 该模型是否可用于纯文本任务。
 *
 * 宿主目录只有输入模态（text / image），没有输出类型，所以先按 id 排除
 * 图片、视频、语音、音乐、向量与超分模型，再保留文本或视觉理解模型；
 * 无法归类时放行，避免把未命名的自建文本模型错误隐藏。
 * 若宿主以后声明更多模态（如 video），这里会据实排除。
 * @param id - provider 接受的模型 id。
 * @param modalities - 宿主声明的输入模态。
 */
export function isTextModel (id: string, modalities: readonly string[] = []): boolean {
  const value = id.toLowerCase()
  if (/embed/i.test(value)) return false
  if (/upscale|super[-_ ]?res|enhance|martencode|topaz|seedvr|esrgan/i.test(value)) return false
  if (/whisper|transcrib|\basr\b/i.test(value)) return false
  if (/image|dall[-_ ]?e|flux|seedream|imagen|t2i|midjourney|stable[-_ ]?diffusion|sdxl/i.test(value)) return false
  if (/video|veo|sora|kling|seedance|t2v|i2v|runway|pika|luma/i.test(value)) return false
  if (/tts|speech|audio|music|suno|udio/i.test(value) && !/gpt-4o-audio|omni/i.test(value)) return false
  // 声明了输入模态时，必须接受 text；只接受 image（或未来的 video）的模型不能做文本任务。
  return !(modalities.length > 0 && !modalities.includes('text'))
}

function message(role: 'system' | 'user' | 'assistant', text: string, picked?: TextSelection): RequestMessage {
  const id = randomUUID() as MessageId
  if (role === 'system') return { id, role, content: [{ type: 'text', text }], source: { kind: 'system-prompt' } }
  if (role === 'assistant') {
    return { id, role, content: [{ type: 'text', text }], source: { kind: 'model', provider: picked?.provider ?? '', model: picked?.model ?? '' } }
  }
  return { id, role, content: [{ type: 'text', text }], source: { kind: 'user' } }
}

/** 续写请求：带着已输出内容继续，避免把截断的正文整段丢弃。 */
const CONTINUE_PROMPT = '上面的输出因为单次长度上限被截断了。请从中断处继续输出剩余部分，不要重复已经输出的内容，也不要重新开头或总结。'
/** 截断后的最大续写轮数；每轮都追加已获得的内容。 */
const MAX_CONTINUATIONS = 2

/**
 * 宿主模型网关封装（洞察与营销共用一份）：插件只做选择与调用，
 * 不接触任何密钥，也不自建转发。行为差异经 {@link LlmRunnerOptions} 显式声明。
 */
export function createLlmRunner(
  ctx: Context,
  readSettings: () => LlmSettingsSource,
  options: LlmRunnerOptions = {},
): LlmRunner {
  function defaultSelection(): TextSelection | null {
    try {
      const picked = ctx.agentDefaultModel.currentSelection()
      return picked.provider && picked.model ? { provider: picked.provider, model: picked.model } : null
    } catch {
      return null
    }
  }

  function selection(preferred?: TextSelection | null): TextSelection {
    const settings = readSettings()
    // 优先级：本次显式选择 → 插件设置里保存的模型 → 宿主默认模型。
    // 目录与选择器始终把默认模型放在最前，但用户保存过的选择仍然生效。
    const picked = preferred?.provider && preferred.model
      ? preferred
      : settings.parserSelection?.provider && settings.parserSelection.model
        ? settings.parserSelection
        : defaultSelection()
    if (!picked) {
      throw new Error(options.selectionHint ?? '尚未配置文本模型：请到 DSH「设置 → 模型」选择默认模型，或在「智慧分析 → 设置」里绑定模型')
    }
    return picked
  }

  async function catalog(): Promise<ModelCatalog> {
    const providers: ProviderOption[] = []
    // 供应商目录本身不可用时整体降级为空目录：设置页应仍能打开，只是没有可选模型。
    let listed: Array<{ id: string; name?: string }> = []
    try {
      listed = ctx.llm.listProviders()
    } catch {
      listed = []
    }
    for (const provider of listed) {
      let models: ModelOption[] = []
      try {
        const rows = await ctx.llm.listModels(provider.id)
        models = rows
          .filter(row => isTextModel(row.id, row.inputModalities ?? []))
          .map(row => ({
            id: row.id,
            name: row.name || row.id,
            ...(row.inputModalities ? { inputModalities: [...row.inputModalities] } : {}),
            ...(row.badge
              ? { badge: { text: typeof row.badge.text === 'string' ? row.badge.text : JSON.stringify(row.badge.text), tone: row.badge.tone } }
              : {}),
          }))
      } catch {
        models = []
      }
      providers.push(options.labelProviderSource
        ? { id: provider.id, name: provider.name || provider.id, models, source: isPlatformProviderId(provider.id) ? 'platform' : 'local' }
        : { id: provider.id, name: provider.name || provider.id, models })
    }
    return { providers, defaultSelection: defaultSelection() }
  }

  async function complete(input: CompleteInput, preferred?: TextSelection | null): Promise<string> {
    const picked = selection(preferred)
    const signal = input.signal ?? new AbortController().signal
    const maxTokens = input.maxTokens ?? 4000
    const messages: RequestMessage[] = [message('system', input.system), message('user', input.user)]
    let output = ''
    for (let round = 0; ; round += 1) {
      const call = await ctx.llm.prepareCall({ ...picked, maxTokens }, signal)
      let finish: { kind: string; failure?: { message: string } } | null = null
      let roundText = ''
      for await (const chunk of call.stream({ ...call.config, messages, tools: [], signal })) {
        signal.throwIfAborted()
        if (chunk.type === 'text-delta') roundText += chunk.text
        if (chunk.type === 'finish') finish = chunk.reason
      }
      output += roundText
      if (finish?.kind === 'stop') break
      if (options.continuation && finish?.kind === 'max-tokens' && round < MAX_CONTINUATIONS && roundText.trim()) {
        messages.push(message('assistant', roundText, picked), message('user', CONTINUE_PROMPT))
        continue
      }
      if (options.continuation && finish?.kind === 'max-tokens') {
        const notice = output.trim()
          ? '输出达到模型单次长度上限，续写后仍被截断：已生成的内容保留在运行记录里。请精简输入内容，或换用输出上限更高的模型后重试。'
          : '输出达到模型单次长度上限且没有返回正文：请精简输入内容（减少要生成的条目数），或换用输出上限更高的模型后重试。'
        throw Object.assign(new Error(notice), { partial: output.trim() })
      }
      if (finish?.kind === 'max-tokens') {
        throw new Error('文本模型未正常完成：max-tokens')
      }
      const detail = finish?.kind === 'error' || finish?.kind === 'aborted'
        ? finish.failure?.message || finish.kind
        : finish?.kind || '流中断'
      throw new Error(`文本模型未正常完成：${detail}`)
    }
    const text = output.trim()
    if (!text) throw new Error(`文本模型 ${picked.provider}/${picked.model} 返回了空内容`)
    return text
  }

  async function json(input: CompleteInput, preferred?: TextSelection | null): Promise<unknown> {
    return parseJsonReply(await complete(input, preferred))
  }

  return { catalog, selection, complete, json }
}

/** 从模型回复中提取 JSON，容忍代码块与前后解释文字。 */
export function parseJsonReply(text: string): unknown {
  const raw = text.trim()
  if (!raw) throw new Error('模型返回为空，无法解析 JSON')
  const candidates: string[] = []
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) candidates.push(fenced[1].trim())
  candidates.push(raw)
  const balanced = extractBalanced(raw)
  if (balanced) candidates.push(balanced)
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as JsonValue
    } catch {
      // 尝试下一个候选片段
    }
  }
  throw new Error(`模型没有返回合法 JSON。原始内容前 400 字：${raw.slice(0, 400)}`)
}

/** 取第一个平衡括号片段：跳过字符串字面量内的括号。 */
function extractBalanced(text: string): string | null {
  const objectStart = text.indexOf('{')
  const arrayStart = text.indexOf('[')
  const starts = [objectStart, arrayStart].filter(value => value >= 0)
  if (starts.length === 0) return null
  const start = Math.min(...starts)
  const opener = text[start]
  const closer = opener === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const character = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') { inString = true; continue }
    if (character === opener) depth += 1
    else if (character === closer) {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return null
}
