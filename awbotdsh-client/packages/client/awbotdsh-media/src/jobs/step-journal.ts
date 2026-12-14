/**
 * Job Step 检查点日志（ARCHITECTURE §4.4 / §6）。
 *
 * 记录的是一份 job 的显式 Step 链：解析输入（resolve-input）→ 解析模型
 * （resolve-model）→ 调用适配器（invoke）→ 下载/校验（download）→ 提交 Artifact
 * （commit-artifact）。每个 job 一份 JSON 文档，落在
 * `$DSH_HOME/awbotdsh-media/jobs/steps/<jobId>.json`（临时文件 + rename 原子替换），
 * 同时在状态提交后向 {@link JobEventLog} 追加 `job.progressed` 帧（先落盘再推送）。
 *
 * 可靠性规则：
 * - 幂等键由 job 决定并沿用：恢复任务写 `resumedFrom`，不新造身份；
 * - `commit-artifact` 是真正的检查点：成功即记 `artifactIds`；恢复时已提交的
 *   Step 直接跳过（不再调用适配器，不重复扣费、不重复落产物）；
 * - 失败分类三类：只有 `retryable` / `unknown` 且未超过 {@link MAX_STEP_ATTEMPTS}
 *   的失败 Step 可重试；`not_retryable` 原地失败，恢复时明确拒绝；
 * - 取消后不再提交：未完成 Step 标为 `cancelled`，后续成功写入被忽略。
 *
 * 同进程内一个实例是同一份序列（内存缓存 + 落盘），生产者与 HTTP 边界共享它。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Cost } from '../contract/artifact.js'
import {
  isJobStatus,
  isJobStepKind,
  isFailureClass,
  MAX_STEP_ATTEMPTS,
  type CostKnowledge,
  type FailureClass,
  type JobCostSummary,
  type JobStatus,
  type JobStepKind,
  type StepCost,
} from '../contract/job.js'
import { pluginRoot } from '../settings.js'
import { classifyFailure } from './failure.js'
import { JobEventLog } from './event-log.js'

/** 一个 job 的可恢复操作描述：恢复时按它重放同一条业务链路。 */
export interface JobOperation {
  /** 业务入口：`run`（一键生产）、`media`（单项生成）、`work`（其它旧任务）。 */
  readonly kind: string
  readonly projectId: string
  readonly label: string
  readonly params: Readonly<Record<string, unknown>>
}

/** 失败摘要：保留分类，供恢复与展示判断。 */
export interface StepFailureRecord {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
  readonly failureClass: FailureClass
}

/** 一个显式 Step 的持久化记录。 */
export interface StepRecord {
  readonly id: string
  readonly kind: JobStepKind
  /** 逻辑键（`<stage>:<slotKey>` 或 `stage:<stage>`）；同一键重生成沿用。 */
  readonly key: string
  status: JobStatus
  /** 1 次起的尝试次数。 */
  attempt: number
  readonly startedAt: string
  finishedAt?: string
  artifactIds: readonly string[]
  cost: StepCost
  error?: StepFailureRecord
}

/** 一个 job 的 Step 快照。 */
export interface JobJournalRecord {
  readonly schemaVersion: 1
  readonly jobId: string
  readonly projectId: string
  readonly operation: JobOperation
  readonly idempotencyKey: string
  readonly resumedFrom?: string
  readonly steps: readonly StepRecord[]
  readonly updatedAt: string
}

/** `begin` 的结果：`skip` 表示这一步已有结论，不得再调用适配器。 */
export type StepGate =
  | { readonly skip: true; readonly record: StepRecord; readonly reason: 'succeeded' | 'failed' | 'cancelled' }
  | { readonly skip: false; readonly attempt: number }

/** 一条成本明细：契约 {@link StepCost} 加 Step 身份。 */
export interface CostEntry extends StepCost {
  readonly stepId: string
  readonly key: string
}

/** Job 成本汇总：逐 Step 明细与（同币种同单位时的）总额。 */
export interface JobCostView extends JobCostSummary {
  readonly steps: readonly CostEntry[]
}

/** 恢复计划：可重试的失败 Step 与不可重试的失败 Step 分开列。 */
export interface ResumePlan {
  readonly jobId: string
  readonly retryable: readonly StepRecord[]
  readonly blocked: readonly StepRecord[]
}

/** 失败 Step 的摘要（进错误 details，不含本机路径）。 */
export interface ResumeStepSummary {
  readonly stepId: string
  readonly kind: JobStepKind
  readonly key: string
  readonly attempt: number
  readonly failureClass: FailureClass
  readonly message: string
}

