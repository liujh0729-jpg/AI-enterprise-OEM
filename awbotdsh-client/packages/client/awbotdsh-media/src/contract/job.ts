/**
 * Job 领域契约（对应 ARCHITECTURE.md §4.4 / §5.1 / §5.3）。
 *
 * 只描述状态、结构、合法迁移和事件名，不含执行逻辑：
 * 取消传播、检查点提交、SSE 推送都属于执行层（§6）。
 */
import type { Cost } from './artifact.js'

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export const JOB_STATUSES: readonly JobStatus[] = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
]

/** 终态不可回退；到此不再接受新状态。 */
export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = ['succeeded', 'failed', 'cancelled']

/**
 * 合法迁移表。未列出的迁移一律非法（含自迁移与终态出发）。
 * queued 不能直接失败：必须先进入 running，失败才有适配器上下文。
 */
export const JOB_TRANSITIONS: Readonly<Record<JobStatus, readonly JobStatus[]>> = {
  queued: ['running', 'cancelled'],
  running: ['succeeded', 'failed', 'cancelled'],
  succeeded: [],
  failed: [],
  cancelled: [],
}

export function isJobStatus(value: unknown): value is JobStatus {
  return typeof value === 'string' && (JOB_STATUSES as readonly string[]).includes(value)
}

export function isTerminalStatus(status: JobStatus): boolean {
  return (TERMINAL_JOB_STATUSES as readonly string[]).includes(status)
}

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return JOB_TRANSITIONS[from].includes(to)
}

export class IllegalJobTransitionError extends Error {
  readonly from: JobStatus
  readonly to: JobStatus

  constructor(from: JobStatus, to: JobStatus) {
    super(`illegal job transition: ${from} -> ${to}`)
    this.name = 'IllegalJobTransitionError'
    this.from = from
    this.to = to
  }
}

/** 执行层在提交状态前调用；非法迁移必须显式报错，不得静默忽略。 */
export function assertTransition(from: JobStatus, to: JobStatus): void {
  if (!canTransition(from, to)) throw new IllegalJobTransitionError(from, to)
}

export interface JobError {
  code: string
  message: string
  retryable: boolean
  requestId: string
}

/** 每个 Step 成功后提交；恢复从第一个未完成 Step 继续。 */
export interface Checkpoint {
  stepId: string
  at: string
  artifactIds: readonly string[]
}

/**
 * 生成阶段的显式 Step 种类（ARCHITECTURE §6）：
 * 解析输入 → 解析模型 → 调用适配器 → 下载/校验 → 提交 Artifact。
 */
export type JobStepKind = 'resolve-input' | 'resolve-model' | 'invoke' | 'download' | 'commit-artifact'

export const JOB_STEP_KINDS: readonly JobStepKind[] = [
  'resolve-input',
  'resolve-model',
  'invoke',
  'download',
  'commit-artifact',
]

export function isJobStepKind(value: unknown): value is JobStepKind {
  return typeof value === 'string' && (JOB_STEP_KINDS as readonly string[]).includes(value)
}

/**
 * 失败分类（ARCHITECTURE §6）：
 * - `retryable`：网络、限流、临时 5xx；
 * - `not_retryable`：参数、鉴权、内容拒绝；
 * - `unknown`：无法判定，允许一次重试但如实标为未知。
 */
export type FailureClass = 'retryable' | 'not_retryable' | 'unknown'

export const FAILURE_CLASSES: readonly FailureClass[] = ['retryable', 'not_retryable', 'unknown']

export function isFailureClass(value: unknown): value is FailureClass {
  return typeof value === 'string' && (FAILURE_CLASSES as readonly string[]).includes(value)
}

/** 同一 Step 最多尝试次数：首次 + 一次重试。 */
export const MAX_STEP_ATTEMPTS = 2

/**
 * 成本知识：宿主/适配器没有价格时只记 `unknown`，绝不编造金额（ARCHITECTURE §6）。
 * `known` 时 `cost` 必填；`unknown` 时忽略 `cost`。
 */
export type CostKnowledge = 'known' | 'unknown'

export interface StepCost {
  readonly knowledge: CostKnowledge
  readonly cost?: Cost
}

/** Job 级成本汇总：逐 Step 成本 + 仅当货币与单位一致时的总额。 */
export interface JobCostSummary {
  readonly knowledge: CostKnowledge
  readonly total?: Cost
  readonly steps: readonly StepCost[]
}

export interface JobStep {
  id: string
  kind: string
  status: JobStatus
  /** 0 到 1。 */
  progress: number
  checkpoint?: Checkpoint
  artifactIds: readonly string[]
  error?: JobError
  /** 1 次起的尝试次数；缺失表示旧记录。 */
  attempts?: number
  /** 失败分类；仅 `status === 'failed'` 时有意义。 */
  failureClass?: FailureClass
  /** 本 Step 的成本；没有价格时为 `unknown`。 */
  cost?: StepCost
}

export interface Job {
  id: string
  projectId: string
  type: string
  status: JobStatus
  steps: readonly JobStep[]
  idempotencyKey: string
  inputHash: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  error?: JobError
  cost?: Cost
  /** 逐 Step 成本汇总；宿主无价格时 `knowledge = unknown`。 */
  costSummary?: JobCostSummary
  /** 本任务由哪个失败任务恢复而来（沿用其幂等键）。 */
  resumedFrom?: string
}

/**
 * 事件名形如 `<上下文>.<过去式>`（§5.3）。
 * 过去式语义无法在类型层校验，运行时只校验形状。
 */
export type DomainEventName = `${string}.${string}`

export type JobEventName =
  | 'job.queued'
  | 'job.started'
  | 'job.progressed'
  | 'job.succeeded'
  | 'job.failed'
  | 'job.cancelled'

export const JOB_EVENT_NAMES: readonly JobEventName[] = [
  'job.queued',
  'job.started',
  'job.progressed',
  'job.succeeded',
  'job.failed',
  'job.cancelled',
]

/** 状态提交后对应的事件；`job.progressed` 不绑定状态迁移。 */
export const JOB_STATUS_EVENT: Readonly<Record<JobStatus, JobEventName>> = {
  queued: 'job.queued',
  running: 'job.started',
  succeeded: 'job.succeeded',
  failed: 'job.failed',
  cancelled: 'job.cancelled',
}

const EVENT_NAME_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/

export function isEventName(value: string): value is DomainEventName {
  return EVENT_NAME_PATTERN.test(value)
}

export function isJobEventName(value: string): value is JobEventName {
  return (JOB_EVENT_NAMES as readonly string[]).includes(value)
}

/** 事件载荷只含 ID 与必要摘要，可重放。 */
export interface JobEventPayload {
  jobId: string
  stepId?: string
  status?: JobStatus
}

export interface JobEvent {
  id: string
  jobId: string
  name: JobEventName
  at: string
  payload: JobEventPayload
}

/** 迁移通过后由调用方提交的状态事件；不推进状态时返回 progression。 */
export function jobEventNameFor(from: JobStatus, to: JobStatus): JobEventName | undefined {
  if (from === to) return from === 'running' ? 'job.progressed' : undefined
  return JOB_STATUS_EVENT[to]
}
