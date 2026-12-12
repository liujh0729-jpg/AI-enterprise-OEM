/**
 * 我的任务：本机任务与线上平台下发给这个人的任务共用一张表，供给任何插件调用。
 *
 * - 平台任务来自 Agent 主机通道（心跳下发的指令），带来源标记；
 * - 本机任务由任意插件通过 `ctx.taskBoard.create()` 登记；
 * - 状态由系统随事件变化（入队 / 执行中 / 完成 / 失败 / 取消），用户关掉任务时
 *   状态转 canceled，平台任务同时向平台取消。
 *
 * 记录以 0600 落在 `$DSH_HOME/awbotdsh-link/tasks.json`，最多保留 200 条。
 */
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** 任务来源：本机插件创建，或平台经 Agent 主机通道下发。 */
export type TaskSource = 'local' | 'platform'

/** 任务状态：可关掉的只有未结束时的那几种。 */
export type TaskStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'canceled'

/** 一条任务记录。 */
export interface TaskRecord {
  id: string
  title: string
  /** 来源类别，列表按它分组显示。 */
  source: TaskSource
  /** 来源展示名：`本机` 或 `平台 · <主机名>`。 */
  sourceLabel: string
  status: TaskStatus
  /** 一行说明：最近的进度或失败原因。 */
  detail: string
  /** 外部编号：平台指令的平台编号，或电脑下发给手机时的消息编号；本机任务为空串。 */
  commandCode: string
  /** 进度行（`3/10 下载中`）。 */
  progress: string
  createdAt: string
  updatedAt: string
}

/** 新建或更新任务时可写的字段。 */
export interface TaskPatch {
  title?: string
  detail?: string
  status?: TaskStatus
  sourceLabel?: string
}

const TASK_LIMIT = 200
/** 已结束的状态：不能再被系统改写，只能被用户关掉或删除。 */
const FINISHED: readonly TaskStatus[] = ['done', 'failed', 'canceled']

function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function tasksFile(): string {
  return join(dshHome(), 'awbotdsh-link', 'tasks.json')
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function isStatus(value: unknown): value is TaskStatus {
  return value === 'queued' || value === 'running' || value === 'paused'
    || value === 'done' || value === 'failed' || value === 'canceled'
}

/** 把不可信输入收成状态；不认识的值返回 undefined（调用方保持原状态）。 */
export function statusOf(value: unknown): TaskStatus | undefined {
  return isStatus(value) ? value : undefined
}

/** 读盘的一条记录：字段逐个收口，坏记录直接丢弃。 */
/** Windows 上杀软/索引器会短暂占住目标文件：原子写退避重试后仍失败才报错。 */
async function renameWithRetry(temp: string, file: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(temp, file)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '') || attempt >= 20) throw error
      await new Promise(resolve => { setTimeout(resolve, 150) })
    }
  }
}

function taskOf(raw: unknown): TaskRecord | null {
  const row = recordOf(raw)
  const id = textOf(row.id)
  if (!id) return null
  // 旧版曾把系统后台作业镜像进任务表；那些行不是用户的任务，加载即丢弃。
  if (textOf(row.jobId)) return null
  const source = row.source === 'platform' ? 'platform' : 'local'
  const status = isStatus(row.status) ? row.status : 'queued'
  const createdAt = textOf(row.createdAt)
  return {
    id,
    title: textOf(row.title) || '未命名任务',
    source,
    sourceLabel: textOf(row.sourceLabel) || (source === 'platform' ? '平台' : '本机'),
    status,
    detail: textOf(row.detail),
    commandCode: textOf(row.commandCode),
    progress: textOf(row.progress),
    createdAt,
    updatedAt: textOf(row.updatedAt) || createdAt,
  }
}

/** 订阅回调：任务表变化时收到完整快照。 */
export type TaskListener = (tasks: readonly TaskRecord[]) => void

/**
 * 任务表服务。所有写入都经过它，读方拿只读快照，事件按快照发布。
 */
export class TaskBoard {
  private tasks: TaskRecord[] = []
  private readonly listeners = new Set<TaskListener>()
  private saving: Promise<void> = Promise.resolve()
  private loaded = false