export interface JobStepJournalOptions {
  /** 默认 `$DSH_HOME/awbotdsh-media/jobs/steps`。 */
  readonly dir?: string
  /** 时钟（毫秒），便于测试；默认 `Date.now`。 */
  readonly now?: () => number
  /** 共享事件日志；省略时自建一份默认目录的日志。 */
  readonly log?: JobEventLog
}

const SCHEMA_VERSION = 1

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Step id 稳定且合法（`step_[0-9a-z]+`）：由 job + 种类 + 逻辑键派生。 */
function stepIdOf(jobId: string, kind: JobStepKind, key: string): string {
  const digest = createHash('sha256').update(`${jobId}\u0000${kind}\u0000${key}`).digest('hex')
  return `step_${digest.slice(0, 24)}`
}

function costOf(value: unknown): StepCost {
  if (isRecord(value) && value.knowledge === 'known' && isRecord(value.cost)) {
    const { currency, amount, unit } = value.cost
    if ((currency === 'CNY' || currency === 'USD') && typeof amount === 'number' && Number.isFinite(amount) && amount >= 0
      && (unit === 'call' || unit === 'image' || unit === 'second' || unit === 'token' || unit === 'clip')) {
      return { knowledge: 'known', cost: { currency, amount, unit } }
    }
  }
  return { knowledge: 'unknown' }
}

function stepFromRecord(raw: unknown): StepRecord | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id : ''
  const kind = isJobStepKind(raw.kind) ? raw.kind : null
  const key = typeof raw.key === 'string' ? raw.key : ''
  const status = isJobStatus(raw.status) ? raw.status : null
  const startedAt = typeof raw.startedAt === 'string' ? raw.startedAt : ''
  if (!id || kind === null || !key || status === null || !startedAt) return null
  const attempt = typeof raw.attempt === 'number' && Number.isSafeInteger(raw.attempt) && raw.attempt > 0 ? raw.attempt : 1
  const artifactIds = Array.isArray(raw.artifactIds)
    ? raw.artifactIds.filter((item): item is string => typeof item === 'string')
    : []
  const error = isRecord(raw.error) && typeof raw.error.message === 'string'
    ? {
        code: typeof raw.error.code === 'string' ? raw.error.code : 'STEP_FAILED',
        message: raw.error.message,
        retryable: raw.error.retryable === true,
        failureClass: isFailureClass(raw.error.failureClass) ? raw.error.failureClass : 'unknown' as const,
      }
    : undefined
  return {
    id,
    kind,
    key,
    status,
    attempt,
    startedAt,
    ...(typeof raw.finishedAt === 'string' ? { finishedAt: raw.finishedAt } : {}),
    artifactIds,
    cost: costOf(raw.cost),
    ...(error === undefined ? {} : { error }),
  }
}

function operationFromRecord(raw: unknown): JobOperation | null {
  if (!isRecord(raw)) return null
  const kind = typeof raw.kind === 'string' ? raw.kind : ''
  const projectId = typeof raw.projectId === 'string' ? raw.projectId : ''
  const label = typeof raw.label === 'string' ? raw.label : ''
  if (!kind || !projectId) return null
  return { kind, projectId, label, params: isRecord(raw.params) ? raw.params : {} }
}

function recordFromDisk(raw: unknown, jobId: string): JobJournalRecord | null {
  if (!isRecord(raw) || raw.jobId !== jobId) return null
  const operation = operationFromRecord(raw.operation)
  if (operation === null) return null
  const steps = Array.isArray(raw.steps)
    ? raw.steps.map(stepFromRecord).filter((item): item is StepRecord => item !== null)
    : []
  return {
    schemaVersion: SCHEMA_VERSION,
    jobId,
    projectId: typeof raw.projectId === 'string' ? raw.projectId : operation.projectId,
    operation,
    idempotencyKey: typeof raw.idempotencyKey === 'string' && raw.idempotencyKey ? raw.idempotencyKey : jobId,
    ...(typeof raw.resumedFrom === 'string' && raw.resumedFrom ? { resumedFrom: raw.resumedFrom } : {}),
    steps,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
  }
}

/**
 * 一个 job 的 Step 检查点日志；同进程内共享一份内存缓存与事件日志。
 */
export class JobStepJournal {
  private readonly options: JobStepJournalOptions
  private readonly cache = new Map<string, JobJournalRecord | null>()
  private readonly events: JobEventLog

  constructor(options: JobStepJournalOptions = {}) {
    this.options = options
    this.events = options.log ?? new JobEventLog()
  }

  /** Step 记录目录；默认 `$DSH_HOME/awbotdsh-media/jobs/steps`。 */
  dir(): string {
    return this.options.dir ?? join(pluginRoot(), 'jobs', 'steps')
  }

