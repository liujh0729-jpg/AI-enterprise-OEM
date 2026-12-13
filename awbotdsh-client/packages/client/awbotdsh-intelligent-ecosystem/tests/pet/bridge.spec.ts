import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createPetAdapter, detectPetHost } from '../../src/pet/adapter.ts'
import { createPetBridge } from '../../src/pet/bridge.ts'

type Service = Record<string, unknown>

function fakeContext(services: Record<string, Service | undefined>): Context {
  return {
    get(name: string) { return services[name] },
  } as unknown as Context
}

function fakeLlm(chunks: Record<string, unknown>[]): Service {
  return {
    listConfigurableProviders: () => [{ provider: 'deepseek', displayName: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat' }],
    stream: async function* () { for (const chunk of chunks) yield chunk },
  }
}

describe('pet host seams', () => {
  it('reports a missing model gateway instead of faking a reply', async () => {
    const pet = createPetAdapter(fakeContext({}))
    expect(pet.seams.llm).toBe(false)
    const events: unknown[] = []
    for await (const event of pet.chat({ persona: { id: 'p', name: '小灵' }, userText: '在吗', context: '', signal: new AbortController().signal })) events.push(event)
    expect(events).toEqual([{ type: 'error', code: 'PET_NO_GATEWAY', message: '宿主模型网关未接入' }])
  })

  it('streams deltas and usage through the host llm, resolving the first configured provider', async () => {
    const calls: unknown[] = []
    const llm = fakeLlm([{ type: 'text-delta', text: '你好' }, { type: 'text-delta', text: '，主人' }, { type: 'usage', usage: { inputTokens: 11, outputTokens: 4 } }, { type: 'finish', reason: { kind: 'stop' } }])
    const original = llm.stream as (options: unknown) => AsyncIterable<unknown>
    llm.stream = (options: unknown) => { calls.push(options); return original(options) }
    const pet = createPetAdapter(fakeContext({ llm }))
    const events: { type: string; text?: string; usage?: { input: number; output: number } }[] = []
    for await (const event of pet.chat({ persona: { id: 'p', name: '小灵', language: 'zh-CN' }, userText: '你好', context: '系统提示', signal: new AbortController().signal })) events.push(event)
    expect(events.filter(event => event.type === 'delta').map(event => event.text).join('')).toBe('你好，主人')
    expect(events.find(event => event.type === 'usage')?.usage).toEqual({ input: 11, output: 4 })
    expect(calls[0]).toMatchObject({ provider: 'deepseek', model: 'deepseek-chat', system: '系统提示' })
    const sent = calls[0] as { messages: { role: string; content: { type: string; text?: string }[] }[] }
    expect(sent.messages).toHaveLength(1)
    expect(sent.messages[0]).toMatchObject({ role: 'user', content: [{ type: 'text', text: '你好' }] })
  })

  it('translates a flat transcript into host messages and surfaces tool calls', async () => {
    const captured: { messages: unknown[]; tools: unknown[] | undefined }[] = []
    const llm: Service = {
      listConfigurableProviders: () => [{ provider: 'deepseek', displayName: 'DeepSeek' }],
      listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat' }],
      stream: async function* (options: { messages: unknown[]; tools?: unknown[] }) {
        captured.push({ messages: options.messages, tools: options.tools })
        yield { type: 'text-delta', text: '我看看' }
        yield { type: 'block-end', block: { type: 'tool-call', id: 'call-1', name: 'world.status', arguments: '{}' } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      },
    }
    const pet = createPetAdapter(fakeContext({ llm }))
    const events: { type: string; id?: string; name?: string }[] = []
    for await (const event of pet.chat({
      persona: { id: 'p', name: '小灵' }, userText: '看看', context: '', signal: new AbortController().signal,
      tools: [{ name: 'world.status', description: 'x', parameters: { type: 'object' } }],
      history: [
        { role: 'user', text: '看看' },
        { role: 'assistant', text: '', toolCalls: [{ id: 'call-0', name: 'world.status', arguments: '{}' }] },
        { role: 'tool', toolCallId: 'call-0', text: '{"ok":true}' },
      ],
    })) events.push(event)
    expect(events.find(event => event.type === 'tool_call')).toMatchObject({ id: 'call-1', name: 'world.status' })
    const firstCall = captured[0]
    if (firstCall === undefined) throw new Error('the adapter never called llm.stream')
    const messages = firstCall.messages as { role: string; content: { type: string }[] }[]
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant', 'tool'])
    const assistant = messages[1]
    if (assistant === undefined) throw new Error('the assistant transcript row never reached the host messages')
    expect(assistant.content.some(block => block.type === 'tool-call')).toBe(true)
    expect(firstCall.tools).toHaveLength(1)
  })

  it('sky client calls the platform MCP endpoint with the key and maps match status', async () => {
    const original = globalThis.fetch
    const seen: { url: string; init: { headers: Record<string, string>; body: string } }[] = []
    globalThis.fetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
      seen.push({ url, init })
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: '1', result: { content: [{ type: 'text', text: JSON.stringify({ status: 'DONE', progress: 100 }) }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    try {
      const pet = createPetAdapter(fakeContext({}), { sky: { baseUrl: 'http://platform.local', mcpKey: async () => 'sk-test' } })
      expect(pet.sky).toBe(true)
      const reply = await pet.skyClient?.poll('get_match_status', 'm1', {})
      expect(reply).toMatchObject({ state: 'DONE', progress: 100 })
      const firstRequest = seen[0]
      if (firstRequest === undefined) throw new Error('the sky client never issued a request')
      expect(firstRequest.url).toBe('http://platform.local/mcp')
      expect(firstRequest.init.headers.authorization).toBe('Bearer sk-test')
      expect((JSON.parse(firstRequest.init.body) as { params: { name: string } }).params.name).toBe('get_match_status')
    } finally { globalThis.fetch = original }
  })

  it('maps a terminal failure to a coded error and refuses to self-approve', async () => {
    const llm = fakeLlm([{ type: 'finish', reason: { kind: 'error', failure: { message: '限流' } } }])
    const pet = createPetAdapter(fakeContext({ llm }))
    const events: { code?: string }[] = []
    for await (const event of pet.chat({ persona: { id: 'p', name: '小灵' }, userText: 'x', context: '', signal: new AbortController().signal })) events.push(event as { code?: string })
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'PET_MODEL_FAILED' })
    await expect(pet.askApproval()).rejects.toMatchObject({ code: 'PET_APPROVAL_UNAVAILABLE' })
  })

  it('marks computer use only when cuaAccess exposes a status probe', () => {
    const withoutCua = createPetAdapter(fakeContext({}))
    expect(withoutCua.computerUse).toBe(false)
    const withCua = createPetAdapter(fakeContext({ cuaAccess: { systemStatus: () => ({ ok: true }) } }))
    expect(withCua.computerUse).toBe(true)
    expect(detectPetHost(fakeContext({ cuaAccess: { systemStatus: () => ({}) } })).cuaAccess).toBeTruthy()
  })
})

describe('pet bridge', () => {
  it('binds the platform lane by default and keeps the same degradation for missing host services', async () => {
    const bridge = createPetBridge(fakeContext({}))
    expect(bridge.sky).toBe(true)
    expect(bridge.seams).toMatchObject({ llm: false, tools: false, cuaAccess: false })
    expect(bridge.computerUse).toBe(false)
    // 没有宿主审批通道时如实拒绝，不静默放行 R2/R3 动作。
    await expect(bridge.askApproval()).rejects.toMatchObject({ code: 'PET_APPROVAL_UNAVAILABLE' })
    const events: unknown[] = []
    for await (const event of bridge.chat({ persona: { id: 'p', name: '小灵' }, userText: '在吗', context: '', signal: new AbortController().signal })) events.push(event)
    expect(events).toEqual([{ type: 'error', code: 'PET_NO_GATEWAY', message: '宿主模型网关未接入' }])
  })

  it('lets the caller replace the platform lane and the model resolver', () => {
    const bridge = createPetBridge(fakeContext({}), { sky: { baseUrl: 'http://platform.local' }, resolveModel: () => ({ provider: 'p', model: 'm' }) })
    expect(bridge.sky).toBe(true)
    expect(bridge.skyClient).toBeDefined()
  })
})

describe('pet source discipline', () => {
  it('never imports experimental packages or embeds model endpoints or keys', async () => {
    const srcRoot = join(import.meta.dirname, '..', '..', 'src', 'pet')
    const files = (await readdir(srcRoot, { recursive: true })).filter(name => name.endsWith('.ts'))
    for (const name of files) {
      const source = await readFile(join(srcRoot, name), 'utf8')
      expect(source).not.toMatch(/from ['"]@deepseek-ai\/dsh-(cua|speech-to-text)/)
      expect(source).not.toMatch(/[\w-]*experimental\//)
    }
    const adapter = await readFile(join(srcRoot, 'adapter.ts'), 'utf8')
    expect(adapter).not.toMatch(/api[_-]?key\s*[:=]\s*['"]/i)
    expect(adapter).not.toMatch(/https?:\/\/[^\s'"]+(chat\/completions|v1\/messages)/)
  })
})
