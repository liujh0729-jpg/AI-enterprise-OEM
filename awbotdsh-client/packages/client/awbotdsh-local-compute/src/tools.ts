/**
 * 本地算力工具：让 Agent 直接使用本机算力（状态查询与本地推理）。
 *
 * 工具结果只含产物与用量证据，不含任何积分、价格或余额。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { LocalComputeService } from './service.js'

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** 转义后截断：工具结果进入对话记录，必须是有界的纯文本。 */
function bounded(value: unknown, max = 24_000): string {
  return JSON.stringify(value)
    .replace(/[<>&]/g, (character) => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
    .slice(0, max)
}

/** 本地推理超时：与执行器内部上限一致。 */
const RUN_TIMEOUT_MS = 10 * 60_000

/**
 * 生成本地算力工具集。
 * @param service - 本地算力服务。
 * @returns 工具定义列表。
 */
export function localComputeTools(service: LocalComputeService): ToolDefinition[] {
  return [
    defineTool({
      name: 'awbotdsh_local_compute_status',
      description: 'Report this machine\'s local compute: whether the AIPDD API key is configured (masked), Ollama and ComfyUI online state, the shared-compute acceptance state, and the available capabilities. Read-only; never returns secret values or points. 中文：查看本机算力状态：AIPDD API Key 是否已配置（掩码）、Ollama 与 ComfyUI 是否在线、共享算力接单状态与可用能力；只读，不返回密钥值或积分。',
      parameters: {
        refresh: { type: 'boolean' as const, description: 'Force a fresh probe instead of the 10-second cache.' },
      },
      output,
      timeoutMs: 30_000,
      execute: async (args: Record<string, unknown>) => bounded(await service.snapshot(args.refresh === true)),
    }),
    defineTool({
      name: 'awbotdsh_local_infer',
      description: 'Run one text inference on the local Ollama model and return the answer plus usage evidence (token counts, elapsed time). Use the status tool first to confirm Ollama is online. This tool never reports points or cost. 中文：用本机 Ollama 模型做一次文本推理，返回回答与用量证据（token 数、耗时）；先调用状态工具确认 Ollama 在线；本工具不返回积分或费用。',
      parameters: {
        prompt: { type: 'string' as const, required: true, description: 'User prompt. At most 32k characters.' },
        model: { type: 'string' as const, description: 'Model name; the plugin default when omitted.' },
        system: { type: 'string' as const, description: 'Optional system instruction.' },
      },
      output,
      timeoutMs: RUN_TIMEOUT_MS,
      execute: async (args: Record<string, unknown>, context?: { signal?: AbortSignal }) => {
        const prompt = typeof args.prompt === 'string' ? args.prompt : ''
        if (!prompt.trim()) throw new Error('请提供 prompt')
        const executor = service.executorFor('llm')
        if (!executor) throw new Error('本地推理执行器不可用')
        const messages = [
          ...(typeof args.system === 'string' && args.system.trim() ? [{ role: 'system', content: args.system }] : []),
          { role: 'user', content: prompt },
        ]
        const result = await executor.run(
          { id: `tool-${Date.now()}`, kind: 'llm', payload: { messages, ...(typeof args.model === 'string' && args.model.trim() ? { model: args.model } : {}) } },
          context?.signal ?? AbortSignal.timeout(RUN_TIMEOUT_MS),
        )
        if (!result.ok) throw new Error(result.error || '本地推理失败')
        return bounded({ output: result.output, usage: result.usage })
      },
    }),
  ]
}
