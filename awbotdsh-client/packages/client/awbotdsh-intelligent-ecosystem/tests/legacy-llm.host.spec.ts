// Node-host suite for the shared model-gateway wrapper: src/llm.ts.
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { createLlmRunner, isPlatformProviderId, parseJsonReply } from '../src/llm.ts'

interface Chunk {
  type: string
  text?: string
  reason?: { kind: string; failure?: { message: string } }
}

/** 最小宿主：只提供 llm 与 agentDefaultModel 两个被注入的服务。 */
function makeCtx (llm: Record<string, unknown>, selection: { provider: string; model: string } | null = { provider: 'host', model: 'default' }): Context {
  const ctx = new Context()
  ctx.provide('llm', llm as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => selection ?? { provider: '', model: '' } } as never)
  return ctx
}

/** 按顺序回放每一轮流式分片，并记录收到的请求。 */
function scriptedRounds (rounds: Chunk[][]) {
  const requests: Array<Record<string, unknown>> = []
  const configs: Array<Record<string, unknown>> = []
  let index = 0
  return {
    requests,
    configs,
    prepareCall: async (config: Record<string, unknown>) => {
      configs.push(config)
      return {
        config: { provider: 'host', model: 'default' },
        stream: async function* (request: Record<string, unknown>) {
          requests.push(request)
          const chunks = rounds[index++] ?? []
          for (const chunk of chunks) yield chunk
        },
      }
    },
  }
}

describe('createLlmRunner catalog', () => {
  it('degrades to an empty provider list when the host directory throws', async () => {
    const runner = createLlmRunner(makeCtx({
      listProviders: () => { throw new Error('adapter registry unavailable') },
      listModels: async () => [],
    }), () => ({ parserSelection: null }))
    await expect(runner.catalog()).resolves.toEqual({
      providers: [],
      defaultSelection: { provider: 'host', model: 'default' },
    })
  })

  it('keeps a provider whose model list fails, and labels platform providers', async () => {
    const runner = createLlmRunner(makeCtx({
      listProviders: () => [{ id: 'aipdd', name: '' }, { id: 'local-one', name: '本地' }],
      listModels: async (provider: string) => {
        if (provider === 'aipdd') throw new Error('offline')
        return [{ id: 'm1', name: '模型一' }]
      },
    }), () => ({ parserSelection: null }), { labelProviderSource: true })
    const catalog = await runner.catalog()
    expect(catalog.providers).toEqual([
      { id: 'aipdd', name: 'aipdd', models: [], source: 'platform' },
      { id: 'local-one', name: '本地', models: [{ id: 'm1', name: '模型一' }], source: 'local' },
    ])
    expect(isPlatformProviderId('awbotdsh-platform-xhs')).toBe(true)
  })

  it('only lists text-capable models in the text model catalog', async () => {
    const runner = createLlmRunner(makeCtx({
      listProviders: () => [{ id: 'mix', name: '混合渠道' }],
      listModels: async () => [
        { id: 'deepseek-chat', name: 'DeepSeek Chat', inputModalities: ['text'] },
        { id: 'gpt-4o', name: 'GPT-4o', inputModalities: ['text', 'image'] },
        { id: 'gpt-image-1', name: 'Image' },
        { id: 'veo-3', name: 'Veo' },
        { id: 'sora-2', name: 'Sora' },
        { id: 'seedream-4', name: 'Seedream' },
        { id: 'whisper-1', name: 'Whisper' },
        { id: 'text-embedding-3-large', name: 'Embedding' },
        { id: 'suno-v4', name: 'Suno' },
        { id: 'upscale-4x', name: 'Upscaler' },
        { id: 'image-only-vl', name: 'Visual', inputModalities: ['image'] },
        { id: 'my-private-llm', name: '私有模型' },
      ],
    }), () => ({ parserSelection: null }))
    const catalog = await runner.catalog()
    expect(catalog.providers[0]?.models.map(model => model.id)).toEqual([
      'deepseek-chat', 'gpt-4o', 'my-private-llm',
    ])
    expect(catalog.providers[0]?.models[1]).toEqual({ id: 'gpt-4o', name: 'GPT-4o', inputModalities: ['text', 'image'] })
  })
})

