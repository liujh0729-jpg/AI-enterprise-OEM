import { randomUUID } from 'node:crypto';
import { text } from '../common/api';

/**
 * Anthropic Messages 协议（`/v1/messages`）与 Chat Completions 的双向翻译层。
 *
 * 官方 AIPDD 文档（https://app.aipdd.work/docs/）把 `POST /v1/messages` 列为与
 * `/v1/responses` 同级的协议入口，并把 `x-api-key` 作为鉴权头。网关只对接上游的
 * `/chat/completions`，因此这里做三件事：请求体把 system / messages / tools /
 * tool_use / tool_result 翻译成 chat 口径，响应体把 `choices` 包成 Anthropic 的
 * `content` 块，流式把 chat 的 `data:` 增量改写成 `message_start` /
 * `content_block_*` / `message_delta` / `message_stop` 事件序列。
 * 计费仍按翻译后的 chat 口径结算。
 */

/** Messages 请求里没对上 chat 字段的部分，翻译后原样丢弃的键（避免上游严格校验报错）。 */
const CHAT_KEEP_KEYS = [
  'temperature',
  'top_p',
  'max_tokens',
  'stop_sequences',
  'metadata',
];

function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '')}`;
}

/** Anthropic content 可以是字符串或块数组，这里只取文本块并拼成字符串。 */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return text(content ?? '');
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return '';
      const item = part as Record<string, unknown>;
      if (item.type === 'text') return text(item.text ?? '');
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/** Anthropic tools 是 `{name, description, input_schema}`，chat 要多套一层 `function`。 */
function toChatTools(tools: unknown): unknown[] | null {
  if (!Array.isArray(tools)) return null;
  const mapped: unknown[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object') continue;
    const item = tool as Record<string, unknown>;
    mapped.push({
      type: 'function',
      function: {
        name: text(item.name),
        description: text(item.description),
        parameters: item.input_schema ??
          item.parameters ?? {
            type: 'object',
            properties: {},
          },
      },
    });
  }
  return mapped.length ? mapped : null;
}

/**
 * Anthropic tool_choice → chat tool_choice：
 * `auto` 原样、`any` 对应 required、`tool` 对应指定函数、`none` 对应 none。
 */
function toChatToolChoice(choice: unknown): unknown {
  if (typeof choice === 'string') {
    if (choice === 'any') return 'required';
    return choice;
  }
  if (!choice || typeof choice !== 'object') return undefined;
  const item = choice as Record<string, unknown>;
  const type = text(item.type).trim();
  if (type === 'tool') {
    return {
      type: 'function',
      function: { name: text(item.name) },
    };
  }
  if (type === 'any') return 'required';
  if (type === 'auto') return 'auto';
  return undefined;
}

/**
 * Messages 请求 → Chat Completions 请求。
 *
 * `system` 落成首条 system；messages 里的文本块拼成 content，
 * `tool_use` 还原成 assistant 的 tool_calls，`tool_result` 还原成 role=tool 消息。
 */
export function toChatPayloadFromMessages(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  const system = contentText(payload.system).trim();
  if (system) messages.push({ role: 'system', content: system });

  const input = Array.isArray(payload.messages) ? payload.messages : [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const role = text(item.role).trim() || 'user';
    const blocks = Array.isArray(item.content) ? item.content : null;
    if (role === 'assistant' && blocks) {
      const textParts: string[] = [];
      const toolCalls: Record<string, unknown>[] = [];
      for (const block of blocks) {
        if (!block || typeof block !== 'object') continue;
        const part = block as Record<string, unknown>;
        if (part.type === 'text') textParts.push(text(part.text ?? ''));
        else if (part.type === 'tool_use') {
          toolCalls.push({
            id: text(part.id) || newId('toolu'),
            type: 'function',
            function: {
              name: text(part.name),
              arguments: JSON.stringify(part.input ?? {}),
            },
          });
        }
      }
      const assistant: Record<string, unknown> = {
        role: 'assistant',
        content: textParts.length ? textParts.join('\n') : null,
      };
      if (toolCalls.length) assistant.tool_calls = toolCalls;
      messages.push(assistant);
      continue;
    }
    if (role === 'user' && blocks) {
      const resultBlocks = blocks.filter(
        (block) =>
          !!block &&
          typeof block === 'object' &&
          (block as Record<string, unknown>).type === 'tool_result',
      );
      if (resultBlocks.length === blocks.length) {
        for (const block of resultBlocks) {
          const part = block as Record<string, unknown>;
          messages.push({
            role: 'tool',
            tool_call_id: text(part.tool_use_id),
            content: contentText(part.content),
          });
        }
        continue;
      }
    }
    messages.push({ role, content: contentText(item.content) });
  }
  if (!messages.some((m) => m.role !== 'system')) {
    messages.push({ role: 'user', content: '' });
  }

  const chat: Record<string, unknown> = {
    model: text(payload.model),
    messages,
    stream: payload.stream === true,
  };
  for (const key of CHAT_KEEP_KEYS) {
    if (payload[key] !== undefined && payload[key] !== null)
      chat[key] = payload[key];
  }
  if (chat.max_tokens === undefined) {
    const maxOutput = Number(payload.max_tokens);
    if (Number.isFinite(maxOutput) && maxOutput > 0)
      chat.max_tokens = Math.floor(maxOutput);
  }
  const tools = toChatTools(payload.tools);
  if (tools) chat.tools = tools;
  const toolChoice = toChatToolChoice(payload.tool_choice);
  if (toolChoice !== undefined) chat.tool_choice = toolChoice;
  return chat;
}

/** Chat 的 finish_reason → Anthropic 的 stop_reason。 */
function stopReasonOf(finish: string): string {
  if (finish === 'length') return 'max_tokens';
  if (finish === 'tool_calls') return 'tool_use';
  if (finish === 'content_filter') return 'end_turn';
  return 'end_turn';
}

/** Chat 的 usage → Anthropic 的 usage（input_tokens / output_tokens）。 */
function toMessagesUsage(
  parsed: Record<string, unknown>,
): Record<string, number> {
  const usage = (parsed.usage as Record<string, unknown>) || {};
  const input = Number(usage.prompt_tokens) || 0;
  const output = Number(usage.completion_tokens) || 0;
  return { input_tokens: input, output_tokens: output };
}

/** Chat 响应 → Anthropic Messages 响应：文本与工具调用都进 `content` 块。 */
export function toMessageObject(
  parsed: Record<string, unknown>,
  options: { model: string; id?: string },
): Record<string, unknown> {
  const choices = Array.isArray(parsed.choices)
    ? (parsed.choices as Record<string, unknown>[])
    : [];
  const content: Record<string, unknown>[] = [];
  let finish = '';
  for (const choice of choices) {
    if (!finish) finish = text(choice.finish_reason).trim();
    const message = (choice.message as Record<string, unknown>) || {};
    const body = contentText(message.content);
    if (body) content.push({ type: 'text', text: body });
    const calls = Array.isArray(message.tool_calls)
      ? (message.tool_calls as Record<string, unknown>[])
      : [];
    for (const call of calls) {
      const fn = (call.function as Record<string, unknown>) || {};
      let input: unknown = {};
      try {
        input = JSON.parse(text(fn.arguments) || '{}') as unknown;
      } catch {
        input = { raw: text(fn.arguments) };
      }
      content.push({
        type: 'tool_use',
        id: text(call.id) || newId('toolu'),
        name: text(fn.name),
        input,
      });
    }
  }
  return {
    id: options.id || newId('msg'),
    type: 'message',
    role: 'assistant',
    model: options.model || text(parsed.model),
    content,
    stop_reason: stopReasonOf(finish),
    stop_sequence: null,
    usage: toMessagesUsage(parsed),
  };
}

function sse(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * 流式翻译器：喂进 chat 的 SSE 文本，吐出 Anthropic Messages 的事件序列
 * （`message_start` → `content_block_start` / `content_block_delta` →
 * `content_block_stop` → `message_delta` → `message_stop`）。
 */
export class MessagesSseTranslator {
  private buffer = '';
  private readonly decoder = new TextDecoder();
  private readonly messageId: string;
  private readonly model: string;
  private started = false;
  private textBlockIndex = -1;
  private text = '';
  private readonly toolBlocks = new Map<
    number,
    { index: number; id: string; name: string; arguments: string }
  >();
  private nextBlockIndex = 0;
  private finished = false;

  constructor(model: string, messageId = newId('msg')) {
    this.model = model;
    this.messageId = messageId;
  }

  /** 首帧：`message_start`，带一个空的 message 快照。 */
  start(): string {
    this.started = true;
    return sse('message_start', {
      type: 'message_start',
      message: {
        id: this.messageId,
        type: 'message',
        role: 'assistant',
        model: this.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  }

  /**
   * 转发一段上游 SSE 文本，返回需要下发给客户端的事件。
   *
   * 上游的 reasoning 增量没有对应块，但 Node 流控只在「这次 pull 有入队」时
   * 继续 pump，所以这里补一条 SSE 注释行当作心跳，避免整条流卡死。
   */
  feed(chunk: Uint8Array): string {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    let out = '';
    for (;;) {
      const index = this.buffer.indexOf('\n');
      if (index < 0) break;
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      out += this.onChunk(data);
    }
    return out || ': ping\n\n';
  }

  /** 收尾：闭合文本 / 工具块，再发 `message_delta` 与 `message_stop`。 */
  end(
    options: {
      usage?: Record<string, unknown>;
      failed?: string;
    } = {},
  ): string {
    if (this.finished) return '';
    this.finished = true;
    let out = '';
    if (!this.started) out += this.start();
    if (this.textBlockIndex >= 0) {
      out += sse('content_block_stop', {
        type: 'content_block_stop',
        index: this.textBlockIndex,
      });
    }
    for (const call of this.toolBlocks.values()) {
      out += sse('content_block_stop', {
        type: 'content_block_stop',
        index: call.index,
      });
    }
    const input = Number(options.usage?.prompt_tokens) || 0;
    const output = Number(options.usage?.completion_tokens) || 0;
    out += sse('message_delta', {
      type: 'message_delta',
      delta: {
        stop_reason: options.failed ? 'end_turn' : 'end_turn',
        stop_sequence: null,
      },
      usage: { output_tokens: output, input_tokens: input },
    });
    out += sse('message_stop', { type: 'message_stop' });
    return out;
  }

  private onChunk(data: string): string {
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return '';
    }
    const choice = Array.isArray(json.choices)
      ? (json.choices[0] as Record<string, unknown>)
      : undefined;
    const delta = (choice?.delta as Record<string, unknown>) || {};
    let out = '';

    const content = typeof delta.content === 'string' ? delta.content : '';
    if (content) {
      if (this.textBlockIndex < 0) {
        this.textBlockIndex = this.nextBlockIndex;
        this.nextBlockIndex += 1;
        out += sse('content_block_start', {
          type: 'content_block_start',
          index: this.textBlockIndex,
          content_block: { type: 'text', text: '' },
        });
      }
      this.text += content;
      out += sse('content_block_delta', {
        type: 'content_block_delta',
        index: this.textBlockIndex,
        delta: { type: 'text_delta', text: content },
      });
    }

    const calls = Array.isArray(delta.tool_calls)
      ? (delta.tool_calls as Record<string, unknown>[])
      : [];
    for (const raw of calls) {
      const slot = Number(raw.index) || 0;
      const fn = (raw.function as Record<string, unknown>) || {};
      let call = this.toolBlocks.get(slot);
      if (!call) {
        const index = this.nextBlockIndex;
        this.nextBlockIndex += 1;
        const id = text(raw.id) || newId('toolu');
        call = { index, id, name: text(fn.name), arguments: '' };
        this.toolBlocks.set(slot, call);
        out += sse('content_block_start', {
          type: 'content_block_start',
          index,
          content_block: {
            type: 'tool_use',
            id,
            name: call.name,
            input: {},
          },
        });
      }
      if (fn.name && !call.name) call.name = text(fn.name);
      const piece = text(fn.arguments ?? '');
      if (piece) {
        call.arguments += piece;
        out += sse('content_block_delta', {
          type: 'content_block_delta',
          index: call.index,
          delta: { type: 'input_json_delta', partial_json: piece },
        });
      }
    }
    return out;
  }
}
