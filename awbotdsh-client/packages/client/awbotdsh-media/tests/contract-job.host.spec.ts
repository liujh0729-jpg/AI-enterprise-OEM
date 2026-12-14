/**
 * Job 状态机与 ToolResult 形状的最小契约测试：只验证合法/非法迁移、终态判定与结果裁剪。
 */
import { describe, expect, it } from 'vitest'
import {
  IllegalJobTransitionError,
  JOB_STATUSES,
  JOB_TRANSITIONS,
  assertTransition,
  canTransition,
  isEventName,
  isJobEventName,
  isTerminalStatus,
  jobEventNameFor,
} from '../src/contract/job.js'
import { isToolResult } from '../src/contract/model.js'

describe('job state machine', () => {
  it('allows only the documented transitions', () => {
    const allowed = new Set([
      'queued>running',
      'queued>cancelled',
      'running>succeeded',
      'running>failed',
      'running>cancelled',
    ])
    for (const from of JOB_STATUSES) {
      for (const to of JOB_STATUSES) {
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(allowed.has(`${from}>${to}`))
      }
    }
    expect(JOB_TRANSITIONS.queued).toEqual(['running', 'cancelled'])
  })

  it('rejects illegal transitions explicitly', () => {
    expect(canTransition('queued', 'succeeded')).toBe(false)
    expect(canTransition('queued', 'queued')).toBe(false)
    expect(canTransition('succeeded', 'running')).toBe(false)
    expect(canTransition('failed', 'queued')).toBe(false)
    expect(() =>{  assertTransition('succeeded', 'running') }).toThrow(IllegalJobTransitionError)
    expect(() =>{  assertTransition('running', 'succeeded') }).not.toThrow()
  })

  it('treats terminal statuses as final', () => {
    expect(isTerminalStatus('succeeded')).toBe(true)
    expect(isTerminalStatus('failed')).toBe(true)
    expect(isTerminalStatus('cancelled')).toBe(true)
    expect(isTerminalStatus('queued')).toBe(false)
    expect(isTerminalStatus('running')).toBe(false)
    for (const from of JOB_STATUSES.filter(isTerminalStatus)) {
      expect(JOB_TRANSITIONS[from]).toEqual([])
    }
  })

  it('maps transitions and statuses to past-tense event names', () => {
    expect(jobEventNameFor('queued', 'running')).toBe('job.started')
    expect(jobEventNameFor('running', 'failed')).toBe('job.failed')
    expect(jobEventNameFor('running', 'running')).toBe('job.progressed')
    expect(jobEventNameFor('queued', 'queued')).toBeUndefined()
    expect(isJobEventName('job.succeeded')).toBe(true)
    expect(isEventName('artifact.bound')).toBe(true)
    expect(isEventName('job')).toBe(false)
    expect(isEventName('job.Succeeded')).toBe(false)
  })
})

describe('tool result shape', () => {
  const valid = {
    artifactIds: ['artifact-1'],
    warnings: [],
    resolvedModel: { provider: 'host', model: 'image-1' },
  }

  it('accepts a minimal result without a taskId', () => {
    expect(isToolResult(valid)).toBe(true)
    expect(isToolResult({ ...valid, taskId: 'job-1' })).toBe(true)
  })

  it('rejects missing fields and non-ID payloads', () => {
    expect(isToolResult({ ...valid, artifactIds: undefined })).toBe(false)
    expect(isToolResult({ ...valid, warnings: undefined })).toBe(false)
    expect(isToolResult({ ...valid, resolvedModel: undefined })).toBe(false)
    expect(isToolResult({ ...valid, resolvedModel: { provider: 'host' } })).toBe(false)
    expect(isToolResult({ ...valid, artifactIds: [{ id: 'artifact-1' }] })).toBe(false)
    expect(isToolResult(null)).toBe(false)
  })

  it('rejects leaks of settings, catalogs and internal paths', () => {
    expect(isToolResult({ ...valid, settings: {} })).toBe(false)
    expect(isToolResult({ ...valid, catalog: [] })).toBe(false)
    expect(isToolResult({ ...valid, projectDir: 'C:/projects/p1' })).toBe(false)
    expect(isToolResult({ ...valid, adapter: { run: () => undefined } })).toBe(false)
  })
})