  /** 一个 job 的记录文件；jobId 编码后作为文件名。 */
  fileOf(jobId: string): string {
    return join(this.dir(), `${encodeURIComponent(jobId)}.json`)
  }

  /** 共享的事件日志（生产者与 SSE 共用同一 id 序列）。 */
  log(): JobEventLog {
    return this.events
  }

  /** 读取一个 job 的记录；不存在或损坏都返回 undefined。 */
  read(jobId: string): JobJournalRecord | undefined {
    return this.load(jobId) ?? undefined
  }

  /** 登记 job 的操作描述；同 job 重复登记保留已有 Step，不重置检查点。 */
  beginJob(input: {
    readonly jobId: string
    readonly projectId: string
    readonly operation: JobOperation
    readonly idempotencyKey?: string
    readonly resumedFrom?: string
  }): JobJournalRecord {
    const previous = this.load(input.jobId)
    const record: JobJournalRecord = {
      schemaVersion: SCHEMA_VERSION,
      jobId: input.jobId,
      projectId: input.projectId,
      operation: input.operation,
      idempotencyKey: input.idempotencyKey ?? previous?.idempotencyKey ?? input.jobId,
      ...(input.resumedFrom === undefined ? {} : { resumedFrom: input.resumedFrom }),
      steps: previous?.steps ?? [],
      updatedAt: this.nowIso(),
    }
    this.store(record)
    return record
  }

  /** 操作描述；未登记（旧任务/重启）时 undefined，恢复据此明确拒绝。 */
  operationOf(jobId: string): JobOperation | undefined {
    return this.load(jobId)?.operation
  }

  /** 一个 job 的 Step 列表（只读副本）。 */
  stepsOf(jobId: string): readonly StepRecord[] {
    return this.load(jobId)?.steps ?? []
  }

  /** 绑定到某个 job（可带恢复来源）的写入作用域。 */
  scope(input: { readonly jobId?: string; readonly resumeFrom?: string } = {}): JobStepScope {
    return new JobStepScope(this, input.resumeFrom, input.jobId ?? '')
  }

  /**
   * 开工一个 Step：已成功/已终止的 Step 返回 `skip`。
   *
   * 恢复时先看当前 job，再看 `resumeFrom` 的源 job：成功即跳过；
   * 失败按分类与尝试次数决定重试（`attempt + 1`）或跳过（保持失败）。
   * @param jobId - 当前 job。
   * @param resumeFrom - 恢复来源 job；普通执行时 undefined。
   * @param kind - Step 种类。
   * @param key - 逻辑键；同一键重生成沿用。
   */
  beginStep(jobId: string, resumeFrom: string | undefined, kind: JobStepKind, key: string): StepGate {
    if (jobId === '') return { skip: false, attempt: 1 }
    const current = this.load(jobId)
    const local = current?.steps.find(step => step.kind === kind && step.key === key)
    const prior = local ?? (resumeFrom === undefined ? undefined : this.findStep(resumeFrom, kind, key))
    if (prior !== undefined) {
      if (prior.status === 'succeeded') return { skip: true, record: prior, reason: 'succeeded' }
      if (prior.status === 'cancelled') return { skip: true, record: prior, reason: 'cancelled' }
      if (prior.status === 'failed') {
        const blocked = prior.error?.failureClass === 'not_retryable' || prior.attempt >= MAX_STEP_ATTEMPTS
        if (blocked) return { skip: true, record: prior, reason: 'failed' }
      }
    }
    const attempt = prior === undefined ? 1 : prior.attempt + 1
    // 未登记 job（缺检查点文档）时只给结论，不落盘：恢复入口会先 beginJob。
    if (current === null) return { skip: false, attempt }
    const record: StepRecord = {
      id: prior?.id ?? stepIdOf(jobId, kind, key),
      kind,
      key,
      status: 'running',
      attempt,
      startedAt: this.nowIso(),
      artifactIds: [],
      cost: { knowledge: 'unknown' },
    }
    this.store(this.withStep(current, record))
    this.emit(jobId, record, `${kind} ${key}（第 ${attempt} 次尝试）`)
    return { skip: false, attempt }
  }

