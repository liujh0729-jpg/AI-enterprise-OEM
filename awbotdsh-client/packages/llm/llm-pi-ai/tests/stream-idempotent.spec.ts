/**
 * Idempotent consumption of the pi-ai event stream: retransmitted events are
 * dropped instead of duplicating content, and data after a terminal event is a
 * protocol violation.
 */
import { describe, expect, it } from 'vitest'
import type { AssistantMessage, AssistantMessageEvent, Usage } from '@earendil-works/pi-ai'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { toStreamChunks } from '../src/stream.ts'

const usage: Usage = {
  input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

function message(stopReason: AssistantMessage['stopReason'], content: AssistantMessage['content']): AssistantMessage {
  return {
    role: 'assistant', content, api: 'anthropic-messages', provider: 'test', model: 'm',
    usage, stopReason, timestamp: 0,
  }
}

const partial = message('stop', [{ type: 'text', text: '' }])

async function* events(list: AssistantMessageEvent[]): AsyncIterable<AssistantMessageEvent> {
  yield* list
}

async function collect(list: AssistantMessageEvent[]): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of toStreamChunks(events(list))) chunks.push(chunk)
  return chunks
}

const text = (text: string): StreamChunk => ({ type: 'text-delta', index: 0, text })
const textEnd = (text: string): StreamChunk => ({ type: 'block-end', index: 0, block: { type: 'text', text } })

describe('toStreamChunks idempotency', () => {
  it('drops deltas that arrive after their block ended', async () => {
    const chunks = await collect([
      { type: 'start', partial },
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'text_delta', contentIndex: 0, delta: 'hello', partial },
      { type: 'text_end', contentIndex: 0, content: 'hello', partial },
      // A retransmit of the same tail must not extend the closed block.
      { type: 'text_delta', contentIndex: 0, delta: 'hello', partial },
      { type: 'text_end', contentIndex: 0, content: 'hello', partial },
      { type: 'done', reason: 'stop', message: message('stop', [{ type: 'text', text: 'hello' }]) },
    ])
    const textChunks = chunks.filter(chunk => chunk.type === 'text-delta')
    const endChunks = chunks.filter(chunk => chunk.type === 'block-end')
    expect(textChunks).toEqual([text('hello')])
    expect(endChunks).toEqual([textEnd('hello')])
  })

  it('throws when the stream emits data after its terminal event', async () => {
    await expect(collect([
      { type: 'start', partial },
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'text_end', contentIndex: 0, content: '', partial },
      { type: 'done', reason: 'stop', message: message('stop', [{ type: 'text', text: '' }]) },
      { type: 'text_delta', contentIndex: 0, delta: 'late', partial },
    ])).rejects.toThrow(/after its terminal event/)
  })

  it('ends cleanly when the stream stops right after its terminal event', async () => {
    const chunks = await collect([
      { type: 'start', partial },
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'text_delta', contentIndex: 0, delta: 'ok', partial },
      { type: 'text_end', contentIndex: 0, content: 'ok', partial },
      { type: 'done', reason: 'stop', message: message('stop', [{ type: 'text', text: 'ok' }]) },
    ])
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  })
})
