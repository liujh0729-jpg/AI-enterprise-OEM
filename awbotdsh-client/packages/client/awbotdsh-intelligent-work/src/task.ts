/**
 * 任务管理的可选接入：长任务优先提交给 `ctx.jobs`（后台执行、可看进度、可取消），
 * 宿主未提供 jobs 或没有所属会话时，退化为在当前请求内同步执行。
 *
 * 这样 insight 既复用了平台任务管理，又不把 `jobs` 写进必需 `inject`（那会让插件在
 * 未提供该服务的宿主上一直 PENDING）。这里只用结构类型描述 jobs 的最小面，
 * 不跨包 import，避免把 jobs 的整份源码拉进本包的编译程序。
 */
import type { Context } from '@deepseek-ai/cordis'

/** jobs 输出句柄的最小面（进度与输出）。 */
interface JobHandleLike {
  append(text: string, options?: unknown): void
  updateProgress(line: string): void
}

/** jobs 终态记录的最小面。 */
interface JobOutcomeLike {
  status: 'completed' | 'killed' | 'failed'
  detail?: string
  result?: string
}

/** jobs 生产者声明的结构子集。 */
interface JobSpecLike {
  kind: string
  label: string
  owner: string
  run(job: JobHandleLike): { cancel(reason?: string): void; done: Promise<JobOutcomeLike> }
}

/** `ctx.jobs` 的最小面：只用 start。 */
interface JobRegistryLike {
  start(spec: JobSpecLike): unknown
}

/** 一次任务执行的结果：`jobId` 有值表示已交给任务管理后台，否则是同步跑完的 `result`。 */
export interface TaskRun<T> {
  mode: 'job' | 'sync'
  jobId?: unknown
  result?: T
}

export interface TaskSpec<T> {
  /** 任务种类，用作 job id 前缀，如 insight.bid。 */
  kind: string
  /** 面向用户的一句话说明。 */
  label: string
  /** 所属会话；缺省时只能同步执行（jobs 的访问按会话归属围栏）。 */
  owner?: string
  /** 真正的工作；接 job 时可上报进度与输出。 */
  run(job?: JobHandleLike): Promise<T>
  /** 把结果与错误整理成 JobOutcome（job 模式用）。 */
  settle(result: T | undefined, error: unknown): JobOutcomeLike
}

/**
 * 执行一个任务：有 `ctx.jobs` 且有 owner 就后台跑，否则同步跑。
 * @param ctx - 插件上下文，用 `ctx.get('jobs')` 取可选服务。
 * @param spec - 任务声明与工作函数。
 * @returns job 模式返回 jobId；同步模式返回计算结果。
 */
export async function runTask<T> (ctx: Context, spec: TaskSpec<T>): Promise<TaskRun<T>> {
  const jobs = ctx.get('jobs') as JobRegistryLike | undefined
  if (jobs && spec.owner) {
    try {
      const jobId = jobs.start({
        kind: spec.kind,
        label: spec.label,
        owner: spec.owner,
        run(job: JobHandleLike) {
          let cancelled = false
          let cancelReason = ''
          const done = spec.run(job).then(
            (result) => spec.settle(result, undefined),
            (error: unknown) => spec.settle(undefined, error),
          )
          return {
            cancel: (reason?: string) => { cancelled = true; cancelReason = reason ?? '' },
            done: done.then((outcome) => {
              if (!cancelled) return outcome
              const detail = cancelReason || outcome.detail
              return detail ? { ...outcome, status: 'killed' as const, detail } : { ...outcome, status: 'killed' as const }
            }),
          }
        },
      })
      return { mode: 'job', jobId }
    } catch {
      // jobs 存在但拒绝（无控制器 / 校验失败）时回退同步，保证可用性优先。
    }
  }
  const result = await spec.run()
  return { mode: 'sync', result }
}
