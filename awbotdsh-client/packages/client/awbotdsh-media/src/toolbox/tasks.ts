import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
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

/** 中止状态在 await 期间随时会变，每次都要重新读取，不能沿用之前的收窄结果。 */
function aborted(controller: AbortController): boolean {
  return controller.signal.aborted
}

/**
 * Persist and run native toolbox submissions with a bounded queue.
 * Each task owns its abort controller; cancelling settles the caller promise.
 */
export class ToolTaskManager {
  private readonly tasks = new Map<string, ToolTask>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly active = new Map<string, Promise<void>>()
  private readonly queue: PendingStart[] = []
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
    // 同一份任务记录进基座任务中心：人可在任务管理器里看到并取消，AI 完成后能收到通知。
    const legacy = submitJob(this.jobs, {
      projectId,
      label: kind,
      ...(owner === undefined ? {} : { owner }),
      work: async (controls) => {
        return work(task, {
          signal: AbortSignal.any([controller.signal, controls.signal]),
          progress: (done, total, label) => {
            controls.progress(done, total, label)
          },
          log: (line) => {
            controls.log(line)
          },
        })
      },
    })
    task.harnessJobId = String(legacy.id)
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
    }
    for (const controller of this.controllers.values()) controller.abort(new Error('插件卸载'))
    await Promise.all([...this.active.values()])
    await this.persistChain.catch(() => undefined)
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

  private async run(entry: PendingStart): Promise<void> {
    const { task, work, controller } = entry
    if (aborted(controller)) return
    task.status = 'running'
    task.updatedAt = new Date().toISOString()
    task.progress = { done: 0, total: 1, label: '准备中' }
    void this.persist(true)
    const controls: ToolTaskControls = {
      signal: controller.signal,
      progress: (done, total, label) => {
        task.progress = { done, total: Math.max(1, total), label }
        task.updatedAt = new Date().toISOString()
        void this.persist()
      },
      log: (line) => {
        task.log = [...task.log.slice(-RETENTION_LOG), line.slice(0, 2000)]
        task.updatedAt = new Date().toISOString()
      },
    }
    try {
      const result = aborted(controller) ? undefined : await work(task, controls)
      if (aborted(controller)) {
        task.status = 'cancelled'
        task.error = '任务已取消'
      } else {
        task.status = 'done'
        task.result = result
        task.progress = { done: 1, total: 1, label: '完成' }
        delete task.error
      }
    } catch (error) {
      if (aborted(controller)) {
        task.status = 'cancelled'
        task.error = '任务已取消'
      } else {
        task.status = 'failed'
        task.error = error instanceof Error ? error.message : String(error)
        this.logger?.warn?.(`工具任务失败（${task.kind}）：${task.error}`)
      }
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