  /** 原子读回历史记录；只保留合法条目，最新的在前。 */
  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw: unknown = JSON.parse(await readFile(tasksFile(), 'utf8'))
      const rows = Array.isArray(recordOf(raw).tasks) ? recordOf(raw).tasks as unknown[] : []
      this.tasks = rows.map(taskOf).filter((task): task is TaskRecord => task !== null).slice(0, TASK_LIMIT)
    } catch (error) {
      // 首次运行或文件损坏：从空表开始，旧文件由下一次写入覆盖
      void error
      this.tasks = []
    }
  }

  /** 当前快照，最新的在前。 */
  list(): TaskRecord[] {
    return this.tasks.map(task => ({ ...task }))
  }

  /** 按编号取一条。 */
  get(id: string): TaskRecord | undefined {
    const task = this.tasks.find(row => row.id === id)
    return task ? { ...task } : undefined
  }

  /**
   * 登记一条本机任务。
   * @param input - 标题、可选说明、来源展示名与外部指令编号（电脑下发给手机时用消息编号）。
   * @returns 新建的记录。
   */
  create(input: { title: string; detail?: string; sourceLabel?: string; commandCode?: string }): TaskRecord {
    const now = new Date().toISOString()
    const task: TaskRecord = {
      id: randomBytes(8).toString('hex'),
      title: input.title.trim() || '未命名任务',
      source: 'local',
      sourceLabel: textOf(input.sourceLabel) || '本机',
      status: 'queued',
      detail: textOf(input.detail),
      commandCode: textOf(input.commandCode),
      progress: '',
      createdAt: now,
      updatedAt: now,
    }
    this.tasks = [task, ...this.tasks].slice(0, TASK_LIMIT)
    this.publish()
    return { ...task }
  }

  /**
   * 平台指令的状态镜像：同编号只保留一条，状态前进时更新。
   * @param input - 指令编号、标题、主机名与状态。
   * @returns 记录；指令编号为空时返回 undefined。
   */
  syncPlatform(input: {
    commandCode: string
    title: string
    hostName: string
    status: TaskStatus
    detail?: string
  }): TaskRecord | undefined {
    const code = textOf(input.commandCode)
    if (!code) return undefined
    const now = new Date().toISOString()
    const existing = this.tasks.find(task => task.commandCode === code && task.source === 'platform')
    if (existing) {
      // 已结束的记录不再被系统改写（用户关掉后平台迟到的回执不能把它翻回完成）。
      if (FINISHED.includes(existing.status)) return { ...existing }
      existing.status = input.status
      existing.title = textOf(input.title) || existing.title
      existing.sourceLabel = `平台 · ${textOf(input.hostName) || 'Agent 主机'}`
      existing.detail = textOf(input.detail) || existing.detail
      existing.updatedAt = now
      this.publish()
      return { ...existing }
    }
    const task: TaskRecord = {
      id: randomBytes(8).toString('hex'),
      title: textOf(input.title) || '平台任务',
      source: 'platform',
      sourceLabel: `平台 · ${textOf(input.hostName) || 'Agent 主机'}`,
      status: input.status,
      detail: textOf(input.detail),
      commandCode: code,
      progress: '',
      createdAt: now,
      updatedAt: now,
    }
    this.tasks = [task, ...this.tasks].slice(0, TASK_LIMIT)
    this.publish()
    return { ...task }
  }

  /**
   * 更新一条任务：状态只前进不后退，用户关闭后系统不能再改。
   * @param id - 任务编号。
   * @param patch - 要写入的字段。
   * @returns 更新后的记录。
   * @throws 任务不存在时。
   */
  update(id: string, patch: TaskPatch): TaskRecord {
    const task = this.tasks.find(row => row.id === id)
    if (!task) throw new Error('任务不存在或已被删除')
    if (!FINISHED.includes(task.status)) {
      if (patch.title !== undefined) task.title = textOf(patch.title) || task.title
      if (patch.detail !== undefined) task.detail = textOf(patch.detail)
      if (patch.sourceLabel !== undefined) task.sourceLabel = textOf(patch.sourceLabel) || task.sourceLabel
      if (patch.status !== undefined && isStatus(patch.status)) task.status = patch.status
      task.updatedAt = new Date().toISOString()
      this.publish()
    }
    return { ...task }
  }

  /**
   * 用户关掉任务：状态转 canceled 并落盘；平台任务的取消由调用方转发给平台。
   * @param id - 任务编号。
   * @returns 关闭后的记录。
   * @throws 任务不存在时。
   */
  close(id: string): TaskRecord {
    const task = this.tasks.find(row => row.id === id)
    if (!task) throw new Error('任务不存在或已被删除')
    if (!FINISHED.includes(task.status)) {
      task.status = 'canceled'
      task.detail = task.detail || '用户已关闭'
      task.updatedAt = new Date().toISOString()
      this.publish()
    }
    return { ...task }
  }

  /**
   * 订阅任务表变化。
   * @param listener - 收到完整快照。
   * @returns 取消订阅的函数。
   */
  subscribe(listener: TaskListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** 等最近一次落盘完成（测试与退出前使用）。 */
  idle(): Promise<void> {
    return this.saving
  }

  private publish(): void {
    const snapshot = this.list()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch {
        // 单个订阅者抛错不影响其它订阅者
      }
    }
    void this.save().catch(() => undefined)
  }

  /** 串行原子写：并发变化共用一条链，临时文件名唯一。 */
  private save(): Promise<void> {
    const run = async (): Promise<void> => {
      const file = tasksFile()
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`
      await writeFile(temp, JSON.stringify({ tasks: this.tasks }, null, 2), { mode: 0o600 })
      await renameWithRetry(temp, file)
      await chmod(file, 0o600).catch(() => undefined)
    }
    this.saving = this.saving.then(run, run)
    return this.saving
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本机与平台任务的统一表，由 awbotdsh-api-link 提供。 */
    taskBoard: TaskBoard
  }
}
