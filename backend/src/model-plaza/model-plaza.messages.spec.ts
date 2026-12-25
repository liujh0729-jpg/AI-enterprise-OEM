import {
  MessagesSseTranslator,
  toChatPayloadFromMessages,
  toMessageObject,
} from './model-plaza.messages';

/** 把 `event: x\ndata: {...}` 流式文本还原成 [事件名, 数据] 序列，便于断言。 */
function parseEvents(
  text: string,
): { event: string; data: Record<string, unknown> }[] {
  const out: { event: string; data: Record<string, unknown> }[] = [];
  let event = '';
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('event:')) {
      event = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    out.push({ event, data: JSON.parse(data) as Record<string, unknown> });
    event = '';
  }
  return out;
}

function chunkOf(payload: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`);
}

describe('Messages 协议适配层', () => {
  it('把 system 与 messages 摊平成 chat messages，并保留对话参数', () => {
    const chat = toChatPayloadFromMessages({
      model: 'claude-sonnet-4-5',
      system: [{ type: 'text', text: '你是一个助手' }],
      messages: [
        { role: 'user', content: '你好' },
        {
          role: 'assistant',
          content: [{ type: 'text', text: '你好呀' }],
        },
        {
          role: 'user',
          content: [{ type: 'text', text: '今天天气如何' }],
        },
      ],
      temperature: 0.3,
      max_tokens: 512,
      metadata: { user_id: 'u1' },
    });
    expect(chat.model).toBe('claude-sonnet-4-5');
    expect(chat.messages).toEqual([
      { role: 'system', content: '你是一个助手' },
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '你好呀' },
      { role: 'user', content: '今天天气如何' },
    ]);
    expect(chat.temperature).toBe(0.3);
    expect(chat.max_tokens).toBe(512);
    expect(chat.metadata).toEqual({ user_id: 'u1' });
    expect(chat.system).toBeUndefined();
  });

  it('还原工具往返：tool_use 进 tool_calls，tool_result 回 role=tool', () => {
    const chat = toChatPayloadFromMessages({
      model: 'claude-sonnet-4-5',
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '我来查一下' },
            {
              type: 'tool_use',
              id: 'toolu_1',
              name: 'shell',
              input: { cmd: 'ls' },
            },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' },
          ],
        },
        { role: 'user', content: '继续' },
      ],
      tools: [
        {
          name: 'shell',
          description: '执行命令',
          input_schema: { type: 'object' },
        },
      ],
      tool_choice: { type: 'tool', name: 'shell' },
    });
    const messages = chat.messages as Record<string, unknown>[];
    expect(messages[0]).toEqual({
      role: 'assistant',
      content: '我来查一下',
      tool_calls: [
        {
          id: 'toolu_1',
          type: 'function',
          function: { name: 'shell', arguments: '{"cmd":"ls"}' },
        },
      ],
    });
    expect(messages[1]).toEqual({
      role: 'tool',
      tool_call_id: 'toolu_1',
      content: 'ok',
    });
    expect(messages[2]).toEqual({ role: 'user', content: '继续' });
    expect(chat.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'shell',
          description: '执行命令',
          parameters: { type: 'object' },
        },
      },
    ]);
    expect(chat.tool_choice).toEqual({
      type: 'function',
      function: { name: 'shell' },
    });
  });

  it('tool_choice 的 any / auto 映射到 chat 口径', () => {
    expect(
      toChatPayloadFromMessages({
        model: 'm',
        messages: [{ role: 'user', content: 'x' }],
        tool_choice: { type: 'any' },
      }).tool_choice,
    ).toBe('required');
    expect(
      toChatPayloadFromMessages({
        model: 'm',
        messages: [{ role: 'user', content: 'x' }],
        tool_choice: { type: 'auto' },
      }).tool_choice,
    ).toBe('auto');
  });

  it('非流式：chat 响应包成 Anthropic message 对象，文本与工具调用都进 content', () => {
    const message = toMessageObject(
      {
        choices: [
          {
            message: {
              role: 'assistant',
              content: '答案是 42',
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'calc', arguments: '{"x":1}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 20 },
      },
      { model: 'claude-sonnet-4-5', id: 'msg_1' },
    );
    expect(message).toMatchObject({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      content: [
        { type: 'text', text: '答案是 42' },
        {
          type: 'tool_use',
          id: 'call_1',
          name: 'calc',
          input: { x: 1 },
        },
      ],
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 20 },
    });
  });

  it('finish_reason=length 映射为 stop_reason=max_tokens', () => {
    const message = toMessageObject(
      {
        choices: [
          {
            message: { role: 'assistant', content: '截断' },
            finish_reason: 'length',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 2 },
      },
      { model: 'm' },
    );
    expect(message.stop_reason).toBe('max_tokens');
  });

  it('流式：chat 增量翻译成 message_start / content_block_delta / message_delta / message_stop', () => {
    const translator = new MessagesSseTranslator('claude-sonnet-4-5', 'msg_1');
    let out = translator.start();
    out += translator.feed(
      chunkOf({
        choices: [{ delta: { content: '你' } }],
      }),
    );
    out += translator.feed(
      chunkOf({
        choices: [{ delta: { content: '好' } }],
      }),
    );
    out += translator.end({
      usage: { prompt_tokens: 5, completion_tokens: 2 },
    });
    const events = parseEvents(out);
    expect(events[0].event).toBe('message_start');
    expect(events[0].data).toMatchObject({
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [],
      },
    });
    expect(events[1]).toEqual({
      event: 'content_block_start',
      data: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
    });
    expect(events[2]).toEqual({
      event: 'content_block_delta',
      data: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: '你' },
      },
    });
    expect(events[3]).toEqual({
      event: 'content_block_delta',
      data: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: '好' },
      },
    });
    expect(events[4]).toEqual({
      event: 'content_block_stop',
      data: { type: 'content_block_stop', index: 0 },
    });
    expect(events[5]).toMatchObject({
      event: 'message_delta',
      data: {
        type: 'message_delta',
        usage: { input_tokens: 5, output_tokens: 2 },
      },
    });
    expect(events[6]).toEqual({
      event: 'message_stop',
      data: { type: 'message_stop' },
    });
  });

  it('流式：工具调用翻译成 tool_use 块与 input_json_delta', () => {
    const translator = new MessagesSseTranslator('claude-sonnet-4-5', 'msg_1');
    let out = translator.start();
    out += translator.feed(
      chunkOf({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  function: { name: 'calc', arguments: '{"x":' },
                },
              ],
            },
          },
        ],
      }),
    );
    out += translator.feed(
      chunkOf({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: '1}' } }],
            },
          },
        ],
      }),
    );
    out += translator.end({
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    });
    const events = parseEvents(out);
    expect(events[1]).toEqual({
      event: 'content_block_start',
      data: {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: 'call_1',
          name: 'calc',
          input: {},
        },
      },
    });
    expect(events[2]).toEqual({
      event: 'content_block_delta',
      data: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"x":' },
      },
    });
    expect(events[3]).toEqual({
      event: 'content_block_delta',
      data: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '1}' },
      },
    });
    expect(events[4]).toEqual({
      event: 'content_block_stop',
      data: { type: 'content_block_stop', index: 0 },
    });
  });
});