describe('createLlmRunner selection', () => {
  it('prefers explicit selection, then settings, then the host default', () => {
    const runner = createLlmRunner(makeCtx({ listProviders: () => [] }, { provider: 'host', model: 'd' }), () => ({
      parserSelection: { provider: 'saved', model: 'm' },
    }))
    expect(runner.selection({ provider: 'explicit', model: 'e' })).toEqual({ provider: 'explicit', model: 'e' })
    expect(runner.selection()).toEqual({ provider: 'saved', model: 'm' })
  })

  it('lists the host default first in the catalog while keeping the saved choice as selection', async () => {
    const runner = createLlmRunner(makeCtx({
      listProviders: () => [{ id: 'p', name: 'P' }],
      listModels: async () => [{ id: 'm1', name: 'M1' }, { id: 'm2', name: 'M2' }],
    }, { provider: 'p', model: 'm2' }), () => ({ parserSelection: { provider: 'p', model: 'm1' } }))
    const catalog = await runner.catalog()
    expect(catalog.defaultSelection).toEqual({ provider: 'p', model: 'm2' })
    expect(runner.selection()).toEqual({ provider: 'p', model: 'm1' })
  })

  it('reports an actionable error when nothing is configured', () => {
    const runner = createLlmRunner(makeCtx({ listProviders: () => [] }, null), () => ({ parserSelection: null }), {
      selectionHint: '请先在「设置 → 模型」绑定模型',
    })
    expect(() => runner.selection()).toThrow('请先在「设置 → 模型」绑定模型')
  })
})

describe('createLlmRunner complete', () => {
  function runnerWith (rounds: Chunk[][], options: { continuation?: boolean } = {}) {
    const script = scriptedRounds(rounds)
    const runner = createLlmRunner(makeCtx({ ...script }), () => ({ parserSelection: null }), options)
    return { runner, script }
  }

  it('returns the text of a normally finished stream', async () => {
    const { runner } = runnerWith([[{ type: 'text-delta', text: ' 你好 ' }, { type: 'finish', reason: { kind: 'stop' } }]])
    await expect(runner.complete({ system: 's', user: 'u' })).resolves.toBe('你好')
  })

  it('continues after max-tokens and concatenates the rounds', async () => {
    const { runner, script } = runnerWith([
      [{ type: 'text-delta', text: '前半' }, { type: 'finish', reason: { kind: 'max-tokens' } }],
      [{ type: 'text-delta', text: '后半' }, { type: 'finish', reason: { kind: 'stop' } }],
    ], { continuation: true })
    await expect(runner.complete({ system: 's', user: 'u' })).resolves.toBe('前半后半')
    expect(script.requests).toHaveLength(2)
    const messages = script.requests[1]?.messages as Array<{ role: string }>
    expect(messages.map(item => item.role)).toEqual(['system', 'user', 'assistant', 'user'])
  })

  it('throws with the partial output when continuation runs out', async () => {
    const truncated: Chunk[] = [{ type: 'text-delta', text: '片段' }, { type: 'finish', reason: { kind: 'max-tokens' } }]
    const { runner } = runnerWith([truncated, truncated, truncated], { continuation: true })
    await expect(runner.complete({ system: 's', user: 'u' })).rejects.toMatchObject({
      message: expect.stringContaining('续写后仍被截断'),
      partial: '片段片段片段',
    })
  })

  it('throws on max-tokens when continuation is off', async () => {
    const { runner } = runnerWith([[{ type: 'text-delta', text: 'A' }, { type: 'finish', reason: { kind: 'max-tokens' } }]])
    await expect(runner.complete({ system: 's', user: 'u' })).rejects.toThrow('max-tokens')
  })

  it('surfaces the failure message of an errored stream', async () => {
    const { runner } = runnerWith([[{ type: 'finish', reason: { kind: 'error', failure: { message: '额度不足' } } }]])
    await expect(runner.complete({ system: 's', user: 'u' })).rejects.toThrow('额度不足')
  })

  it('reports an interrupted stream and unexpected finish kinds', async () => {
    const interrupted = runnerWith([[]])
    await expect(interrupted.runner.complete({ system: 's', user: 'u' })).rejects.toThrow('流中断')
    const toolCalls = runnerWith([[{ type: 'finish', reason: { kind: 'tool-calls' } }]])
    await expect(toolCalls.runner.complete({ system: 's', user: 'u' })).rejects.toThrow('tool-calls')
  })

  it('rejects empty output and honours an aborted signal', async () => {
    const empty = runnerWith([[{ type: 'text-delta', text: '   ' }, { type: 'finish', reason: { kind: 'stop' } }]])
    await expect(empty.runner.complete({ system: 's', user: 'u' })).rejects.toThrow('返回了空内容')
    const aborted = runnerWith([[{ type: 'text-delta', text: 'A' }, { type: 'finish', reason: { kind: 'stop' } }]])
    const controller = new AbortController()
    controller.abort()
    await expect(aborted.runner.complete({ system: 's', user: 'u', signal: controller.signal })).rejects.toThrow()
  })
})

describe('parseJsonReply', () => {
  it('accepts bare, fenced and embedded JSON', () => {
    expect(parseJsonReply('{"a":1}')).toEqual({ a: 1 })
    expect(parseJsonReply('```json\n[1,2]\n```')).toEqual([1, 2])
    expect(parseJsonReply('结论如下：{"a":"含 } 的值"} 完毕')).toEqual({ a: '含 } 的值' })
  })

  it('rejects empty and non-JSON replies with the raw head', () => {
    expect(() => parseJsonReply('   ')).toThrow('模型返回为空')
    expect(() => parseJsonReply('没有 JSON')).toThrow('没有返回合法 JSON')
  })
})
