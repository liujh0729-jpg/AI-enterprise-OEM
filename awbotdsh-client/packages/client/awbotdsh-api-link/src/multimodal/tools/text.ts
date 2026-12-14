import {
  AIPDD_DEFAULT_BASE_URL,
  AIPDD_ENDPOINTS,
  aipddBaseUrl,
  apiJson,
  chooseModel,
  hasAipddKey,
  listModels,
} from '../gateway.js'
import { array, groupedModels, json, numberOr, object, output, tool } from '../toolkit.js'
import { strOf } from '../toolkit.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'


function textMessages(args: Record<string, unknown>): Array<{ role: string; content: string }> {
  const messages = array(args.messages).flatMap((entry) => {
    const item = object(entry)
    const role = strOf(item.role).trim()
    const content = typeof item.content === 'string' ? item.content : ''
    return ['system', 'user', 'assistant'].includes(role) && content ? [{ role, content }] : []
  })
  if (messages.length === 0) {
    const prompt = strOf(args.prompt).trim()
    if (!prompt) throw new Error('请提供 messages 或 prompt')
    messages.push({ role: 'user', content: prompt })
  }
  const system = strOf(args.system).trim()
  return system ? [{ role: 'system', content: system }, ...messages] : messages
}

export function textAipddTools(ctx: Context): ToolDefinition[] {
  return [
    tool({
      name: 'aipdd_capabilities',
      description: '查看当前 AIPDD_API_KEY 是否可用，以及已解锁的模型 ID 和全部端点：文本、图片生成/编辑、视频、语音合成、嵌入、决策、ASR。选型前先调用它，模型 ID 会按 kind 分组；未配置时返回明确提示。',
      parameters: {},
      output,
      async execute(_args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const base = aipddBaseUrl()
        const endpoints = Object.fromEntries(Object.entries(AIPDD_ENDPOINTS).map(([key, path]) => [key, `${base}${path}`]))
        if (!(await hasAipddKey(ctx))) {
          return json({ configured: false, baseUrl: base, endpoints, hint: '请先配置 AIPDD_API_KEY：在「基础设置 → API 聚合设置」填写' })
        }
        try {
          const models = await listModels(ctx, exec.signal)
          return json({
            configured: true,
            defaultBaseUrl: AIPDD_DEFAULT_BASE_URL,
            baseUrl: base,
            endpoints,
            modelCount: models.length,
            models: groupedModels(models),
          })
        } catch (error) {
          return json({
            configured: true,
            baseUrl: base,
            endpoints,
            modelsError: error instanceof Error ? error.message : String(error),
          })
        }
      },
    }),
    tool({
      name: 'aipdd_chat',
      description: 'AIPDD 文本 LLM，OpenAI 兼容 POST /chat/completions：支持 system/user/assistant 消息、system 提示、maxTokens、temperature，返回 text 与 usage。用于对话、写作、摘要、分类和把其他媒体结果的文本后处理；模型省略时自动选择当前 Key 可用的文本模型。',
      parameters: {
        messages: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'OpenAI messages 数组' },
        prompt: { type: 'string', description: '没有 messages 时的用户提示' },
        system: { type: 'string', description: '系统提示' },
        model: { type: 'string', description: 'AIPDD 模型 ID；省略时自动选文本模型' },
        maxTokens: { type: 'number', description: '最大输出 token' },
        temperature: { type: 'number', description: '采样温度' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const messages = textMessages(args)
        const model = await chooseModel(ctx, 'text', args.model, exec.signal)
        const result = object(await apiJson(ctx, AIPDD_ENDPOINTS.chat, {
          json: {
            model,
            messages,
            ...(args.maxTokens === undefined ? {} : { max_tokens: Math.max(1, Math.round(numberOr(args.maxTokens, 1024))) }),
            ...(args.temperature === undefined ? {} : { temperature: numberOr(args.temperature, 0.7) }),
          },
          signal: exec.signal,
          timeoutMs: 120_000,
        }))
        const choice = object(array(result.choices)[0])
        const text = strOf(object(choice.message).content || choice.text || result.output_text)
        return json({ model, text, usage: result.usage ?? null, ...(text ? {} : { response: result }) })
      },
    }),
    tool({
      name: 'aipdd_embeddings',
      description: 'AIPDD 文本向量嵌入，POST /embeddings：单条 text 或最多 64 条 texts，返回与输入顺序一致的 vectors。用于建索引、语义检索、聚类和相似度计算；模型省略时自动选择嵌入模型。',
      parameters: {
        text: { type: 'string', description: '单条文本' },
        texts: { type: 'array', items: { type: 'string' }, description: '多条文本，最多 64 条' },
        model: { type: 'string', description: '嵌入模型；省略时自动选择' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const texts = array(args.texts).map(value => strOf(value)).filter(Boolean).slice(0, 64)
        if (texts.length === 0 && typeof args.text === 'string' && args.text.trim()) texts.push(args.text.trim())
        if (texts.length === 0) throw new Error('请提供 text 或 texts')
        const model = await chooseModel(ctx, 'embedding', args.model, exec.signal)
        const result = object(await apiJson(ctx, AIPDD_ENDPOINTS.embeddings, {
          json: { model, input: texts.length === 1 ? texts[0] : texts },
          signal: exec.signal,
          timeoutMs: 120_000,
        }))
        const vectors = array(result.data).map(entry => array(object(entry).embedding))
        return json({ model, vectors, usage: result.usage ?? null })
      },
    }),
    tool({
      name: 'aipdd_systemone',
      description: 'AIPDD 决策模型，POST /systemone：输入 input 文本、messages 或自定义 payload，返回原始 response。用于路由、判定、打标等结构化决策；模型省略时自动选择 decision 模型。',
      parameters: {
        input: { type: 'string', description: '输入文本' },
        messages: { type: 'array', items: { type: 'object', additionalProperties: true }, description: '可选消息数组' },
        payload: { type: 'object', additionalProperties: true, description: '可选上游附加字段' },
        model: { type: 'string', description: '决策模型；省略时自动选择' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const model = await chooseModel(ctx, 'decision', args.model, exec.signal)
        const payload = object(args.payload)
        const messages = array(args.messages)
        const input = strOf(args.input).trim()
        if (!input && messages.length === 0 && Object.keys(payload).length === 0) {
          throw new Error('请提供 input、messages 或 payload')
        }
        const body: Record<string, unknown> = { ...payload, model }
        if (messages.length > 0) body.messages = messages
        else if (input) body.input = input
        const result = await apiJson(ctx, AIPDD_ENDPOINTS.systemone, {
          json: body,
          signal: exec.signal,
          timeoutMs: 120_000,
        })
        return json({ model, response: result })
      },
    }),
  ]
}
