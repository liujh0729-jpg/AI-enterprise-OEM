/**
 * 用宿主模型网关生成邮件摘要与回信草稿。
 *
 * 只走 `ctx.llm`：插件不自建网关、不保存模型 Key。选择提供方与模型沿用客户端已配置的默认模型，
 * 没有可用模型时抛错，让面板把账号标成错误并把原因写进处理记录。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-generate
 */

import { MAIL_LIMITS } from './mail-state.ts'
import type { GenerationStyle, MailGeneration, MailPersona } from './mail-engine.ts'
import type { ReceivedMail } from './mail-net.ts'

/** 宿主模型网关在本层用到的形状。 */
export interface MailLlm {
  stream(options: {
    provider: string
    model: string
    system: string
    messages: Array<{ id: string; role: string; source: Record<string, unknown>; content: Array<Record<string, unknown>> }>
    signal?: AbortSignal
  }): AsyncIterable<{ type?: string; text?: string }>
  listConfigurableProviders?(): Array<{ provider?: string }>
  listModels?(provider: string): Promise<Array<{ model?: string; id?: string; inputModalities?: string[] }>>
}

/** 生成请求。 */
export interface GenerateRequest {
  kind: 'SUMMARY' | 'DRAFT'
  mail: ReceivedMail
  persona: MailPersona | null
  knowledge: string
  /** 用户在自动回复设置里写的提示词。 */
  instruction?: string
  /** 用户选中的技能包：名称与正文。 */
  skills?: Array<{ name: string; content: string }>
}

/** 摘要与草稿的提示词正文。 */
export function promptFor(request: GenerateRequest): string {
  const tone = request.persona === null ? '' : `人设：${request.persona.name}。${request.persona.prompt}\n`
  const facts = request.knowledge === '' ? '' : `可参考的本地知识：\n${request.knowledge}\n`
  // 技能包是用户显式选的，按名称标注，便于模型区分来源。
  const skills = request.skills === undefined || request.skills.length === 0
    ? ''
    : `可用技能：\n${request.skills.map(skill => `【${skill.name}】\n${skill.content}`).join('\n')}\n`
  const instruction = request.instruction === undefined || request.instruction.trim() === ''
    ? ''
    : `用户要求：${request.instruction.trim()}\n`
  const mail = `来自：${request.mail.fromName || request.mail.fromAddress}\n主题：${request.mail.subject}\n正文：${request.mail.text.slice(0, 2000)}\n`
  return request.kind === 'SUMMARY'
    ? `${tone}${facts}${skills}${instruction}用不超过 80 字概括这封邮件，并指出需要我做什么。\n${mail}`
    : `${tone}${facts}${skills}${instruction}以第一人称起草一封回信，保持简洁，不要编造事实，不要发送。\n${mail}`
}

/** 一条可记住的事实或处理方式。 */
export interface LearnedMemory {
  content: string
  kind: 'fact' | 'procedure'
}

/** 解析学习结果：容忍代码块包裹，坏行丢弃。 */
export function parseLearnedMemories(text: string): LearnedMemory[] {
  const raw = text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  try {
    const rows: unknown = JSON.parse(raw.slice(start, end + 1))
    if (!Array.isArray(rows)) return []
    return rows.slice(0, 3).flatMap((row) => {
      if (row === null || typeof row !== 'object') return []
      const item = row as Record<string, unknown>
      const content = typeof item.content === 'string' ? item.content.trim().slice(0, 400) : ''
      if (content === '') return []
      return [{ content, kind: item.kind === 'procedure' ? 'procedure' as const : 'fact' as const }]
    })
  } catch {
    return []
  }
}

/** 把流式增量拼成完整文本。 */
export async function collectText(stream: AsyncIterable<{ type?: string; text?: string }>): Promise<string> {
  let text = ''
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
  }
  return text.trim()
}

