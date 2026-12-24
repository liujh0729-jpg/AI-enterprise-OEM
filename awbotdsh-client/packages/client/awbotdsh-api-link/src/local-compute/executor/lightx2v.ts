/**
 * LightX2V 执行器：视频生成。
 *
 * 协议与参考实现一致：
 * - 状态：`GET /v1/service/status`。
 * - 提交：`POST /v1/tasks/video/`，404/405 时回退 `POST /v1/tasks/`，返回任务 id。
 * - 轮询：`GET /v1/tasks/{id}/status`，终态取 `status`；成功后 `GET /v1/tasks/{id}/result` 取产物。
 * - 取消：`DELETE /v1/tasks/running`。
 *
 * 只连回环地址；结果只含产物引用与耗时，不含任何积分。
 */
import { assertLoopbackUrl } from '../environment/probe.js'
import type { ComputeTask, TaskExecutor, TaskResult } from './types.js'

const POLL_MS = 2_000
const TASK_TIMEOUT_MS = 60 * 60 * 1000

/** 从任意 JSON 中读任务 id：兼容 `task_id` / `taskId` / `id`。 */
function taskIdOf(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  const row = body as Record<string, unknown>
  const data = row.data && typeof row.data === 'object' ? row.data as Record<string, unknown> : row
  for (const key of ['task_id', 'taskId', 'id']) {
    const value = data[key]
    if (typeof value === 'string' && value) return value
    if (typeof value === 'number') return String(value)
  }
  return ''
}

/**
 * 创建 LightX2V 执行器。
 * @param baseUrl - LightX2V 服务回环地址。
 * @param kind - 任务类别（图像或视频），仅用于归类。
 * @returns 执行器。
 */
export function createLightX2vExecutor(baseUrl: string, kind: 'comfyui-image' | 'comfyui-video'): TaskExecutor {
  return {
    kind: `lightx2v-${kind === 'comfyui-video' ? 'video' : 'image'}`,
    async run(task: ComputeTask, signal: AbortSignal): Promise<TaskResult> {
      const started = Date.now()
      const base = assertLoopbackUrl(baseUrl)
      const combined = AbortSignal.any([signal, AbortSignal.timeout(TASK_TIMEOUT_MS)])
      try {
        let created = await fetch(`${base}/v1/tasks/video/`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(task.payload),
          signal: combined,
        })
        if (created.status === 404 || created.status === 405) {
          created = await fetch(`${base}/v1/tasks/`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(task.payload),
            signal: combined,
          })
        }
        if (!created.ok) return { ok: false, error: `LightX2V 拒绝任务：HTTP ${created.status}`, usage: { elapsedMs: Date.now() - started } }
        const taskId = taskIdOf(await created.json())
        if (!taskId) return { ok: false, error: 'LightX2V 未返回任务号', usage: { elapsedMs: Date.now() - started } }

        while (!combined.aborted) {
          await new Promise((resolve) => setTimeout(resolve, POLL_MS))
          const polled = await fetch(`${base}/v1/tasks/${encodeURIComponent(taskId)}/status`, { signal: combined })
          if (!polled.ok) continue
          const body = (await polled.json()) as Record<string, unknown>
          const status = String(body.status ?? '')
          if (['succeeded', 'success', 'completed'].includes(status)) {
            const result = await fetch(`${base}/v1/tasks/${encodeURIComponent(taskId)}/result`, { signal: combined })
            const payload: unknown = result.ok ? await result.json().catch((): null => null) : null
            return { ok: true, output: payload ?? body, usage: { elapsedMs: Date.now() - started } }
          }
          if (['failed', 'error', 'canceled', 'cancelled'].includes(status)) {
            return { ok: false, error: typeof body.error === 'string' ? body.error : 'LightX2V 任务失败', usage: { elapsedMs: Date.now() - started } }
          }
        }
        return { ok: false, error: signal.aborted ? '任务已取消' : 'LightX2V 任务超时', usage: { elapsedMs: Date.now() - started } }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error), usage: { elapsedMs: Date.now() - started } }
      } finally {
        if (signal.aborted) await fetch(`${base}/v1/tasks/running`, { method: 'DELETE' }).catch(() => undefined)
      }
    },
  }
}