  /** 提交一个 Step 的结论：记 `artifactIds` 与成本；取消后的写入被忽略。 */
  succeedStep(
    jobId: string,
    kind: JobStepKind,
    key: string,
    options: { readonly artifactIds?: readonly string[]; readonly cost?: Cost } = {},
  ): void {
    const current = this.load(jobId)
    if (current === null) return
    const existing = current.steps.find(step => step.kind === kind && step.key === key)
    if (existing === undefined || existing.status === 'cancelled') return
    const artifactIds = [...(options.artifactIds ?? [])]
    const record: StepRecord = {
      ...existing,
      status: 'succeeded',
      finishedAt: this.nowIso(),
      artifactIds,
      cost: options.cost === undefined ? { knowledge: 'unknown' } : { knowledge: 'known', cost: options.cost },
    }
    delete record.error
    this.store(this.withStep(current, record))
    this.emit(jobId, record, `${kind} ${key} 完成${artifactIds.length === 0 ? '' : `（${artifactIds.length} 个产物）`}`)
  }

  /** 记录失败与分类；取消后的写入被忽略（取消不是失败）。 */
  failStep(jobId: string, kind: JobStepKind, key: string, error: unknown, failureClass?: FailureClass): void {
    const current = this.load(jobId)
    if (current === null) return
    const existing = current.steps.find(step => step.kind === kind && step.key === key)
    if (existing === undefined || existing.status === 'cancelled') return
    const failure = failureClass ?? classifyFailure(error)
    const message = error instanceof Error ? error.message : String(error)
    const record: StepRecord = {
      ...existing,
      status: 'failed',
      finishedAt: this.nowIso(),
      error: {
        code: failure === 'not_retryable' ? 'STEP_NOT_RETRYABLE' : failure === 'retryable' ? 'STEP_RETRYABLE' : 'STEP_FAILED',
        message: message.slice(0, 800),
        retryable: failure === 'retryable',
        failureClass: failure,
      },
    }
    this.store(this.withStep(current, record))
    this.emit(jobId, record, `${kind} ${key} 失败（${failure}）`)
  }

  /** 取消后把所有未完成 Step 标为 cancelled；已提交 Step 保留。 */
  cancelUnfinished(jobId: string): number {
    const current = this.load(jobId)
    if (current === null) return 0
    const steps = current.steps.map(step => {
      if (step.status !== 'running') return step
      return {
        ...step,
        status: 'cancelled' as const,
        finishedAt: this.nowIso(),
        error: {
          code: 'STEP_CANCELLED',
          message: '任务已取消，Step 不再提交产物',
          retryable: false,
          failureClass: 'not_retryable' as const,
        },
      }
    })
    const cancelled = steps.filter((step, index) => step !== current.steps[index]).length
    if (cancelled === 0) return 0
    this.store({ ...current, steps, updatedAt: this.nowIso() })
    return cancelled
  }

  /**
   * 恢复计划：失败且可重试、未超过尝试上限的 Step；其余不可重试的单独列出。
   * 没有失败 Step（未开始/全部成功/已取消）时两者都为空。
   * @param jobId - 要恢复的 job。
   */
  resumePlan(jobId: string): ResumePlan {
    const steps = this.load(jobId)?.steps ?? []
    const failed = steps.filter(step => step.status === 'failed')
    return {
      jobId,
      retryable: failed.filter(step => step.error?.failureClass !== 'not_retryable' && step.attempt < MAX_STEP_ATTEMPTS),
      blocked: failed.filter(step => step.error?.failureClass === 'not_retryable' || step.attempt >= MAX_STEP_ATTEMPTS),
    }
  }

  /**
   * Job 成本汇总：只统计已成功的 `commit-artifact` Step。
   *
   * 任何一步没有价格就是 `unknown`（不编造金额）；总额只在同币种同单位时给出。
   * @param jobId - 目标 job。
   */
  costSummary(jobId: string): JobCostView | undefined {
    const current = this.load(jobId)
    if (current === null) return undefined
    const commits = current.steps.filter(step => step.kind === 'commit-artifact' && step.status === 'succeeded')
    const steps: CostEntry[] = commits.map(step => ({
      stepId: step.id,
      key: step.key,
      knowledge: step.cost.knowledge,
      ...(step.cost.cost === undefined ? {} : { cost: step.cost.cost }),
    }))
    const known = steps.filter((entry): entry is CostEntry & { cost: Cost } => entry.knowledge === 'known' && entry.cost !== undefined)
    const knowledge: CostKnowledge = steps.length > 0 && known.length === steps.length ? 'known' : 'unknown'
    if (knowledge !== 'known') return { knowledge, steps }
    const first = known[0]?.cost
    if (first === undefined) return { knowledge, steps }
    const total: Cost | undefined = known.every(entry => entry.cost.currency === first.currency && entry.cost.unit === first.unit)
      ? { currency: first.currency, unit: first.unit, amount: known.reduce((sum, entry) => sum + entry.cost.amount, 0) }
      : undefined
    return { knowledge, ...(total === undefined ? {} : { total }), steps }
  }

