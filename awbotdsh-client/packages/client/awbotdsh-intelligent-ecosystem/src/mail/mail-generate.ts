/**
 * 用宿主模型网关生成邮件摘要与回信草稿。
 *
 * 只走 `ctx.llm`：插件不自建网关、不保存模型 Key。选择提供方与模型沿用客户端已配置的默认模型，
 * 没有可用模型时抛错，让面板把账号标成错误并把原因写进处理记录。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-generate
 */

import { MAIL_LIMITS } from './mail-state.ts'
import type { MailGeneration, MailPersona } from './mail-engine.ts'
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
  listModels?(provider: string): Promise<Array<{ model?: string; id?: string }>>
}

/** 生成请求。 */
export interface GenerateRequest {
  kind: 'SUMMARY' | 'DRAFT'
  mail: ReceivedMail
  persona: MailPersona | null
  knowledge: string
}

/** 摘要与草稿的提示词正文。 */
export function promptFor(request: GenerateRequest): string {
  const tone = request.persona === null ? '' : `人设：${request.persona.name}。${request.persona.prompt}\n`
  const facts = request.knowledge === '' ? '' : `可参考的本地知识：\n${request.knowledge}\n`
  const mail = `来自：${request.mail.fromName || request.mail.fromAddress}\n主题：${request.mail.subject}\n正文：${request.mail.text.slice(0, 2000)}\n`
  return request.kind === 'SUMMARY'
    ? `${tone}${facts}用不超过 80 字概括这封邮件，并指出需要我做什么。\n${mail}`
    : `${tone}${facts}以第一人称起草一封回信，保持简洁，不要编造事实，不要发送。\n${mail}`
}

/** 把流式增量拼成完整文本。 */
export async function collectText(stream: AsyncIterable<{ type?: string; text?: string }>): Promise<string> {
  let text = ''
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
  }
  return text.trim()
}

/** 取客户端已配置的默认模型；没有可用提供方时返回 null。 */
export async function defaultModel(llm: MailLlm): Promise<{ provider: string; model: string } | null> {
  const entries = llm.listConfigurableProviders?.() ?? []
  for (const entry of entries) {
    const provider = entry.provider
    if (typeof provider !== 'string' || provider === '') continue
    const models = await llm.listModels?.(provider)
    const model = models?.[0]?.model ?? models?.[0]?.id
    if (typeof model === 'string' && model !== '') return { provider, model }
  }
  return null
}

/** 建一个走宿主模型的生成器。 */
export function createGeneration(llm: () => MailLlm | undefined): MailGeneration {
  const complete = async (kind: 'SUMMARY' | 'DRAFT', mail: ReceivedMail, persona: MailPersona | null, knowledge: string): Promise<string> => {
    const gateway = llm()
    if (!gateway?.stream) throw new Error('宿主模型网关未接入')
    const target = await defaultModel(gateway)
    if (target === null) throw new Error('没有可用的模型提供方，请先在客户端配置模型')
    const text = await collectText(gateway.stream({
      provider: target.provider,
      model: target.model,
      system: '你在协助处理用户的来信。只输出结果文本，不要编造事实。',
      messages: [{ id: `${kind}-${mail.key}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: promptFor({ kind, mail, persona, knowledge }) }] }],
    }))
    if (text === '') throw new Error('模型没有返回内容')
    return text
  }
  return {
    summarize: (mail, persona, knowledge) => complete('SUMMARY', mail, persona, knowledge),
    draft: async (mail, persona, knowledge) => {
      const body = await complete('DRAFT', mail, persona, knowledge)
      const [first = '', ...rest] = body.split('\n')
      const looksSubject = first.startsWith('主题:') || first.startsWith('Subject:')
      return {
        subject: (looksSubject ? first.replace(/^\s*(主题|Subject):/u, '').trim() : `Re: ${mail.subject}`).slice(0, MAIL_LIMITS.subjectChars),
        body: (looksSubject ? rest.join('\n').trim() : body).slice(0, MAIL_LIMITS.draftBodyChars),
      }
    },
  }
}
