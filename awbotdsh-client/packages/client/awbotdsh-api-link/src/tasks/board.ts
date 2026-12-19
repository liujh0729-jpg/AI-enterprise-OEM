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
import { mkdir } from 'node:fs/promises'
import { readJsonFile, statePath, writeJson0600 } from '../core/fs.js'
import { recordOf } from '../core/json.js'

/**
 * 任务来源：本机插件/用户创建、平台经 Agent 主机通道下发，或系统执行（Agent 运行、后台作业、子代理、工作流、定时任务等）。
 */
export type TaskSource = 'local' | 'platform' | 'system'

/**
 * 任务分组（「我的任务」两个页签）：
 * - `personal` 个人任务：我自己建的任务，以及绑定平台后平台流转同步给我的任务；
 * - `system` 系统任务：我主动请求的 Agent 运行与各插件执行（后台作业、子代理、工作流、定时任务等）。
 */
export type TaskGroup = 'personal' | 'system'

/** 任务状态：可关掉的只有未结束时的那几种。 */
export type TaskStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'canceled'

/**
 * 平台执行状态（WorkbuddyHostCommand.status）→ 本地任务状态。
 * PENDING 待主机领取 = 排队；DISPATCHED 主机执行中；TIMEOUT 归入失败。
 */
export function localStatusOf(platform: string): TaskStatus {
  switch (platform) {
    case 'PENDING': return 'queued'
    case 'DISPATCHED': return 'running'
    case 'DONE': return 'done'
    case 'FAILED':
    case 'TIMEOUT': return 'failed'
    case 'CANCELED': return 'canceled'
    default: return 'queued'
  }
}

/**
 * 本地任务状态 → 平台回执口径（本地办结云端任务时上报）。
 * paused 是本地「等确认」，云端仍视为执行中；canceled 走取消接口，不在此列。
 */
export function platformStatusOf(local: TaskStatus): 'running' | 'done' | 'failed' {
  switch (local) {
    case 'done': return 'done'
    case 'failed': return 'failed'
    default: return 'running'
  }
}

/** 一条任务记录。 */
export interface TaskRecord {
  id: string
  title: string
  /** 来源类别，列表按它分组显示。 */
  source: TaskSource
  /** 分组：个人任务或系统任务，面板按它分两个页签。 */
  group: TaskGroup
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
  progress?: string
}

const TASK_LIMIT = 200

/**
 * 旧记录没有 group 字段：平台下发的指令与系统执行归系统任务，其余（本机、手机、发给手机）归个人任务。
 * 只用于读盘兼容，新记录一律由 create/syncPlatform/registerSystem 显式写入。
 */
function groupOf(raw: unknown, source: TaskSource): TaskGroup {
  const value = textOf(raw)
  if (value === 'personal' || value === 'system') return value
  return source === 'platform' || source === 'system' ? 'system' : 'personal'
}
/** 已结束的状态：不能再被系统改写，只能被用户关掉或删除。 */
const FINISHED: readonly TaskStatus[] = ['done', 'failed', 'canceled']

