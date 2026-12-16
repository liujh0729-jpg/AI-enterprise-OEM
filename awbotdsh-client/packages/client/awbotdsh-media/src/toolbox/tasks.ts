import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { submitJob, type JobStarter } from '../jobs-adapters.js'
import type { ToolKind } from './spec.js'

export type ToolTaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

/** One submission recorded by the native toolbox. */
export interface ToolTask {
  id: string
  projectId: string
  kind: ToolKind
  taskType: string
  status: ToolTaskStatus
  createdAt: string
  updatedAt: string
  input: Record<string, unknown>
  progress: { done: number; total: number; label: string }
  result?: unknown
  error?: string
  log: string[]
  /** Id of the matching record in the harness task center, when one was opened. */
  harnessJobId?: string
}

/** Per-task control surface handed to an executor. */
export interface ToolTaskControls {
  signal: AbortSignal
  /** 宿主任务中心的任务 id；未接入任务中心时缺省。产物 provenance 需要它。 */
  jobId?: string
  progress(done: number, total: number, label: string): void
  log(line: string): void
}

export type ToolTaskWork = (task: ToolTask, controls: ToolTaskControls) => Promise<unknown>

const MAX_TASKS = 200
const MAX_CONCURRENT = 4
const RETENTION_LOG = 200

interface PendingStart {
  task: ToolTask
  work: ToolTaskWork
  controller: AbortController
}

/** Where one execution reports progress/log and the second abort source it must honor. */
interface ExecuteChannel {
  signal: AbortSignal
  jobId?: string
  progress(done: number, total: number, label: string): void
  log(line: string): void
}

/** Extra caller argument `JobStarter.kill` authorizes an owned job with. */
type JobCaller = Parameters<JobStarter['kill']>[1]

/** 中止状态在 await 期间随时会变，每次都要重新读取，不能沿用之前的收窄结果。 */
function aborted(controller: AbortController): boolean {
  return controller.signal.aborted
}

/**
 * Persist and run native toolbox submissions with a bounded queue.
 * Each task owns its abort controller; cancelling settles the caller promise.
 *
 * A task has exactly one executor: when the host job registry is loaded its job
 * owns the work (visibility, progress, log and cancellation in the task center),
 * otherwise the local queue runs the work. The queue is only a concurrency gate;
 * the task record only observes the outcome.
 */
export class ToolTaskManager {
  private readonly tasks = new Map<string, ToolTask>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly active = new Map<string, Promise<void>>()
  private readonly queue: PendingStart[] = []
  /** Session id each task's host job was opened for, used to authorize its kill. */
  private readonly owners = new Map<string, JobCaller>()
  private disposed = false
  private persistChain: Promise<void> = Promise.resolve()
  private lastPersist = 0

  constructor(
    private readonly file: string,
    private readonly jobs: JobStarter | null,
    private readonly logger?: { warn?: (message: string) => void },
  ) {}

