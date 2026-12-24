/**
 * 未知任务类别的兜底执行器：没有专门的执行器时不返回 undefined，
 * 而是给出一个能完成结算、并带可读原因的执行器。
 *
 * 任务仍然被接单、上报 started 与 failed，平台与界面都能看到为什么没执行；
 * 新增类别只需在 `executorFor` 里补一条映射，兜底路径会自动让位。
 */
import type { ComputeTask, TaskExecutor, TaskKind, TaskResult } from './types.js'

/**
 * 创建未知类别的兜底执行器：立即返回失败结果，并说明平台派发的是哪个类别。
 * @param kind - 平台派发的任务类别（不在本插件已知集合内）。
 * @returns 永远以可读错误失败、但不会静默丢弃任务的执行器。
 */
export function createUnsupportedExecutor(kind: string): TaskExecutor {
  return {
    // 兜底执行器代表的是“认不出的类别”，不是某个具体已知能力。
    kind: kind as TaskKind,
    run(task: ComputeTask): Promise<TaskResult> {
      // 平台可能派发本插件不认识的类别，运行时的 task.kind 不保证落在 TaskKind 内。
      const runtimeKind: string | undefined = task.kind
      const label = runtimeKind || kind || 'unknown'
      return Promise.resolve({
        ok: false,
        error: `不支持的任务类别：${label}（没有匹配的执行器；请升级本插件或检查平台任务类型）`,
        usage: { elapsedMs: 0 },
      })
    },
  }
}
