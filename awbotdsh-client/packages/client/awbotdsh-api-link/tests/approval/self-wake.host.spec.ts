/**
 * Self-wake records: due/complete with a fake clock, restart durability, and cancel.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSelfWakeStore } from '../../src/self-wake.ts'

let dir = ''
let clock = new Date('2026-12-19T00:00:00Z')
const now = () => clock

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'awbotdsh-self-wake-'))
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('self-wake store', () => {
  it('a sleep is due only after its fire time passes', async () => {
    clock = new Date('2026-12-19T00:00:00Z')
    const store = createSelfWakeStore({ path: join(dir, 'a.json'), now })
    const wake = store.sleepFor(60)
    expect(wake.kind).toBe('timer')
    expect(store.due(clock)).toEqual([])
    clock = new Date('2026-12-19T00:01:00Z')
    expect(store.due(clock).map(record => record.id)).toEqual([wake.id])
    // Once due it stays listed until fired or cancelled.
    expect(store.due(clock).map(record => record.id)).toEqual([wake.id])
    expect(store.list()[0]?.state).toBe('due')
    await store.idle()
  })

  it('a new sleep replaces an earlier pending timer', async () => {
    const store = createSelfWakeStore({ path: join(dir, 'b.json'), now })
    const first = store.sleepFor(10)
    const second = store.sleepUntil(new Date('2026-12-20T09:00:00Z'))
    expect(store.list().map(record => record.id)).toEqual([second.id])
    expect(store.cancel(first.id)).toBe(false)
    expect(store.cancel(second.id)).toBe(true)
    expect(store.list()).toEqual([])
    await store.idle()
  })

  it('wake_on a job becomes due when that job completes', async () => {
    const store = createSelfWakeStore({ path: join(dir, 'c.json'), now })
    const wake = store.wakeOn('job-7')
    expect(store.due(clock)).toEqual([])
    expect(store.complete('job-9')).toEqual([])
    expect(store.complete('job-7').map(record => record.id)).toEqual([wake.id])
    expect(store.due(clock).map(record => record.id)).toEqual([wake.id])
    await store.idle()
  })

  it('persists records and restores them after a restart', async () => {
    const path = join(dir, 'd.json')
    clock = new Date('2026-12-19T00:00:00Z')
    const store = createSelfWakeStore({ path, now })
    const wake = store.sleepUntil(new Date('2026-12-19T01:00:00Z'))
    await store.idle()
    const saved = JSON.parse(await readFile(path, 'utf8')) as { wakes: Array<{ id: string }> }
    expect(saved.wakes.map(row => row.id)).toEqual([wake.id])

    const reopened = createSelfWakeStore({ path, now })
    clock = new Date('2026-12-19T02:00:00Z')
    expect(reopened.due(clock).map(record => record.id)).toEqual([wake.id])
    await reopened.idle()
  })

  it('rejects an invalid sleep', () => {
    const store = createSelfWakeStore({ path: join(dir, 'e.json'), now })
    expect(() => store.sleepFor(0)).toThrow('正数秒')
    expect(() => store.sleepUntil(new Date('nope'))).toThrow('有效时间')
    expect(() => store.wakeOn(' ')).toThrow('作业编号')
  })
})