  async init(): Promise<void> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (!Array.isArray(raw)) return
      for (const entry of raw) {
        if (entry === null || typeof entry !== 'object') continue
        const task = entry as ToolTask
        if (typeof task.id !== 'string' || typeof task.kind !== 'string') continue
        if (task.status === 'running' || task.status === 'queued') {
          task.status = 'failed'
          task.error = '进程重启，任务已中断；请重新发起'
          task.updatedAt = new Date().toISOString()
        }
        this.tasks.set(task.id, task)
      }
    } catch {
      // 首次启动没有任务文件
    }
  }

  list(projectId?: string, kind?: ToolKind): ToolTask[] {
    return [...this.tasks.values()]
      .filter(task => (projectId === undefined || task.projectId === projectId) && (kind === undefined || task.kind === kind))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, MAX_TASKS)
  }

  get(id: string): ToolTask | undefined {
    return this.tasks.get(id)
  }

  start(
    projectId: string,
    kind: ToolKind,
    taskType: string,
    input: Record<string, unknown>,
    owner: string | undefined,
    work: ToolTaskWork,
  ): ToolTask {
    if (this.disposed) throw new Error('插件已卸载，不能启动新任务')
    const now = new Date().toISOString()
    const task: ToolTask = {
      id: `tool_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`,
      projectId,
      kind,
      taskType,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      input,
      progress: { done: 0, total: 1, label: '排队中' },
      log: [],
    }
    this.tasks.set(task.id, task)
    const controller = new AbortController()
    this.controllers.set(task.id, controller)
    this.owners.set(task.id, owner as JobCaller)
    // 执行只有一条路径：有宿主任务中心时由 job 持有 work，否则由本地队列执行。
    // 队列在这里只做并发闸门与持久化，不再自己调用 work。
    this.queue.push({ task, work, controller })
    this.pump()
    void this.persist(true)
    return task
  }

  cancel(id: string): ToolTask | undefined {
    const task = this.tasks.get(id)
    if (task === undefined) return undefined
    const queued = this.queue.findIndex(entry => entry.task.id === task.id)
    if (queued >= 0) {
      this.queue.splice(queued, 1)
      task.status = 'cancelled'
      task.error = '任务已取消'
      task.updatedAt = new Date().toISOString()
      this.controllers.get(task.id)?.abort(new Error('用户取消'))
      this.controllers.delete(task.id)
      void this.persist(true)
      return task
    }
    // 宿主任务中心是取消的唯一真相：先让 job 进入 stopping，本地信号作为兜底。
    this.killHarnessJob(task.id, '用户取消')
    this.controllers.get(task.id)?.abort(new Error('用户取消'))
    return task
  }

  async wait(id: string, signal?: AbortSignal): Promise<ToolTask> {
    for (;;) {
      const task = this.tasks.get(id)
      if (task === undefined) throw new Error(`工具任务 ${id} 不存在`)
      if (task.status === 'done' || task.status === 'failed' || task.status === 'cancelled') return task
      if (signal?.aborted) {
        this.cancel(id)
        throw signal.reason instanceof Error ? signal.reason : new Error('任务已取消')
      }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    for (const entry of this.queue.splice(0)) {
      entry.task.status = 'cancelled'
      entry.task.error = '插件卸载'
      entry.task.updatedAt = new Date().toISOString()
    }
    for (const [taskId, controller] of this.controllers) {
      this.killHarnessJob(taskId, '插件卸载')
      controller.abort(new Error('插件卸载'))
    }
    await Promise.all([...this.active.values()])
    await this.persistChain.catch(() => undefined)
    this.owners.clear()
  }

  /** Stop the host job standing for one task, when there is one. */
  private killHarnessJob(taskId: string, reason: string): void {
    const jobs = this.jobs
    const jobId = this.tasks.get(taskId)?.harnessJobId
    if (jobs === null || jobId === undefined) return
    try {
      jobs.kill(jobId as JobId, this.owners.get(taskId), reason)
    } catch {
      // 任务已被收起或不属于当前会话；本地 abort 信号仍是兜底取消通道。
    }
  }

  private pump(): void {
    while (!this.disposed && this.active.size < MAX_CONCURRENT && this.queue.length > 0) {
      const entry = this.queue.shift()
      if (entry === undefined) return
      const running = this.run(entry).finally(() => {
        this.active.delete(entry.task.id)
        this.pump()
      })
      this.active.set(entry.task.id, running)
    }
  }

  /** One task, one executor: the host job when the registry is loaded, the local queue otherwise. */
  private run(entry: PendingStart): Promise<void> {
    const jobs = this.jobs
    return jobs === null ? this.runLocally(entry) : this.runThroughJobs(entry, jobs)
  }

  /** 降级路径：宿主未加载任务中心，本地队列是唯一执行器。 */
  private async runLocally(entry: PendingStart): Promise<void> {
    const { task, work, controller } = entry
    if (aborted(controller)) return
    try {
      await this.execute(task, work, controller, {
        signal: controller.signal,
        progress: () => undefined,
        log: () => undefined,
      })
    } catch {
      // 结果与错误已经写进任务记录。
    }
  }

  /**
   * 宿主任务中心持有 work：job 可见、可取消，进度与日志经 job 控件转发；
   * 本地队列只等 job 的 work 结束以释放并发名额，绝不重复执行。
   */
  private runThroughJobs(entry: PendingStart, jobs: JobStarter): Promise<void> {
    const { task, work, controller } = entry
    let finish!: () => void
    const settled = new Promise<void>((resolve) => { finish = resolve })
    // 记录 work 是否真的开始执行：宿主提交在 work 启动后才抛错时不能再走「未提交」分支。
    const state = { began: false }
    const owner = this.owners.get(task.id)
    try {
      const legacy = submitJob(jobs, {
        projectId: task.projectId,
        label: task.kind,
        ...(owner === undefined ? {} : { owner }),
        work: async (controls) => {
          state.began = true
          try {
            return await this.execute(task, work, controller, controls)
          } finally {
            finish()
          }
        },
      })
      task.harnessJobId = String(legacy.id)
      void this.persist(true)
    } catch (error) {
      if (state.began) {
        this.logger?.warn?.(`工具任务 ${task.id} 提交时宿主动作异常，执行已开始：${String(error)}`)
      } else {
        finish()
        this.failSubmission(task, error)
      }
    }
    return settled
  }

  /** A job the registry refused never ran the work; record the refusal on the task instead of an orphan. */
  private failSubmission(task: ToolTask, error: unknown): void {
    task.status = 'failed'
    task.error = error instanceof Error ? error.message : String(error)
    task.updatedAt = new Date().toISOString()
    this.controllers.delete(task.id)
    this.logger?.warn?.(`工具任务提交失败（${task.kind}）：${task.error}`)
    void this.persist(true)
  }

  /**
   * The single execution of one task's work: owns the task-record bookkeeping
   * and forwards progress/log to its one execution channel. Cancellation
   * arrives from the local controller, the host job's signal, or both.
   */
  private async execute(
    task: ToolTask,
    work: ToolTaskWork,
    controller: AbortController,
    channel: ExecuteChannel,
  ): Promise<unknown> {
    const cancelled = (): boolean => aborted(controller) || channel.signal.aborted
    task.status = 'running'
    task.updatedAt = new Date().toISOString()
    task.progress = { done: 0, total: 1, label: '准备中' }
    void this.persist(true)
    const jobId = channel.jobId ?? task.harnessJobId
    const controls: ToolTaskControls = {
      signal: AbortSignal.any([controller.signal, channel.signal]),
      ...(jobId === undefined ? {} : { jobId }),
      progress: (done, total, label) => {
        task.progress = { done, total: Math.max(1, total), label }
        task.updatedAt = new Date().toISOString()
        channel.progress(done, total, label)
        void this.persist()
      },
      log: (line) => {
        task.log = [...task.log.slice(-RETENTION_LOG), line.slice(0, 2000)]
        task.updatedAt = new Date().toISOString()
        channel.log(line)
      },
    }
    try {
      const result = cancelled() ? undefined : await work(task, controls)
      if (cancelled()) {
        task.status = 'cancelled'
        task.error = '任务已取消'
        return undefined
      }
      task.status = 'done'
      task.result = result
      task.progress = { done: 1, total: 1, label: '完成' }
      delete task.error
      return result
    } catch (error) {
      if (cancelled()) {
        task.status = 'cancelled'
        task.error = '任务已取消'
      } else {
        task.status = 'failed'
        task.error = error instanceof Error ? error.message : String(error)
        this.logger?.warn?.(`工具任务失败（${task.kind}）：${task.error}`)
      }
      throw error
    } finally {
      this.controllers.delete(task.id)
      task.updatedAt = new Date().toISOString()
      await this.persist(true).catch(() => undefined)
    }
  }

  private persist(force = false): Promise<void> {
    const now = Date.now()
    if (!force && now - this.lastPersist < 400) return this.persistChain
    this.lastPersist = now
    const rows = [...this.tasks.values()]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, MAX_TASKS)
    const body = JSON.stringify(rows, null, 2) + '\n'
    this.persistChain = this.persistChain
      .then(async () => {
        await mkdir(dirname(this.file), { recursive: true })
        await writeFile(this.file, body, 'utf8')
      })
      .catch(() => undefined)
    return this.persistChain
  }
}
