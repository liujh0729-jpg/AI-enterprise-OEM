/**
 * 自动化记录与宿主后台任务的单一真相。
 *
 * 任务注册表报告 `running / stopping / completed / killed / failed`，
 * 面板读取的记录沿用 `running / done / failed / cancelled`；两套词表只在这里
 * 映射一次。运行中不覆盖记录里的 phase/progress——那是生产者在推进阶段时写的；
 * 只有 job 已落终态时才回填记录的 status/phase，避免记录与 job 各说一套。
 */
import type { AutomationRecord } from './automation-types.js'

/** 任务状态及其等价写法；未知值按「仍在运行」处理，绝不凭空宣告完成。 */
export type AutomationJobStatus =
  | 'queued'
  | 'running'
  | 'stopping'
  | 'completed'
  | 'done'
  | 'succeeded'
  | 'failed'
  | 'killed'
  | 'cancelled'

/** 一个 job 的最小投影：只需要状态与终态原因。 */
export interface AutomationJobSnapshot {
  readonly status?: unknown
  readonly detail?: unknown
}

/** job 终态映射到记录后的结果。 */
export interface JobTerminalState {
  /** 与面板兼容的记录状态。 */
  readonly status: AutomationRecord['status']
  /** 终态阶段；运行中缺省，表示保留记录自己的阶段。 */
  readonly phase?: AutomationRecord['phase']
  /** 是否已落终态。 */
  readonly terminal: boolean
  /** job 报告的终态原因（`detail`），用于补全记录的错误说明。 */
  readonly detail?: string
}

/** 未完成或无法判断状态的 job：记录保持运行，阶段由生产者继续推进。 */
const LIVE: JobTerminalState = { status: 'running', terminal: false }

const TERMINALS: Readonly<Record<AutomationJobStatus, JobTerminalState>> = {
  queued: LIVE,
  running: LIVE,
  stopping: LIVE,
  completed: { status: 'done', phase: 'done', terminal: true },
  done: { status: 'done', phase: 'done', terminal: true },
  succeeded: { status: 'done', phase: 'done', terminal: true },
  failed: { status: 'failed', phase: 'failed', terminal: true },
  killed: { status: 'cancelled', phase: 'cancelled', terminal: true },
  cancelled: { status: 'cancelled', phase: 'cancelled', terminal: true },
}

/** 记录取消时的统一说明；取消接口与派生终态共用一个文案。 */
export const AUTOMATION_CANCELLED_ERROR = '任务已取消'

/**
 * 记录的终态映射：`queued/running/stopping` 仍是运行中，`completed/done/succeeded`
 * 记为完成，`killed/cancelled` 记为取消，`failed` 记为失败。
 * @param job - job 投影；null/缺省或未知状态都按运行中处理。
 * @returns 记录可写回的 status/phase 与终态标记。
 */
export function deriveJobTerminal(job: AutomationJobSnapshot | null | undefined): JobTerminalState {
  const status = typeof job?.status === 'string' ? job.status.trim().toLowerCase() : ''
  const known = (TERMINALS as Readonly<Record<string, JobTerminalState | undefined>>)[status]
  const detail = typeof job?.detail === 'string' && job.detail.trim() !== '' ? job.detail.trim() : undefined
  if (known === undefined || !known.terminal) return known ?? LIVE
  return detail === undefined ? known : { ...known, detail }
}

/**
 * 把 job 的终态写回记录：只在 job 已落终态且记录尚未同步时生成新对象。
 * 与状态无关的字段（plan/progress/log/previewPath/draftDir/installed/…）原样保留，
 * 因此面板读取的字段契约不变；记录本来就是这个终态时返回原对象，读接口可据此跳过落盘。
 * @param record - 磁盘上的自动化记录。
 * @param job - 记录关联的后台任务投影。
 * @returns 已对齐终态的记录；job 仍在运行或无可用状态时返回原记录。
 */
export function applyJobTerminal(
  record: AutomationRecord,
  job: AutomationJobSnapshot | null | undefined,
): AutomationRecord {
  const terminal = deriveJobTerminal(job)
  if (!terminal.terminal || terminal.phase === undefined) return record
  if (record.status === terminal.status && record.phase === terminal.phase) return record
  const fallback = terminal.status === 'cancelled'
    ? AUTOMATION_CANCELLED_ERROR
    : terminal.status === 'failed' ? terminal.detail ?? '' : ''
  return {
    ...record,
    status: terminal.status,
    phase: terminal.phase,
    error: record.error !== '' ? record.error : fallback,
    updatedAt: new Date().toISOString(),
  }
}
