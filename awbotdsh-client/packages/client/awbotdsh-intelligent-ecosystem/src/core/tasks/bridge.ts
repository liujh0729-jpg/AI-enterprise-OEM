/**
 * 生态任务总线（设计 §5.5、§4）：把「需要人或 AI 回来处理」的本地实体同步成宿主任务，
 * 以 `分类:实体 id` 为稳定键，本地实体是事实源。
 *
 * 宿主 Schedule 是可选服务：注入的 `host` 缺席时整条桥降级为不可用（`available=false`、
 * `reconcile()` 返回 `degraded`），不建任务、不抛错。工厂不启动任何东西——`start()` 与
 * `reconcile()` 由主线在装配完成后自行调用。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/tasks/bridge
 */

/**
 * 任务桥只构造两种定时：兜底「60 秒后提醒」与备份提醒的每周 cron。
 *
 * 与 `@deepseek-ai/dsh-schedule` 的 `ScheduleTiming` 结构一致，但按本包已声明的依赖
 * （不能新增包依赖）只保留用到的那两支，注入真实 ScheduleService 时按结构兼容。
 */
export type TaskTiming =
  | { readonly kind: 'after'; readonly after_seconds: number }
  | { readonly kind: 'cron'; readonly cron: { readonly expression: string; readonly time_zone: string } }

/** 生态里「需要人或 AI 回来处理」的本地状态来源。分类同时作为任务管理里的过滤前缀。 */
export type TaskSource = 'bot-approval' | 'comment-moderation' | 'pet-approval' | 'supply-preview' | 'backup'

/** 任务桥只依赖的 Schedule 管理面；宿主 ScheduleService 满足它，缺席时桥退化为内置清单。 */
export interface TaskHost {
  create(request: { title: string; prompt: string; timing: TaskTiming }): Promise<{ id: string }>
  edit(request: { id: string; action: 'delete'; expectedUpdatedAt?: string | null }): Promise<unknown>
  /** 查询任务是否还在；人在任务管理页删掉的任务会返回 schedule_not_found。 */
  view?(request: { id: string }): Promise<unknown>
}

/** 桥从中读取本地状态的小世界运行时面。 */
export interface TaskRuntime {
  social(action: string, input?: Record<string, unknown>): Promise<unknown>
  listPendingComments(): Promise<Array<{ id: string; content_id: string; created_at: number }>>
  /** 灵宠发起的 R2/R3 动作待主人审批。 */
  listPendingApprovals?(): Promise<Array<{ id: string; tool_name?: string; risk?: string }>>
  /** 已发起匹配、等待沟通预览确认的批次（供需服务）。 */
  listPendingSupplyMatches?(): Promise<Array<{ listingId: string; matchRunId: string; title?: string }>>
}

export type TaskBridgeLog = (level: 'info' | 'warn', message: string) => void

/** 已同步映射的持久化；文件由注入方决定位置与权限。 */
export interface TaskBridgeStore {
  load(): Promise<Map<string, string>>
  save(entries: Map<string, string>): Promise<void>
}

export interface TaskBridgeOptions {
  runtime: TaskRuntime
  host?: TaskHost | undefined
  store: TaskBridgeStore
  categories?: Partial<Record<TaskSource, boolean>>
  log?: TaskBridgeLog
  /** Reconcile 的兜底定时器；0 表示只在启动与显式调用时同步。 */
  intervalMs?: number
}

export interface ReconcileResult {
  created: number
  archived: number
  missing: number
  degraded: boolean
}

/** 任务标题带分类前缀，任务管理页可按前缀过滤；正文里保留实体 id 供人或 AI 回查。 */
const SOURCE_TITLE: Record<TaskSource, string> = {
  'bot-approval': '小世界 · Bot 动作待审批',
  'comment-moderation': '小世界 · 评论待审核',
  'pet-approval': '小世界 · 灵宠动作待审批',
  'supply-preview': '小世界 · 供需沟通预览待确认',
  backup: '小世界 · 世界备份提醒',
}

