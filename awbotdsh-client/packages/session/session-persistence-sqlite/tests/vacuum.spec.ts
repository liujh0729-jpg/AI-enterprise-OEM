/** Compaction worker settlement: constructor failure, error event, and timeout. @module */
import { expect, it, vi } from 'vitest'
import { SqlFiles } from '../src/sql.ts'
import { vacuumStorage } from '../src/vacuum.ts'

const workerHooks = vi.hoisted(() => {
  const termination = Promise.withResolvers<number>()
  termination.resolve(1)
  return {
    mode: 'construct-throws' as 'construct-throws' | 'never-settles' | 'non-error-failure',
    terminated: 0,
    /** Settles `terminate()`; tests replace it to observe a still-terminating worker. */
    termination,
  }
})

vi.mock('node:worker_threads', () => ({
  Worker: class {
    constructor() {
      if (workerHooks.mode === 'construct-throws') throw new Error('worker entry rejected')
    }

    once(eventName: string, listener: (...args: unknown[]) => void): this {
      if (workerHooks.mode === 'non-error-failure' && eventName === 'error') {
        queueMicrotask(() => { listener('string-failure') })
      }
      return this
    }

    terminate(): Promise<number> {
      workerHooks.terminated += 1
      return workerHooks.termination.promise
    }
  },
}))

it('reports a worker that cannot be constructed as a structured compaction failure', async () => {
  workerHooks.mode = 'construct-throws'
  await expect(vacuumStorage('unused.sqlite', new SqlFiles())).rejects.toMatchObject({
    name: 'HarnessError', code: 'SESSION_STORAGE_COMPACTION_FAILED',
    cause: new Error('worker entry rejected'),
  })
})

it('normalizes a non-Error worker error event', async () => {
  workerHooks.mode = 'non-error-failure'
  await expect(vacuumStorage('unused.sqlite', new SqlFiles())).rejects.toMatchObject({
    name: 'HarnessError', code: 'SESSION_STORAGE_COMPACTION_FAILED',
    cause: new Error('string-failure'),
  })
})

it('terminates and rejects a worker that never settles only after termination completes', async () => {
  vi.useFakeTimers()
  try {
    workerHooks.mode = 'never-settles'
    workerHooks.terminated = 0
    workerHooks.termination = Promise.withResolvers<number>()
    const pending = vacuumStorage('unused.sqlite', new SqlFiles())
    let settled = false
    void pending.then(() => { settled = true }, () => { settled = true })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(workerHooks.terminated).toBe(1)
    // The worker may still hold the database file until termination resolves.
    expect(settled).toBe(false)

    workerHooks.termination.resolve(1)
    await expect(pending).rejects.toMatchObject({
      name: 'HarnessError', code: 'SESSION_STORAGE_COMPACTION_FAILED',
      cause: new Error('compaction worker did not finish within 120000ms'),
    })
  } finally {
    vi.useRealTimers()
  }
})

it('honors a caller-supplied compaction timeout', async () => {
  vi.useFakeTimers()
  try {
    workerHooks.mode = 'never-settles'
    workerHooks.termination = Promise.withResolvers<number>()
    workerHooks.termination.resolve(1)
    const pending = vacuumStorage('unused.sqlite', new SqlFiles(), 30_000)
    const assertion = expect(pending).rejects.toMatchObject({
      name: 'HarnessError', code: 'SESSION_STORAGE_COMPACTION_FAILED',
      cause: new Error('compaction worker did not finish within 30000ms'),
    })
    await vi.advanceTimersByTimeAsync(30_000)
    await assertion
  } finally {
    vi.useRealTimers()
  }
})