/** 邮件摘要/回信是纯文本任务：排除图片、视频、语音、向量与超分模型。 */
function isTextModel(id: string, modalities: readonly string[] = []): boolean {
  const value = id.toLowerCase()
  if (/embed/i.test(value)) return false
  if (/upscale|super[-_ ]?res|enhance|martencode|topaz|seedvr|esrgan/i.test(value)) return false
  if (/whisper|transcrib|\basr\b/i.test(value)) return false
  if (/image|dall[-_ ]?e|flux|seedream|imagen|t2i|midjourney|stable[-_ ]?diffusion|sdxl/i.test(value)) return false
  if (/video|veo|sora|kling|seedance|t2v|i2v|runway|pika|luma/i.test(value)) return false
  if (/tts|speech|audio|music|suno|udio/i.test(value) && !/gpt-4o-audio|omni/i.test(value)) return false
  return !(modalities.length > 0 && !modalities.includes('text'))
}

/** 取客户端已配置的默认模型；没有可用提供方时返回 null。 */
export async function defaultModel(llm: MailLlm): Promise<{ provider: string; model: string } | null> {
  const entries = llm.listConfigurableProviders?.() ?? []
  for (const entry of entries) {
    const provider = entry.provider
    if (typeof provider !== 'string' || provider === '') continue
    const models = await llm.listModels?.(provider)
    const found = models?.find((item) => {
      const id = item.model ?? item.id ?? ''
      return id !== '' && isTextModel(id, item.inputModalities ?? [])
    })
    const model = found?.model ?? found?.id
    if (typeof model === 'string' && model !== '') return { provider, model }
  }
  return null
}

/** 建一个走宿主模型的生成器。 */
export function createGeneration(llm: () => MailLlm | undefined): MailGeneration {
  const complete = async (
    kind: 'SUMMARY' | 'DRAFT', mail: ReceivedMail, persona: MailPersona | null, knowledge: string,
    style?: GenerationStyle,
  ): Promise<string> => {
    const gateway = llm()
    if (!gateway?.stream) throw new Error('宿主模型网关未接入')
    const target = style?.model ?? await defaultModel(gateway)
    if (target === null) throw new Error('没有可用的模型提供方，请先在客户端配置模型')
    const text = await collectText(gateway.stream({
      provider: target.provider,
      model: target.model,
      system: '你在协助处理用户的来信。只输出结果文本，不要编造事实。',
      messages: [{ id: `${kind}-${mail.key}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: promptFor({ kind, mail, persona, knowledge, ...style }) }] }],
    }))
    if (text === '') throw new Error('模型没有返回内容')
    return text
  }
  /** 通用的一次纯文本补全：AI 规则、拆分、清理、摘要、风格学习共用。 */
  const ask = async (system: string, prompt: string): Promise<string> => {
    const gateway = llm()
    if (!gateway?.stream) throw new Error('宿主模型网关未接入')
    const target = await defaultModel(gateway)
    if (target === null) throw new Error('没有可用的模型提供方，请先在客户端配置模型')
    const text = await collectText(gateway.stream({
      provider: target.provider,
      model: target.model,
      system,
      messages: [{ id: 'ask', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] }],
    }))
    if (text === '') throw new Error('模型没有返回内容')
    return text
  }

  /** 学习用的一次纯文本生成：走同一网关，但提示词与输出解析不同。 */
  const learn = async (prompt: string): Promise<LearnedMemory[]> => {
    const gateway = llm()
    if (!gateway?.stream) return []
    const target = await defaultModel(gateway)
    if (target === null) return []
    try {
      const text = await collectText(gateway.stream({
        provider: target.provider,
        model: target.model,
        system: '你在帮助用户维护邮件助手的记忆。只输出 JSON。',
        messages: [{ id: 'learn', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] }],
      }))
      return parseLearnedMemories(text)
    } catch {
      // 学习失败不影响发送本身。
      return []
    }
  }
  return {
    summarize: (mail, persona, knowledge, style) => complete('SUMMARY', mail, persona, knowledge, style),
    learn,
    ask,
    draft: async (mail, persona, knowledge, style) => {
      const body = await complete('DRAFT', mail, persona, knowledge, style)
      const [first = '', ...rest] = body.split('\n')
      const looksSubject = first.startsWith('主题:') || first.startsWith('Subject:')
      return {
        subject: (looksSubject ? first.replace(/^\s*(主题|Subject):/u, '').trim() : `Re: ${mail.subject}`).slice(0, MAIL_LIMITS.subjectChars),
        body: (looksSubject ? rest.join('\n').trim() : body).slice(0, MAIL_LIMITS.draftBodyChars),
      }
    },
  }
}
