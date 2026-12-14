/**
 * Job 状态机与事件名的表驱动契约覆盖（ARCHITECTURE.md §4.4 / §5.3、docs/CONTRACT.md §3）。
 *
 * 只断言契约：合法/非法迁移、终态不可回退、事件名落在契约联合内、
 * 宿主状态到契约状态的映射不产生契约外事件。
 */
import { describe, expect, it } from 'vitest'
import { contractStatusOf, jobStreamEventName } from '../src/api/job-events.ts'
import {
  IllegalJobTransitionError,
  JOB_EVENT_NAMES,
  JOB_STATUSES,
  JOB_STATUS_EVENT,
  JOB_TRANSITIONS,
  TERMINAL_JOB_STATUSES,
  assertTransition,
  canTransition,
  isEventName,
  isJobEventName,
  isJobStatus,
  isTerminalStatus,
  jobEventNameFor,
  type JobStatus,
} from '../src/contract/job.ts'

const LEGAL: ReadonlyArray<readonly [JobStatus, JobStatus]> = [
  ['queued', 'running'],
  ['queued', 'cancelled'],
  ['running', 'succeeded'],
  ['running', 'failed'],
  ['running', 'cancelled'],
]

const ALL_PAIRS: ReadonlyArray<readonly [JobStatus, JobStatus]> = JOB_STATUSES.flatMap(from =>
  JOB_STATUSES.map(to => [from, to] as const),
)
const LEGAL_KEYS = new Set(LEGAL.map(([from, to]) => `${from}>${to}`))
const ILLEGAL = ALL_PAIRS.filter(([from, to]) => !LEGAL_KEYS.has(`${from}>${to}`))

describe('Job 迁移表', () => {
  it('状态集合与迁移表覆盖同一组状态', () => {
    expect([...JOB_STATUSES]).toEqual(['queued', 'running', 'succeeded', 'failed', 'cancelled'])
    expect(Object.keys(JOB_TRANSITIONS).sort()).toEqual([...JOB_STATUSES].sort())
    expect(ALL_PAIRS).toHaveLength(25)
    expect(LEGAL).toHaveLength(5)
  })

  it.each(LEGAL)('合法迁移 %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true)
    expect(JOB_TRANSITIONS[from]).toContain(to)
    expect(() =>{  assertTransition(from, to) }).not.toThrow()
  })

  it.each(ILLEGAL)('非法迁移 %s -> %s 显式报错', (from, to) => {
    expect(canTransition(from, to)).toBe(false)
    let thrown: unknown
    try {
      assertTransition(from, to)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(IllegalJobTransitionError)
    expect(thrown).toMatchObject({ name: 'IllegalJobTransitionError', from, to })
  })

  it.each(TERMINAL_JOB_STATUSES)('终态 %s 不可回退', (status) => {
    expect(TERMINAL_JOB_STATUSES).toContain(status)
    expect(isTerminalStatus(status)).toBe(true)
    expect(JOB_TRANSITIONS[status]).toEqual([])
    for (const to of JOB_STATUSES) expect(canTransition(status, to), `${status} -> ${to}`).toBe(false)
  })

  it('非终态与契约外状态判定', () => {
    expect(TERMINAL_JOB_STATUSES).toEqual(['succeeded', 'failed', 'cancelled'])
    for (const status of ['queued', 'running']) expect(isTerminalStatus(status as JobStatus)).toBe(false)
    for (const status of JOB_STATUSES) expect(isJobStatus(status)).toBe(true)
    for (const value of ['completed', 'killed', 'stopping', 'Succeeded', '', 1, null]) expect(isJobStatus(value)).toBe(false)
  })
})

describe('Job 事件名', () => {
  const EXPECTED = ['job.queued', 'job.started', 'job.progressed', 'job.succeeded', 'job.failed', 'job.cancelled']

  it('事件联合与契约集合一致', () => {
    expect([...JOB_EVENT_NAMES].sort()).toEqual([...EXPECTED].sort())
  })

  it.each(JOB_EVENT_NAMES)('%s 在契约联合内且符合命名形状', (name) => {
    expect(isJobEventName(name)).toBe(true)
    expect(isEventName(name)).toBe(true)
    expect(name).toMatch(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/)
    expect(isEventName(name.replace('.', '_'))).toBe(false)
    expect(isEventName(name.toUpperCase())).toBe(false)
  })

  it.each(JOB_STATUSES)('状态 %s 提交后的事件在联合内', (status) => {
    expect(isJobEventName(JOB_STATUS_EVENT[status])).toBe(true)
  })

  it.each(LEGAL)('迁移 %s -> %s 映射为契约内过去式事件', (from, to) => {
    const name = jobEventNameFor(from, to)
    expect(name).toBeDefined()
    expect(isJobEventName(name ?? '')).toBe(true)
    expect(name).toBe(JOB_STATUS_EVENT[to])
  })

  it('不推进状态时只有 running 产生 job.progressed', () => {
    expect(jobEventNameFor('running', 'running')).toBe('job.progressed')
    for (const status of JOB_STATUSES.filter(item => item !== 'running')) {
      expect(jobEventNameFor(status, status), status).toBeUndefined()
    }
  })
})

describe('宿主任务状态 → 契约状态', () => {
  it('queued 由契约直接表达，不经过宿主映射', () => {
    // 宿主任务注册表没有 queued（提交即 running），事件名仍必须落在联合内。
    expect(contractStatusOf('queued')).toBe('running')
    expect(jobStreamEventName('queued')).toBe('job.queued')
    expect(isJobEventName(jobStreamEventName('queued'))).toBe(true)
  })

  it.each([
    ['completed', 'succeeded', 'job.succeeded'],
    ['failed', 'failed', 'job.failed'],
    ['killed', 'cancelled', 'job.cancelled'],
    ['running', 'running', 'job.progressed'],
    // 取消仍在收尾：对外仍是 running，不发终态事件。
    ['stopping', 'running', 'job.progressed'],
    ['unknown', 'running', 'job.progressed'],
  ])('宿主状态 %s -> %s / %s', (host, expected, event) => {
    const status = contractStatusOf(host)
    expect(status).toBe(expected)
    expect(isJobStatus(status)).toBe(true)
    expect(jobStreamEventName(status)).toBe(event)
    expect(isJobEventName(jobStreamEventName(status))).toBe(true)
  })
})
