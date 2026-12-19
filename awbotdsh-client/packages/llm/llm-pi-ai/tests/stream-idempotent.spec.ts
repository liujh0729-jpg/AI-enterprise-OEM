/**
 * Idempotent consumption of the pi-ai event stream: retransmitted events are
 * dropped instead of duplicating content, and data after a terminal event is
 * dropped rather than failing a message the consumer may already have committed.
 */
import { describe, expect, it } from 'vitest'
import type { AssistantMessage, AssistantMessageEvent, ToolCall, Usage } from '@earendil-works/pi-ai'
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

const toolCall: ToolCall = { type: 'toolCall', id: 'call_1', name: 'count', arguments: { x: 1 } }
// A partial whose content already carries the tool call at index 1, so the
// toolcall_start/delta events can read its id and name.
const partialTwo = message('stop', [{ type: 'text', text: '' }, toolCall])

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

  it('drops a repeated block start for an index that already ended', async () => {
    const chunks = await collect([
      { type: 'start', partial },
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'text_end', contentIndex: 0, content: 'hello', partial },
      // A retransmit of the block's opening must not reopen the closed block.
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'done', reason: 'stop', message: message('stop', [{ type: 'text', text: 'hello' }]) },
    ])
    expect(chunks.filter(chunk => chunk.type === 'block-start')).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
    ])
  })

  it('emits one block start for a repeated text_start on the same index', async () => {
    const chunks = await collect([
      { type: 'start', partial },
      { type: 'text_start', contentIndex: 0, partial },
      // A retransmitted start before any end must not open a second block.
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'text_delta', contentIndex: 0, delta: 'hello', partial },
      { type: 'text_end', contentIndex: 0, content: 'hello', partial },
      { type: 'done', reason: 'stop', message: message('stop', [{ type: 'text', text: 'hello' }]) },
    ])
    expect(chunks.filter(chunk => chunk.type === 'block-start')).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
    ])
  })

  it('ends cleanly when the stream emits data after its terminal event', async () => {
    const chunks = await collect([
      { type: 'start', partial },
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'text_end', contentIndex: 0, content: '', partial },
      { type: 'done', reason: 'stop', message: message('stop', [{ type: 'text', text: '' }]) },
      { type: 'text_delta', contentIndex: 0, delta: 'late', partial },
    ])
    // The finished message is already committed downstream: the late event is
    // dropped with a diagnostic, not turned into a stream failure.
    expect(chunks.map(chunk => chunk.type)).toEqual(['block-start', 'block-end', 'usage', 'finish'])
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

describe('toStreamChunks when the last block never ends', () => {
  it('finishes an open text block without an implicit block-end', async () => {
    const chunks = await collect([
      { type: 'start', partial },
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'text_delta', contentIndex: 0, delta: 'half', partial },
      // No text_end: the provider's terminal event arrives mid-block.
      { type: 'done', reason: 'stop', message: message('stop', [{ type: 'text', text: 'half' }]) },
    ])
    // The open block stays open: no synthesized block-end, and no second start
    // or leaked block after the terminal event.
    expect(chunks.slice(0, -2)).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      text('half'),
    ])
    expect(chunks.filter(chunk => chunk.type === 'block-end')).toEqual([])
    expect(chunks.filter(chunk => chunk.type === 'block-start')).toHaveLength(1)
    expect(chunks.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('finishes an open tool block without an implicit block-end', async () => {
    const chunks = await collect([
      { type: 'start', partial: partialTwo },
      { type: 'toolcall_start', contentIndex: 1, partial: partialTwo },
      { type: 'toolcall_delta', contentIndex: 1, delta: '{"x":', partial: partialTwo },
      // No toolcall_end: the message completes with the call still streaming.
      { type: 'done', reason: 'toolUse', message: message('toolUse', [{ type: 'text', text: '' }, toolCall]) },
    ])
    expect(chunks.slice(0, -2)).toEqual([
      { type: 'block-start', index: 1, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 1, id: 'call_1', name: 'count', argumentsDelta: '{"x":' },
    ])
    expect(chunks.filter(chunk => chunk.type === 'block-end')).toEqual([])
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'tool-calls' } })
  })

  it('finishes an open text block on a terminal error without an implicit block-end', async () => {
    const failure = message('error', [{ type: 'text', text: 'half' }])
    const chunks = await collect([
      { type: 'start', partial },
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'text_delta', contentIndex: 0, delta: 'half', partial },
      { type: 'error', reason: 'error', error: failure },
    ])
    expect(chunks.slice(0, -2)).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      text('half'),
    ])
    expect(chunks.filter(chunk => chunk.type === 'block-end')).toEqual([])
    expect(chunks.at(-2)).toEqual({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
    expect(chunks.at(-1)).toMatchObject({
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'PI_AI_ERROR', message: 'pi-ai stream error' } },
    })
  })

  it('emits only usage and finish for an empty stream', async () => {
    const chunks = await collect([
      { type: 'start', partial },
      { type: 'done', reason: 'stop', message: message('stop', []) },
    ])
    // No block ever opened, so no block-start (or block-end) is emitted, and the
    // contentless completion is reported as an EMPTY_RESPONSE finish, not thrown.
    expect(chunks).toHaveLength(2)
    expect(chunks[0]).toEqual({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
    expect(chunks[1]).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: {
      code: 'EMPTY_RESPONSE',
      message: 'model "m" returned a completed response with no content',
    } } })
    expect(chunks[1]).toHaveProperty('replayState.blocks', [])
  })

  it('keeps interleaved blocks in order and drops a retransmitted delta and start', async () => {
    const chunks = await collect([
      { type: 'start', partial },
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'text_delta', contentIndex: 0, delta: 'a', partial },
      { type: 'thinking_start', contentIndex: 1, partial },
      { type: 'thinking_delta', contentIndex: 1, delta: 'think', partial },
      { type: 'text_delta', contentIndex: 0, delta: 'b', partial },
      { type: 'text_end', contentIndex: 0, content: 'ab', partial },
      // Retransmits of the closed text block: neither may reopen or extend it.
      { type: 'text_delta', contentIndex: 0, delta: 'b', partial },
      { type: 'text_start', contentIndex: 0, partial },
      { type: 'thinking_end', contentIndex: 1, content: 'think', partial },
      { type: 'done', reason: 'stop', message: message('stop', [{ type: 'text', text: 'ab' }, { type: 'thinking', thinking: 'think' }]) },
    ])
    expect(chunks.slice(0, -2)).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'a' },
      { type: 'block-start', index: 1, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 1, text: 'think' },
      { type: 'text-delta', index: 0, text: 'b' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'ab' } },
      { type: 'block-end', index: 1, block: { type: 'reasoning', text: 'think' } },
    ])
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  })
})
