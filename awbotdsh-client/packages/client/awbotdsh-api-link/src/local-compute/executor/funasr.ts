/**
 * FunASR 执行器：语音识别。
 *
 * 协议与参考实现一致：
 * - 健康：`GET /health`；心跳：`GET /heartbeat`。
 * - 提交：`POST /jobs`，body `{ capabilityCode, inputs, runtimeOptions, output: { directory } }`，
 *   返回 `jobId`。
 * - 轮询：`GET /jobs/{jobId}`，`status` 为 succeeded / failed / canceled 终态，
 *   其余状态带 `progress`（0–100）。
 * - 取消：`POST /jobs/{jobId}/cancel`。
 *
 * 只连回环地址；结果只含转写产物与耗时，不含任何积分。
 */
import { assertLoopbackUrl } from '../environment/probe.js'
import type { ComputeTask, TaskExecutor, TaskResult } from './types.js'

/** 轮询间隔与总超时（与参考实现一致：2 秒轮询，默认 2 小时）。 */
const POLL_MS = 2_000
const TASK_TIMEOUT_MS = 2 * 60 * 60 * 1000

interface JobState {
  status?: string
  progress?: number
  result?: unknown
  errorCode?: unknown
  errorMessage?: unknown
}

/** 读任务状态；错误码与错误信息原样保留，用于失败诊断。 */
async function readJob(base: string, jobId: string, signal: AbortSignal): Promise<JobState> {
  const response = await fetch(`${base}/jobs/${encodeURIComponent(jobId)}`, { signal })
  if (!response.ok) throw new Error(`FunASR 返回 HTTP ${response.status}`)
  const body: unknown = await response.json()
  return body && typeof body === 'object' ? body as JobState : {}
}

/** 失败原因：优先服务端错误信息，其次错误码，最后兜底文案。 */
function failureReason(job: JobState, fallback: string): string {
  const message = typeof job.errorMessage === 'string' ? job.errorMessage.trim() : ''
  if (message) return message
  const code = job.errorCode !== undefined && job.errorCode !== null ? String(job.errorCode) : ''
  return code ? `${fallback}（错误码 ${code}）` : fallback
}

/**
 * 创建 FunASR 执行器。
 * @param baseUrl - FunASR 服务回环地址。
 * @param outputDir - 产物目录（由调用方从 dataRoot 派生）。
 * @returns 执行器。
 */
export function createFunasrExecutor(baseUrl: string, outputDir: string): TaskExecutor {
  return {
    kind: 'funasr',
    async run(task: ComputeTask, signal: AbortSignal): Promise<TaskResult> {
      const started = Date.now()
      const base = assertLoopbackUrl(baseUrl)
      const timeout = AbortSignal.timeout(TASK_TIMEOUT_MS)
      const combined = AbortSignal.any([signal, timeout])
      let jobId = ''
      try {
        const created = await fetch(`${base}/jobs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            capabilityCode: typeof task.payload.capabilityCode === 'string' ? task.payload.capabilityCode : '',
            inputs: task.payload.inputs ?? {},
            runtimeOptions: task.payload.runtimeOptions ?? {},
            output: { directory: outputDir },
          }),
          signal: combined,
        })
        if (!created.ok) return { ok: false, error: `FunASR 拒绝任务：HTTP ${created.status}`, usage: { elapsedMs: Date.now() - started } }
        const createdBody = (await created.json()) as { jobId?: string }
        jobId = typeof createdBody.jobId === 'string' ? createdBody.jobId : ''
        if (!jobId) return { ok: false, error: 'FunASR 未返回 jobId', usage: { elapsedMs: Date.now() - started } }

        while (!combined.aborted) {
          await new Promise((resolve) => setTimeout(resolve, POLL_MS))
          const job = await readJob(base, jobId, combined)
          if (job.status === 'succeeded') return { ok: true, output: job.result ?? null, usage: { elapsedMs: Date.now() - started } }
          if (job.status === 'failed' || job.status === 'canceled') {
            return {
              ok: false,
              error: failureReason(job, `FunASR 任务${job.status === 'canceled' ? '已取消' : '失败'}`),
              usage: { elapsedMs: Date.now() - started },
            }
          }
        }
        return { ok: false, error: signal.aborted ? '任务已取消' : 'FunASR 任务超时', usage: { elapsedMs: Date.now() - started } }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error), usage: { elapsedMs: Date.now() - started } }
      } finally {
        if (jobId && signal.aborted) {
          // 取消时通知服务停止计算；失败不影响返回结果。
          await fetch(`${base}/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }).catch(() => undefined)
        }
      }
    },
  }
}