const SOURCE_PROMPT: Record<TaskSource, string> = {
  'bot-approval': 'Bot 发起的敏感动作在等你审批。打开 AWBotDSH → 小世界 → 社交世界 → Bot，在审计日志里查看并批准或拒绝；也可以让 AI 先生成审查意见再决定。',
  'comment-moderation': '有评论等待审核。打开 AWBotDSH → 小世界 → 社交世界 → 频道，在对应内容下批准或拒绝；也可以让 AI 预筛后由你终审。',
  'pet-approval': '灵宠要执行一个需要批准的动作。打开 AWBotDSH → 小世界 → 灵宠，查看动作说明与风险级后批准或拒绝；R3 动作每次都必须由你亲自确认。',
  'supply-preview': '供需匹配的 AI 沟通预览等待确认。打开 AWBotDSH → 小世界 → 供需服务，在匹配批次里查看预览并确认发送。',
  backup: '提醒做一次小世界备份：设置 → 小世界 → 运行管理里填写备份路径和口令（至少 10 位）后创建备份。',
}

/** 日常备份提醒：每周一 09:00（本地时区）。 */
const BACKUP_TIMING: TaskTiming = {
  kind: 'cron',
  cron: { expression: '0 9 * * 1', time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
}

function keyOf(source: TaskSource, entityId: string): string {
  return `${source}:${entityId}`
}

function asRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row)) : []
}

function idOf(row: Record<string, unknown>): string {
  return typeof row.id === 'string' ? row.id : ''
}

function isScheduleConflict(result: unknown): boolean {
  return !!result && typeof result === 'object' && (result as { code?: unknown }).code === 'schedule_conflict'
}

/**
 * 本地实体 → 宿主任务管理的同步桥。本地实体是事实源，以 `分类:实体 id`
 * 为稳定键：同一实体只建一条宿主任务，实体处理后归档，绝不重复建。
 */
export class TaskBridge {
  private readonly runtime: TaskRuntime
  private readonly host: TaskHost | undefined
  private readonly store: TaskBridgeStore
  private readonly categories: Partial<Record<TaskSource, boolean>>
  private readonly log: TaskBridgeLog
  private readonly intervalMs: number
  private mappings = new Map<string, string>()
  private timer: ReturnType<typeof setInterval> | null = null
  private loading: Promise<void> | null = null
  private running: Promise<ReconcileResult> | null = null
  private disposed = false

  constructor(options: TaskBridgeOptions) {
    this.runtime = options.runtime
    this.host = options.host
    this.store = options.store
    this.categories = options.categories ?? {}
    this.log = options.log ?? (() => {})
    this.intervalMs = Math.max(0, options.intervalMs ?? 0)
  }

  get available(): boolean {
    return !!this.host
  }

  /** 首次同步前先读回映射；启动兜底定时器。重复调用是幂等的。 */
  async start(): Promise<void> {
    await this.ensureLoaded()
    if (this.intervalMs > 0 && !this.timer) {
      this.timer = setInterval(() => {
        void this.reconcile().catch((error: unknown) => {
          this.log('warn', `任务桥定时同步失败：${error instanceof Error ? error.message : String(error)}`)
        })
      }, this.intervalMs)
    }
  }

