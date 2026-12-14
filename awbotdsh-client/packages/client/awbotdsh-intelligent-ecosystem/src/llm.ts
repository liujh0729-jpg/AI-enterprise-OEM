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
    for (const provider of ctx.llm.listProviders()) {
      let models: ModelOption[] = []
      try {
        const rows = await ctx.llm.listModels(provider.id)
        models = rows.map(row => ({ id: row.id, name: row.name || row.id }))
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
