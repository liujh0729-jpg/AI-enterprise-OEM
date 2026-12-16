import { describe, expect, it, vi } from 'vitest'
import { collectText, createGeneration, defaultModel, promptFor } from '../../src/mail/mail-generate.ts'
import type { MailLlm } from '../../src/mail/mail-generate.ts'
import type { ReceivedMail } from '../../src/mail/mail-net.ts'

const mail: ReceivedMail = {
  key: 'mid:<m1>', uid: '1', subject: '关于合同', fromAddress: 'peer@other.test', fromName: '对方',
  text: '请把报价发我。', html: '', receivedAt: '2026-12-05T00:00:00.000Z', unread: true, starred: false, hasAttachments: false, autoMail: false,
}
const persona = { id: 't1', name: '助理小 A', prompt: '简洁专业，中文回复' }

describe('promptFor', () => {
  it('asks for a short summary and includes the mail body', () => {
    const prompt = promptFor({ kind: 'SUMMARY', mail, persona: null, knowledge: '' })
    expect(prompt).toContain('用不超过 80 字概括')
    expect(prompt).toContain('关于合同')
    expect(prompt).toContain('请把报价发我。')
    expect(prompt).not.toContain('人设：')
    expect(prompt).not.toContain('可参考的本地知识')
  })

  it('carries the persona and the knowledge into a draft request', () => {
    const prompt = promptFor({ kind: 'DRAFT', mail, persona, knowledge: '合同报价为 12 万' })
    expect(prompt).toContain('人设：助理小 A。简洁专业，中文回复')
    expect(prompt).toContain('可参考的本地知识：\n合同报价为 12 万')
    expect(prompt).toContain('以第一人称起草一封回信')
  })

  it('falls back to the address when the sender has no name', () => {
    expect(promptFor({ kind: 'SUMMARY', mail: { ...mail, fromName: '' }, persona: null, knowledge: '' })).toContain('来自：peer@other.test')
  })
})

describe('collectText', () => {
  it('joins text deltas and ignores other chunk kinds', async () => {
    async function* stream(): AsyncGenerator<{ type: string; text?: string }> {
      yield { type: 'tool-call' }
      yield { type: 'text-delta', text: 'abc' }
      yield { type: 'text-delta', text: 'def' }
      yield { type: 'text-delta' }
    }
    expect(await collectText(stream())).toBe('abcdef')
  })
})

describe('defaultModel', () => {
  it('returns null when the gateway names nothing', async () => {
    expect(await defaultModel({ stream: () => [] as never })).toBeNull()
    expect(await defaultModel({ stream: () => [] as never, listConfigurableProviders: () => [{}, { provider: '' }] })).toBeNull()
    expect(await defaultModel({
      stream: () => [] as never,
      listConfigurableProviders: () => [{ provider: 'deepseek' }],
      listModels: async () => [],
    })).toBeNull()
  })

  it('prefers the model field and falls back to id', async () => {
    expect(await defaultModel({
      stream: () => [] as never,
      listConfigurableProviders: () => [{ provider: 'aipdd' }, { provider: 'deepseek' }],
      listModels: async provider => (provider === 'aipdd' ? [{ id: 'chat-a' }] : [{ model: 'deep-chat' }]),
    })).toEqual({ provider: 'aipdd', model: 'chat-a' })
  })
})

describe('createGeneration', () => {
  const llm = (chunk: string, models: Array<{ model?: string; id?: string }> = [{ model: 'chat' }]): MailLlm => ({
    stream: () => (async function* () {
      yield { type: 'text-delta', text: chunk }
    })(),
    listConfigurableProviders: () => [{ provider: 'deepseek' }],
    listModels: async () => models,
  })

  it('refuses to run without a host gateway', async () => {
    const generation = createGeneration(() => undefined)
    await expect(generation.summarize(mail, persona, '')).rejects.toThrow('宿主模型网关未接入')
    await expect(generation.draft(mail, null, '')).rejects.toThrow('宿主模型网关未接入')
  })

  it('refuses when no provider is configured', async () => {
    const generation = createGeneration(() => ({ stream: () => [] as never, listConfigurableProviders: () => [] }))
    await expect(generation.summarize(mail, null, '')).rejects.toThrow('没有可用的模型提供方')
  })

  it('refuses an empty answer', async () => {
    const generation = createGeneration(() => llm('   '))
    await expect(generation.summarize(mail, persona, '知识')).rejects.toThrow('模型没有返回内容')
  })

  it('summarizes with the persona prompt as the system message', async () => {
    let requested: unknown
    const stream = vi.fn((options: unknown) => {
      requested = options
      return (async function* () {
        yield { type: 'text-delta', text: '对方要报价。' }
      })()
    })
    const generation = createGeneration(() => ({
      stream,
      listConfigurableProviders: () => [{ provider: 'deepseek' }],
      listModels: async () => [{ model: 'chat' }],
    }))
    expect(await generation.summarize(mail, persona, '')).toBe('对方要报价。')
    const request = requested as { provider: string; system: string; messages: unknown[] }
    expect(request.provider).toBe('deepseek')
    expect(request.system).toContain('只输出结果文本')
    expect(request.messages).toHaveLength(1)
  })

  it('takes a 主题 line out of the draft body', async () => {
    const generation = createGeneration(() => llm('主题: Re: 关于合同\n好的，稍后发你。'))
    expect(await generation.draft(mail, null, '')).toEqual({ subject: 'Re: 关于合同', body: '好的，稍后发你。' })
  })

  it('keeps a plain answer as the body and prefixes the subject', async () => {
    const generation = createGeneration(() => llm('好的，稍后发你。'))
    expect(await generation.draft(mail, null, '')).toEqual({ subject: 'Re: 关于合同', body: '好的，稍后发你。' })
  })

  it('accepts an English Subject line and a model id instead of a model field', async () => {
    const generation = createGeneration(() => llm('Subject: Re: contract\nOn it.', [{ id: 'chat-x' }]))
    expect(await generation.draft(mail, null, '')).toEqual({ subject: 'Re: contract', body: 'On it.' })
  })
})