  /** 全量对齐一次：本地仍在的实体 → 保证有宿主任务；本地已消失的 → 删除宿主任务。 */
  reconcile(): Promise<ReconcileResult> {
    this.running ??= this.runReconcile().finally(() => { this.running = null })
    return this.running
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async ensureLoaded(): Promise<void> {
    this.loading ??= this.store.load().then((entries) => { this.mappings = entries })
    await this.loading
  }

  private categoryEnabled(source: TaskSource): boolean {
    return this.categories[source] !== false
  }

  /**
   * 读取一类待办；某一域不可用（例如宿主未注入安全凭据适配器）时只跳过该类，
   * 不能让它把任务桥的定时同步变成未处理拒绝并拖垮宿主进程。
   */
  private async pendingEntities(): Promise<{ source: TaskSource; id: string; timing?: TaskTiming }[]> {
    const entities: { source: TaskSource; id: string; timing?: TaskTiming }[] = []
    if (this.categoryEnabled('bot-approval')) {
      try {
        for (const row of asRows(await this.runtime.social('bot-action-list'))) {
          const id = idOf(row)
          if (id && row.status === 'PENDING') entities.push({ source: 'bot-approval', id })
        }
      } catch (error) {
        this.log('warn', `任务桥：小世界待审批不可用，已跳过：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (this.categoryEnabled('comment-moderation')) {
      for (const row of await this.runtime.listPendingComments()) {
        if (row.id) entities.push({ source: 'comment-moderation', id: row.id })
      }
    }
    if (this.categoryEnabled('pet-approval') && this.runtime.listPendingApprovals) {
      for (const row of await this.runtime.listPendingApprovals()) {
        if (row.id) entities.push({ source: 'pet-approval', id: row.id })
      }
    }
    if (this.categoryEnabled('supply-preview') && this.runtime.listPendingSupplyMatches) {
      for (const row of await this.runtime.listPendingSupplyMatches()) {
        if (row.matchRunId) entities.push({ source: 'supply-preview', id: row.matchRunId })
      }
    }
    if (this.categoryEnabled('backup')) entities.push({ source: 'backup', id: 'weekly', timing: BACKUP_TIMING })
    return entities
  }

  private async createFor(source: TaskSource, id: string, timing: TaskTiming | undefined): Promise<void> {
    const host = this.host
    if (!host) return
    const entry = await host.create({
      title: SOURCE_TITLE[source],
      prompt: `${SOURCE_PROMPT[source]}\n\n关联记录：${keyOf(source, id)}`,
      timing: timing ?? { kind: 'after', after_seconds: 60 },
    })
    this.mappings.set(keyOf(source, id), entry.id)
    await this.persist()
  }

  /** 宿主任务是否仍存在；查询不可用或查询失败时保守地认为存在。 */
  private async stillExists(key: string): Promise<boolean> {
    const host = this.host
    const taskId = this.mappings.get(key)
    if (!host?.view || !taskId) return true
    try {
      const result = await host.view({ id: taskId })
      if (result && typeof result === 'object' && (result as { code?: unknown }).code === 'schedule_not_found') {
        this.mappings.delete(key)
        await this.persist()
        return false
      }
      return true
    } catch {
      return true
    }
  }

  private async archive(key: string): Promise<'archived' | 'missing'> {
    const host = this.host
    const taskId = this.mappings.get(key)
    if (!host || !taskId) return 'missing'
    let result: unknown
    try {
      result = await host.edit({ id: taskId, action: 'delete' })
    } catch (error) {
      this.log('warn', `任务桥：删除宿主任务失败 ${key}：${error instanceof Error ? error.message : String(error)}`)
      return 'missing'
    }
    if (isScheduleConflict(result)) {
      this.log('warn', `任务桥：宿主任务已被修改，保留映射 ${key}`)
      return 'missing'
    }
    // 删除成功，或任务已被人在管理页删掉（schedule_not_found），都按完成处理并清掉本地映射。
    this.mappings.delete(key)
    await this.persist()
    return 'archived'
  }

  private async runReconcile(): Promise<ReconcileResult> {
    await this.ensureLoaded()
    const result: ReconcileResult = { created: 0, archived: 0, missing: 0, degraded: !this.host }
    if (!this.host) return result
    let pending: { source: TaskSource; id: string; timing?: TaskTiming }[]
    try {
      pending = await this.pendingEntities()
    } catch (error) {
      this.log('warn', `任务桥：待办读取失败，本轮降级：${error instanceof Error ? error.message : String(error)}`)
      return { ...result, degraded: true }
    }
    const wanted = new Set(pending.map(entity => keyOf(entity.source, entity.id)))
    for (const entity of pending) {
      if (this.disposed) break
      const key = keyOf(entity.source, entity.id)
      if (this.mappings.has(key)) {
        if (await this.stillExists(key)) continue
      }
      try {
        await this.createFor(entity.source, entity.id, entity.timing)
        result.created += 1
      } catch (error) {
        result.missing += 1
        this.log('warn', `任务桥：创建宿主任务失败 ${key}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    for (const key of [...this.mappings.keys()]) {
      if (wanted.has(key)) continue
      if (await this.archive(key) === 'archived') result.archived += 1
    }
    return result
  }

  private async persist(): Promise<void> {
    try {
      await this.store.save(new Map(this.mappings))
    } catch (error) {
      this.log('warn', `任务桥：保存映射失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/**
 * 创建任务桥：依赖与旧版一致（`runtime` / `host` / `store` 全部注入），不自动启动。
 *
 * 主线拿到实例后自行决定何时 `start()`（读回映射并可开兜底定时器）与 `reconcile()`，
 * 拆除时调用 `dispose()`。
 * @param options - 运行时、宿主 Schedule 面、映射持久化与分类开关。
 * @returns 任务桥实例；`host` 缺席时 `available` 为 `false`。
 */
export function createTaskBridge (options: TaskBridgeOptions): TaskBridge {
  return new TaskBridge(options)
}
