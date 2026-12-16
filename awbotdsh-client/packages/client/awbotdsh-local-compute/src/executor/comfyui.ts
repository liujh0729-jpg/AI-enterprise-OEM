/**
 * ComfyUI 执行器：提交工作流、轮询历史、取回产物。
 *
 * 与创作插件共用同一个 ComfyUI 运行地址（由本插件管理），
 * 因此创作里的 ComfyUI 调用和共享算力任务落在同一台本机服务上。
 */
import { assertLoopbackUrl } from '../environment/probe.js'
import { safeJson } from './parse.js'
import type { ComputeTask, RunHooks, TaskExecutor, TaskResult, TaskKind, UsageEvidence } from './types.js'

/** 轮询间隔与总超时。 */
const POLL_MS = 1_000
const TASK_TIMEOUT_MS = 30 * 60 * 1000

interface ComfyHistoryEntry {
  outputs?: Record<string, { images?: Array<{ filename: string; subfolder?: string; type?: string }>; gifs?: Array<{ filename: string; subfolder?: string; type?: string }> }>
  status?: { completed?: boolean; status_str?: string }
}

/**
 * 创建 ComfyUI 执行器。
 * @param baseUrl - ComfyUI 回环地址。
 * @param kind - 该执行器处理的任务类别（图像或视频）。
 * @returns 执行器。
 */
export function createComfyExecutor(baseUrl: string, kind: Extract<TaskKind, 'comfyui-image' | 'comfyui-video'>): TaskExecutor {
  return {
    kind,
    async run(task: ComputeTask, signal: AbortSignal, hooks?: RunHooks): Promise<TaskResult> {
      const started = Date.now()
      const base = assertLoopbackUrl(baseUrl)
      const workflow = task.payload.workflow
      if (!workflow || typeof workflow !== 'object') {
        return { ok: false, error: '任务缺少 workflow', usage: { elapsedMs: 0 } }
      }
      const clientId = `awbotdsh-${task.id}`
      let promptId: string
      try {
        const request = { prompt: workflow, client_id: clientId }
        const queued = await fetch(`${base}/prompt`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request),
          signal,
        })
        const queuedText = await queued.text()
        hooks?.onRaw?.({ request, response: { status: queued.status, body: safeJson(queuedText) } })
        if (!queued.ok) return { ok: false, error: `ComfyUI 拒绝任务：HTTP ${queued.status}`, usage: { elapsedMs: Date.now() - started } }
        const body = safeJson(queuedText) as { prompt_id?: string }
        if (!body.prompt_id) return { ok: false, error: 'ComfyUI 未返回任务号', usage: { elapsedMs: Date.now() - started } }
        promptId = body.prompt_id
      } catch (error) {
        const reason = signal.aborted ? '任务已取消' : error instanceof Error ? error.message : String(error)
        return { ok: false, error: reason, usage: { elapsedMs: Date.now() - started } }
      }

      const deadline = started + TASK_TIMEOUT_MS
      while (Date.now() < deadline) {
        if (signal.aborted) return { ok: false, error: '任务已取消', usage: { elapsedMs: Date.now() - started } }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        try {
          const historyUrl = `${base}/history/${encodeURIComponent(promptId)}`
          const historyRes = await fetch(historyUrl, { signal })
          if (!historyRes.ok) continue
          const historyText = await historyRes.text()
          const history = safeJson(historyText) as Record<string, ComfyHistoryEntry>
          const entry = history[promptId]
          // 原始历史响应落盘：sidecar 从里面提取原生指标与产物。
          if (entry) hooks?.onRaw?.({ request: { method: 'GET', path: `/history/${promptId}` }, response: { status: historyRes.status, body: history } })
          if (!entry) continue
          if (entry.status?.status_str === 'error') return { ok: false, error: 'ComfyUI 执行失败', usage: { elapsedMs: Date.now() - started } }
          const artifacts = collectArtifacts(entry)
          if (entry.status?.completed && artifacts.length) {
            const usage: UsageEvidence = { elapsedMs: Date.now() - started, artifacts: artifacts.length }
            return { ok: true, output: artifacts, usage }
          }
        } catch (error) {
          // 轮询期间的瞬时错误（网络抖动、服务重启）不终止任务，下一轮继续；总超时由上界兜底。
          void error
        }
      }
      return { ok: false, error: 'ComfyUI 任务超时', usage: { elapsedMs: Date.now() - started } }
    },
  }
}

/** 从历史记录中取出可下载的产物引用。 */
function collectArtifacts(entry: ComfyHistoryEntry): Array<{ filename: string; subfolder: string; type: string }> {
  const result: Array<{ filename: string; subfolder: string; type: string }> = []
  for (const output of Object.values(entry.outputs ?? {})) {
    for (const item of [...(output.images ?? []), ...(output.gifs ?? [])]) {
      if (item.filename) result.push({ filename: item.filename, subfolder: item.subfolder ?? '', type: item.type ?? 'output' })
    }
  }
  return result
}