  /** 供错误 details 使用的失败 Step 摘要。 */
  failuresOf(jobId: string): ResumeStepSummary[] {
    return (this.load(jobId)?.steps ?? [])
      .filter(step => step.status === 'failed')
      .map(step => ({
        stepId: step.id,
        kind: step.kind,
        key: step.key,
        attempt: step.attempt,
        failureClass: step.error?.failureClass ?? 'unknown',
        message: step.error?.message ?? '',
      }))
  }

  private findStep(jobId: string, kind: JobStepKind, key: string): StepRecord | undefined {
    return this.load(jobId)?.steps.find(step => step.kind === kind && step.key === key)
  }

  private withStep(record: JobJournalRecord, step: StepRecord): JobJournalRecord {
    const steps = record.steps.some(item => item.kind === step.kind && item.key === step.key)
      ? record.steps.map(item => (item.kind === step.kind && item.key === step.key ? step : item))
      : [...record.steps, step]
    return { ...record, steps, updatedAt: this.nowIso() }
  }

  /** 状态提交后向事件日志追加一帧；日志写失败不影响 Step 结论。 */
  private emit(jobId: string, step: StepRecord, text: string): void {
    try {
      this.events.append(jobId, 'job.progressed', {
        jobId,
        stepId: step.id,
        status: 'running',
        progress: `Step ${step.kind}: ${text}`.slice(0, 400),
      })
    } catch {
      // 事件写失败不回滚检查点：下一步会再写。
    }
  }

  private nowIso(): string {
    return new Date(this.options.now?.() ?? Date.now()).toISOString()
  }

  private load(jobId: string): JobJournalRecord | null {
    const cached = this.cache.get(jobId)
    if (cached !== undefined) return cached
    let record: JobJournalRecord | null = null
    const file = this.fileOf(jobId)
    if (existsSync(file)) {
      try {
        record = recordFromDisk(JSON.parse(readFileSync(file, 'utf8')) as unknown, jobId)
      } catch {
        record = null
      }
    }
    this.cache.set(jobId, record)
    return record
  }

  /** 原子写：临时文件 + rename，避免半截文档被恢复读取。 */
  private store(record: JobJournalRecord): void {
    this.cache.set(record.jobId, record)
    const file = this.fileOf(record.jobId)
    const tmp = `${file}.tmp`
    try {
      mkdirSync(this.dir(), { recursive: true })
      writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
      renameSync(tmp, file)
    } catch {
      // 落盘失败时保留内存结果：本次执行继续，恢复在下次写入时对齐。
    }
  }
}

/**
 * 绑定到某个 job 的写入作用域。
 *
 * 管道每次生成都拿一个 scope：`checkpoint` 判断条目是否已提交，`begin/succeed/fail`
 * 记录显式 Step。未登记 job（如测试里手工构造的 pipe）时 scope 不写任何记录。
 */
export class JobStepScope {
  private jobId: string

  constructor(
    private readonly journal: JobStepJournal,
    private readonly resumeFrom: string | undefined,
    jobId: string,
  ) {
    this.jobId = jobId
  }

  /** 注册表在 `start()` 返回后才给出 id；拿到后绑定到本作用域。 */
  attach(jobId: string): void {
    this.jobId = jobId
  }

  /** 当前 job 的 id（未绑定时空串）。 */
  id(): string {
    return this.jobId
  }

  /** 已成功提交的检查点（先看当前 job，再看恢复来源）。 */
  checkpoint(kind: JobStepKind, key: string): StepRecord | undefined {
    if (this.jobId === '') return undefined
    const local = this.journal.stepsOf(this.jobId).find(step => step.kind === kind && step.key === key)
    if (local !== undefined) return local.status === 'succeeded' ? local : undefined
    if (this.resumeFrom === undefined) return undefined
    const source = this.journal.stepsOf(this.resumeFrom).find(step => step.kind === kind && step.key === key)
    return source?.status === 'succeeded' ? source : undefined
  }

  /** 开工：已提交跳过、不可重试/超限的失败跳过，其余记新一次尝试。 */
  begin(kind: JobStepKind, key: string): StepGate {
    return this.journal.beginStep(this.jobId, this.resumeFrom, kind, key)
  }

  succeed(kind: JobStepKind, key: string, options: { readonly artifactIds?: readonly string[]; readonly cost?: Cost } = {}): void {
    this.journal.succeedStep(this.jobId, kind, key, options)
  }

  fail(kind: JobStepKind, key: string, error: unknown, failureClass?: FailureClass): void {
    this.journal.failStep(this.jobId, kind, key, error, failureClass)
  }
}
