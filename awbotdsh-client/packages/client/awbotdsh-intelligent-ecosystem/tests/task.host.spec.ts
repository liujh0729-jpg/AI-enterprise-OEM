import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { runTask } from '../src/task.ts'

function contextWithJobs (jobs?: unknown): Context {
  const ctx = new Context()
  if (jobs !== undefined) ctx.provide('jobs', jobs as never)
  return ctx
}

describe('runTask', () => {
  it('runs synchronously when no jobs service is available', async () => {
    const ctx = contextWithJobs()
    const result = await runTask(ctx, {
      kind: 'insight.test',
      label: 'test',
      owner: 'session-1',
      run: async () => 42,
      settle: () => ({ status: 'completed' }),
    })
    expect(result.mode).toBe('sync')
    expect(result.result).toBe(42)
  })

  it('runs synchronously when there is no owner session', async () => {
    const start = vi.fn()
    const ctx = contextWithJobs({ start })
    const result = await runTask(ctx, {
      kind: 'insight.test',
      label: 'test',
      run: async () => 'done',
      settle: () => ({ status: 'completed' }),
    })
    expect(result.mode).toBe('sync')
    expect(result.result).toBe('done')
    expect(start).not.toHaveBeenCalled()
  })

  it('submits to jobs when available with an owner', async () => {
    const captured: Array<{ kind: string; owner: string }> = []
    const ctx = contextWithJobs({ start: (spec: { kind: string; owner: string }) => { captured.push(spec); return 'job-1' } })
    const result = await runTask(ctx, {
      kind: 'insight.test',
      label: 'test',
      owner: 'session-1',
      run: async () => 7,
      settle: value => ({ status: 'completed', result: String(value) }),
    })
    expect(result.mode).toBe('job')
    expect(result.jobId).toBe('job-1')
    expect(captured).toHaveLength(1)
    expect(captured[0]!.kind).toBe('insight.test')
    expect(captured[0]!.owner).toBe('session-1')
  })

  it('falls back to synchronous when jobs.start throws', async () => {
    const ctx = contextWithJobs({ start: () => { throw new Error('no controller') } })
    const result = await runTask(ctx, {
      kind: 'insight.test',
      label: 'test',
      owner: 'session-1',
      run: async () => 'fallback',
      settle: () => ({ status: 'completed' }),
    })
    expect(result.mode).toBe('sync')
    expect(result.result).toBe('fallback')
  })
})
