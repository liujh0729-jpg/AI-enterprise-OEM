/**
 * AIPDDCut 执行器：本地剪辑草稿。
 *
 * 协议与参考实现一致：所有操作都是 `POST {base}/{endpoint}`，
 * 例如 `create_draft`、逐条剪辑指令、`query_draft_status`；
 * HTTP 200 但 `success=false` 也算失败。只连回环地址。
 */
import { assertLoopbackUrl } from '../environment/probe.js'
import type { ComputeTask, TaskExecutor, TaskResult } from './types.js'

const POLL_MS = 1_000
const TASK_TIMEOUT_MS = 30 * 60 * 1000

/**
 * 创建 AIPDDCut 执行器。
 * @param baseUrl - AIPDDCutAPI 回环地址。
 * @returns 执行器。
 */
export function createAipddCutExecutor(baseUrl: string): TaskExecutor {
  return {
    kind: 'aipddcut',
    async run(task: ComputeTask, signal: AbortSignal): Promise<TaskResult> {
      const started = Date.now()
      const base = assertLoopbackUrl(baseUrl)
      const endpoint = typeof task.payload.endpoint === 'string' ? task.payload.endpoint.trim() : ''
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(endpoint)) {
        return { ok: false, error: '缺少合法的 endpoint', usage: { elapsedMs: 0 } }
      }
      const body = task.payload.body && typeof task.payload.body === 'object' ? task.payload.body : {}
      try {
        const response = await fetch(`${base}/${endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.any([signal, AbortSignal.timeout(TASK_TIMEOUT_MS)]),
        })
        const payload: unknown = await response.json().catch((): null => null)
        const row = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
        if (!response.ok || row.success === false) {
          const reason = typeof row.message === 'string' && row.message ? row.message : `HTTP ${response.status}`
          return { ok: false, error: `AIPDDCutAPI /${endpoint}：${reason}`, usage: { elapsedMs: Date.now() - started } }
        }
        const draftId = typeof row.draftId === 'string' ? row.draftId : ''
        // 需要等待成片的操作才轮询草稿状态；其余操作直接返回响应。
        const final = draftId && task.payload.waitForDraft === true
          ? await waitDraft(base, draftId, signal, started)
          : { ok: true as const, output: payload, usage: { elapsedMs: Date.now() - started } }
        return final
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error), usage: { elapsedMs: Date.now() - started } }
      }
    },
  }
}

async function waitDraft(base: string, draftId: string, signal: AbortSignal, started: number): Promise<TaskResult> {
  const deadline = started + TASK_TIMEOUT_MS
  while (Date.now() < deadline && !signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    const response = await fetch(`${base}/query_draft_status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ task_id: draftId }),
      signal,
    })
    if (!response.ok) continue
    const body = (await response.json()) as Record<string, unknown>
    const status = String(body.status ?? '')
    if (['success', 'succeeded', 'completed'].includes(status)) {
      return { ok: true, output: body, usage: { elapsedMs: Date.now() - started } }
    }
    if (['failed', 'error'].includes(status)) {
      return { ok: false, error: typeof body.message === 'string' ? body.message : '草稿生成失败', usage: { elapsedMs: Date.now() - started } }
    }
  }
  return { ok: false, error: signal.aborted ? '任务已取消' : '草稿生成超时', usage: { elapsedMs: Date.now() - started } }
}
