/**
 * Run one long operation as a host background job so "My Tasks" mirrors its
 * progress and the user can cancel it. Without a job service the operation
 * runs inline: a missing job controller must not disable the feature.
 */
import type { Context } from '@deepseek-ai/cordis'

/** 后台作业服务在本处的使用面：起一个带进度回显与取消的后台作业。 */
interface JobStarter {
  start(spec: {
    kind: string
    label: string
    run: (job: { updateProgress(line: string): void }) => { done: Promise<unknown>; cancel(reason?: string): void }
  }): unknown
}

/** Run `spec.run` inside a job when the host provides one, otherwise inline. */
export async function runAsJob<T>(
  ctx: Context,
  spec: { kind: string; label: string; run: (job: { signal: AbortSignal; progress: (line: string) => void }) => Promise<T> },
): Promise<T> {
  const jobs = ctx.get('jobs') as JobStarter | undefined
  if (!jobs) return await spec.run({ signal: new AbortController().signal, progress: () => undefined })
  const controller = new AbortController()
  let resolveResult: (value: T) => void = () => undefined
  let rejectResult: (error: unknown) => void = () => undefined
  const result = new Promise<T>((resolvePromise, rejectPromise) => { resolveResult = resolvePromise; rejectResult = rejectPromise })
  try {
    jobs.start({
      kind: spec.kind,
      label: spec.label,
      run: (job: { updateProgress(line: string): void }) => {
        const done = (async () => {
          try {
            const value = await spec.run({ signal: controller.signal, progress: (line) => { job.updateProgress(line) } })
            resolveResult(value)
            return { status: 'completed' as const }
          } catch (error) {
            if (controller.signal.aborted) { rejectResult(new Error('任务已取消')); return { status: 'killed' as const, detail: '任务已取消' } }
            rejectResult(error)
            return { status: 'failed' as const, detail: error instanceof Error ? error.message : String(error) }
          }
        })()
        return { done, cancel: (reason?: string) => { controller.abort(new Error(reason ?? '用户取消')) } }
      },
    })
  } catch (error) {
    ctx.logger.warn(`后台作业不可用，改为直接执行「${spec.label}」：${error instanceof Error ? error.message : String(error)}`)
    return await spec.run({ signal: new AbortController().signal, progress: () => undefined })
  }
  return await result
}
