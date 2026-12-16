/**
 * Ollama 执行器：把 `llm` 任务转成 `/api/chat` 调用。
 *
 * 只连回环地址；输出正文原样返回，token 数从响应的 `prompt_eval_count` /
 * `eval_count` 读取，作为用量证据上报，不参与计价。
 */
import { assertLoopbackUrl } from '../environment/probe.js'
import { safeJson } from './parse.js'
import type { ComputeTask, RunHooks, TaskExecutor, TaskResult } from './types.js'

/** 一次 chat 请求的超时上限：与参考实现的 Ollama 推理长超时一致（24 小时），由取消信号兜底。 */
const CHAT_TIMEOUT_MS = 24 * 60 * 60 * 1000

/** 从任务参数读消息，缺省时把 `prompt` 当成一条用户消息。 */
function messagesOf(payload: Record<string, unknown>): Array<{ role: string; content: string }> {
  const raw = Array.isArray(payload.messages) ? payload.messages : []
  const messages = raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const row = entry as Record<string, unknown>
    const role = typeof row.role === 'string' ? row.role : ''
    const content = typeof row.content === 'string' ? row.content : ''
    return ['system', 'user', 'assistant'].includes(role) && content ? [{ role, content }] : []
  })
  if (messages.length) return messages
  const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : ''
  return prompt ? [{ role: 'user', content: prompt }] : []
}

interface OllamaChatResponse {
  message?: { content?: string }
  prompt_eval_count?: number
  eval_count?: number
}

/**
 * 创建 Ollama 执行器。
 * @param baseUrl - Ollama 回环地址。
 * @param defaultModel - 任务未指定模型时使用的模型名。
 * @returns 执行器。
 */
export function createOllamaExecutor(baseUrl: string, defaultModel: string): TaskExecutor {
  return {
    kind: 'llm',
    async run(task: ComputeTask, signal: AbortSignal, hooks?: RunHooks): Promise<TaskResult> {
      const started = Date.now()
      const base = assertLoopbackUrl(baseUrl)
      const messages = messagesOf(task.payload)
      if (!messages.length) return { ok: false, error: '任务缺少 messages 或 prompt', usage: { elapsedMs: 0 } }
      const model = typeof task.payload.model === 'string' && task.payload.model.trim() ? task.payload.model.trim() : defaultModel
      const timeout = AbortSignal.timeout(CHAT_TIMEOUT_MS)
      try {
        const request = { model, messages, stream: false }
        const response = await fetch(`${base}/api/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(request),
          signal: AbortSignal.any([signal, timeout]),
        })
        const text = await response.text()
        // 原始响应原样交给观察者落盘：sidecar 自己解析，插件不做解释。
        hooks?.onRaw?.({ request, response: { status: response.status, body: safeJson(text) } })
        if (!response.ok) {
          return { ok: false, error: `Ollama 返回 HTTP ${response.status}`, usage: { elapsedMs: Date.now() - started } }
        }
        const body = safeJson(text) as OllamaChatResponse
        return {
          ok: true,
          output: body.message?.content ?? '',
          usage: {
            elapsedMs: Date.now() - started,
            ...(typeof body.prompt_eval_count === 'number' ? { promptTokens: body.prompt_eval_count } : {}),
            ...(typeof body.eval_count === 'number' ? { completionTokens: body.eval_count } : {}),
          },
        }
      } catch (error) {
        const reason = signal.aborted ? '任务已取消' : error instanceof Error ? error.message : String(error)
        return { ok: false, error: reason, usage: { elapsedMs: Date.now() - started } }
      }
    },
  }
}
