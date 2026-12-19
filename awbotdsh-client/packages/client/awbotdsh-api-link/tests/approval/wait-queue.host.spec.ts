/**
 * Durable wait queue: first responder wins, repeats are no-ops, and pending items
 * survive a restart by reloading from the file.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createWaitQueue } from '../../src/approval/wait-queue.ts'

let dir = ''

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'awbotdsh-wait-queue-'))
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('wait queue', () => {
  it('parks an item, lists it, and resolves a waiter once answered', async () => {
    const queue = createWaitQueue({ dir })
    const item = queue.create('approval', { tool: 'write' })
    expect(queue.list().map(row => row.id)).toEqual([item.id])
    const waiting = queue.wait(item.id)
    expect(queue.answer(item.id, 'allow')).toBe(true)
    await expect(waiting).resolves.toBe('allow')
    expect(queue.list()).toEqual([])
    await queue.idle()
  })

  it('first responder wins and a repeated answer is a no-op', async () => {
    const queue = createWaitQueue({ dir })
    const item = queue.create('question', 'deploy?')
    const first = queue.wait(item.id)
    const second = queue.wait(item.id)
    expect(queue.answer(item.id, 'yes')).toBe(true)
    expect(queue.answer(item.id, 'no')).toBe(false)
    await expect(first).resolves.toBe('yes')
    await expect(second).resolves.toBe('yes')
    // An answered id keeps its first value for late waiters.
    await expect(queue.wait(item.id)).resolves.toBe('yes')
    expect(queue.answer('missing', 'x')).toBe(false)
    await queue.idle()
  })

  it('restores pending items after a restart and drops answered ones', async () => {
    const queue = createWaitQueue({ dir })
    const kept = queue.create('approval', { tool: 'bash' })
    const answered = queue.create('approval', { tool: 'write' })
    queue.answer(answered.id, 'deny')
    await queue.idle()

    const reopened = createWaitQueue({ dir })
    await reopened.reload()
    expect(reopened.list().map(row => row.id)).toEqual([kept.id])
    expect(reopened.list()[0]?.payload).toEqual({ tool: 'bash' })
    const waiting = reopened.wait(kept.id)
    reopened.answer(kept.id, 'allow')
    await expect(waiting).resolves.toBe('allow')
    await reopened.idle()
  })

  it('rejects waiting on an id it does not know', async () => {
    await expect(createWaitQueue({ dir }).wait('nope')).rejects.toThrow('等待项不存在或已结束')
  })
})