function tasksFile(): string {
  return statePath('awbotdsh-link', 'tasks.json')
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isStatus(value: unknown): value is TaskStatus {
  return value === 'queued' || value === 'running' || value === 'paused'
    || value === 'done' || value === 'failed' || value === 'canceled'
}

/** 把不可信输入收成状态；不认识的值返回 undefined（调用方保持原状态）。 */
export function statusOf(value: unknown): TaskStatus | undefined {
  return isStatus(value) ? value : undefined
}

function taskOf(raw: unknown): TaskRecord | null {
  const row = recordOf(raw)
  const id = textOf(row.id)
  if (!id) return null
  // 旧版曾把系统后台作业镜像进任务表；那些行不是用户的任务，加载即丢弃。
  if (textOf(row.jobId)) return null
  const source = row.source === 'platform' ? 'platform' : row.source === 'system' ? 'system' : 'local'
  const status = isStatus(row.status) ? row.status : 'queued'
  const createdAt = textOf(row.createdAt)
  return {
    id,
    title: textOf(row.title) || '未命名任务',
    source,
    group: groupOf(row.group, source),
    sourceLabel: textOf(row.sourceLabel) || (source === 'platform' ? '平台' : source === 'system' ? '系统' : '本机'),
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
    const raw = recordOf(await readJsonFile(tasksFile()))
    const rows = Array.isArray(raw.tasks) ? raw.tasks as unknown[] : []
    this.tasks = rows.map(taskOf).filter((task): task is TaskRecord => task !== null).slice(0, TASK_LIMIT)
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
  create(input: { title: string; detail?: string; sourceLabel?: string; commandCode?: string; group?: TaskGroup }): TaskRecord {
    const now = new Date().toISOString()
    const task: TaskRecord = {
      id: randomBytes(8).toString('hex'),
      title: input.title.trim() || '未命名任务',
      source: 'local',
      group: input.group === 'system' ? 'system' : 'personal',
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
    /** 平台流转给我、要我处理的指令归个人任务；我请求主机执行的归系统任务。缺省 system。 */
    group?: TaskGroup
  }): TaskRecord | undefined {
    const code = textOf(input.commandCode)
    if (!code) return undefined
    const now = new Date().toISOString()
    const group: TaskGroup = input.group === 'personal' ? 'personal' : 'system'
    const existing = this.tasks.find(task => task.commandCode === code && task.source === 'platform')
    if (existing) {
      // 已结束的记录不再被系统改写（用户关掉后平台迟到的回执不能把它翻回完成）。
      if (FINISHED.includes(existing.status)) return { ...existing }
      existing.status = input.status
      existing.group = group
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
      group,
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
   * 系统执行的状态镜像：同一执行编号（如 `kind:jobId`）只保留一条，状态随执行前进。
   * 供 Agent 运行、后台作业、子代理、工作流、定时任务等执行面登记到「系统任务」页签。
   * @param input - 执行编号、标题、来源展示名、状态与可选进度/说明。
   * @returns 记录；执行编号为空时返回 undefined。
   */
  registerSystem(input: {
    key: string
    title: string
    sourceLabel: string
    status: TaskStatus
    detail?: string
    progress?: string
  }): TaskRecord | undefined {
    const key = textOf(input.key)
    if (!key) return undefined
    const now = new Date().toISOString()
    const existing = this.tasks.find(task => task.source === 'system' && task.commandCode === key)
    if (existing) {
      // 已结束的记录不再被系统改写：用户关掉后迟到的执行结果不能把它翻回完成。
      if (FINISHED.includes(existing.status)) return { ...existing }
      existing.status = input.status
      existing.title = textOf(input.title) || existing.title
      existing.sourceLabel = textOf(input.sourceLabel) || existing.sourceLabel
      if (input.detail !== undefined) existing.detail = textOf(input.detail)
      if (input.progress !== undefined) existing.progress = textOf(input.progress)
      existing.updatedAt = now
      this.publish()
      return { ...existing }
    }
    const task: TaskRecord = {
      id: randomBytes(8).toString('hex'),
      title: textOf(input.title) || '系统任务',
      source: 'system',
      group: 'system',
      sourceLabel: textOf(input.sourceLabel) || '系统',
      status: input.status,
      detail: textOf(input.detail),
      commandCode: key,
      progress: textOf(input.progress),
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
      if (patch.progress !== undefined) task.progress = textOf(patch.progress)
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

  /**
   * 按分组取快照。
   * @param group - 个人任务或系统任务。
   * @returns 该分组的最新在前记录。
   */
  listByGroup(group: TaskGroup): TaskRecord[] {
    return this.tasks.filter(task => task.group === group).map(task => ({ ...task }))
  }

  /** 各分组的未结束件数，供面板页签角标。 */
  groupCounts(): Record<TaskGroup, number> {
    const counts: Record<TaskGroup, number> = { personal: 0, system: 0 }
    for (const task of this.tasks) {
      if (!FINISHED.includes(task.status)) counts[task.group] += 1
    }
    return counts
  }

  /**
   * 包装一段异步执行：先登记一条「执行中」，结束按结果收口；用户在面板关掉时中止并清理登记。
   *
   * 没有统一事件面的执行（浏览器自动化、外部 ACP 进程、媒体生成等）用它接入「系统任务」：
   * 键相同的重复执行共享一行，状态只前进。
   * @param spec - 执行编号、标题、来源展示名与可选外部信号。
   * @param run - 真正的执行；收到 signal（关闭时中止）与 report（更新进度行）。
   * @returns 执行结果原样返回。
   */
  async trackExecution<T>(
    spec: { key: string; title: string; sourceLabel: string; signal?: AbortSignal },
    run: (signal: AbortSignal, report: (line: string) => void) => Promise<T>,
  ): Promise<T> {
    const key = textOf(spec.key)
    const controller = new AbortController()
    const signal = spec.signal ? AbortSignal.any([spec.signal, controller.signal]) : controller.signal
    const onUserClose = (tasks: readonly TaskRecord[]): void => {
      const row = tasks.find(task => task.source === 'system' && task.commandCode === key)
      if (row && row.status === 'canceled') controller.abort(new Error('用户已关闭任务'))
    }
    const off = key ? this.subscribe(onUserClose) : () => undefined
    const report = (line: string): void => {
      if (key) this.registerSystem({ key, title: spec.title, sourceLabel: spec.sourceLabel, status: 'running', progress: line })
    }
    if (key) this.registerSystem({ key, title: spec.title, sourceLabel: spec.sourceLabel, status: 'running' })
    try {
      const value = await run(signal, report)
      if (key) this.registerSystem({ key, title: spec.title, sourceLabel: spec.sourceLabel, status: 'done' })
      return value
    } catch (error: unknown) {
      if (key) {
        const message = error instanceof Error ? error.message : String(error)
        this.registerSystem({ key, title: spec.title, sourceLabel: spec.sourceLabel, status: signal.aborted ? 'canceled' : 'failed', detail: message.slice(0, 200) })
      }
      throw error
    } finally {
      off()
    }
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

  /** 串行原子写：并发变化共用一条链，落盘走公共内核的 0600 写法。 */
  private save(): Promise<void> {
    const run = async (): Promise<void> => {
      // 目录保持 0700：任务记录里有平台指令编号与工作说明。
      await mkdir(statePath('awbotdsh-link'), { recursive: true, mode: 0o700 })
      await writeJson0600(tasksFile(), { tasks: this.tasks })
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
