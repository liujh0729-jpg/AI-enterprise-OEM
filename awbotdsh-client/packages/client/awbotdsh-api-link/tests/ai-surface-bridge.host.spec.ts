/** 往返桥：指令按 (会话, 页面种类) 投递，没有页面或超时时给出可读错误。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiSurfaceBridge, COMMAND_TIMEOUT_MS, POLL_HOLD_MS } from '../src/ai-surface/bridge.ts'

describe('AiSurfaceBridge', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('delivers a command to a polling page and resolves with its result', async () => {
    const bridge = new AiSurfaceBridge()
    const polled = bridge.poll('s1', 'demo')
    const dispatched = bridge.dispatch('s1', { op: 'observe', kind: 'demo' })
    const command = await polled
    expect(command?.request).toEqual({ op: 'observe', kind: 'demo' })
    bridge.settle('s1', 'demo', command!.id, { outcome: { ok: true } })
    await expect(dispatched).resolves.toEqual({ outcome: { ok: true } })
  })

  it('keeps sessions and kinds isolated', async () => {
    const bridge = new AiSurfaceBridge()
    void bridge.poll('s1', 'demo')
    expect(bridge.has('s1', 'demo')).toBe(true)
    expect(bridge.has('s2', 'demo')).toBe(false)
    expect(bridge.has('s1', 'other')).toBe(false)
    expect(bridge.kinds('s1')).toEqual(['demo'])
  })

  it('fails a request when no page is open', async () => {
    const bridge = new AiSurfaceBridge()
    const result = await bridge.dispatch('s1', { op: 'observe', kind: 'demo' })
    expect(result.error).toContain('no AI Agent page')
  })

  it('returns a hold timeout as an empty poll', async () => {
    const bridge = new AiSurfaceBridge()
    const polled = bridge.poll('s1', 'demo')
    await vi.advanceTimersByTimeAsync(POLL_HOLD_MS)
    await expect(polled).resolves.toBeNull()
  })

  it('times out a dispatched command the page never answers', async () => {
    const bridge = new AiSurfaceBridge()
    // 页面先挂起，工具才投递：指令进入已存在的通道。
    const polled = bridge.poll('s1', 'demo')
    const dispatched = bridge.dispatch('s1', { op: 'observe', kind: 'demo' })
    const command = await polled
    expect(command).not.toBeNull()
    // 页面取走指令后会立即挂起下一次等待；推进时钟前先让这轮微任务落地。
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS)
    await expect(dispatched).resolves.toEqual({ error: 'the page did not answer in time' })
  })

  it('withdraws a queued command when the dispatch times out, so the page never executes it late', async () => {
    const bridge = new AiSurfaceBridge()
    // 页面挂起一次后不再挂起：指令进入 pending。
    const first = bridge.poll('s1', 'demo')
    const dispatched = bridge.dispatch('s1', { op: 'act', kind: 'demo', action: { name: 'click', selector: '#x' } })
    await first
    // 页面在指令入队前已取走 waiter；重新挂起前推进时钟模拟超时。
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS)
    await expect(dispatched).resolves.toEqual({ error: 'the page did not answer in time' })
    // 页面恢复挂起：不得再拿到这条已超时的指令。
    const late = bridge.poll('s1', 'demo')
    await vi.advanceTimersByTimeAsync(POLL_HOLD_MS)
    await expect(late).resolves.toBeNull()
  })

  it('settles inflight work when the page is released', async () => {
    const bridge = new AiSurfaceBridge()
    const polled = bridge.poll('s1', 'demo')
    const dispatched = bridge.dispatch('s1', { op: 'observe', kind: 'demo' })
    await polled
    await Promise.resolve()
    bridge.release('s1', 'demo')
    await expect(dispatched).resolves.toEqual({ error: 'the page closed before answering' })
    expect(bridge.has('s1', 'demo')).toBe(false)
  })

  it('clears the poll hold timer when a command wakes the waiter', async () => {
    const bridge = new AiSurfaceBridge()
    const polled = bridge.poll('s1', 'demo')
    expect(vi.getTimerCount()).toBe(1)
    const dispatched = bridge.dispatch('s1', { op: 'observe', kind: 'demo' })
    const command = await polled
    expect(command).not.toBeNull()
    expect(vi.getTimerCount()).toBe(1)
    bridge.settle('s1', 'demo', command!.id, { outcome: { ok: true } })
    await dispatched
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects an action carrying a stale observation snapshot id', async () => {
    const bridge = new AiSurfaceBridge()
    const polled = bridge.poll('s1', 'demo')
    const observing = bridge.dispatch('s1', { op: 'observe', kind: 'demo' })
    const observedCommand = await polled
    bridge.settle('s1', 'demo', observedCommand!.id, {
      observation: { snapshotId: 'snap-1', kind: 'demo', title: 'Demo', text: '', elements: [], truncated: false },
    })
    const observed = await observing
    expect(observed.observation?.snapshotId).toBe('snap-1')
    await expect(bridge.dispatch('s1', { op: 'act', kind: 'demo', action: { name: 'click', selector: '#x' } }, undefined, 'snap-0'))
      .resolves.toEqual({ error: 'snapshot is stale; observe the page again before acting' })
  })

  it('accepts an action carrying the latest observation snapshot id', async () => {
    const bridge = new AiSurfaceBridge()
    const polled = bridge.poll('s1', 'demo')
    const observing = bridge.dispatch('s1', { op: 'observe', kind: 'demo' })
    const observedCommand = await polled
    bridge.settle('s1', 'demo', observedCommand!.id, {
      observation: { snapshotId: 'snap-1', kind: 'demo', title: 'Demo', text: '', elements: [], truncated: false },
    })
    await observing
    const nextPoll = bridge.poll('s1', 'demo')
    const acting = bridge.dispatch('s1', { op: 'act', kind: 'demo', action: { name: 'click', selector: '#x' } }, undefined, 'snap-1')
    const actCommand = await nextPoll
    expect(actCommand).not.toBeNull()
    bridge.settle('s1', 'demo', actCommand!.id, { outcome: { ok: true } })
    await expect(acting).resolves.toEqual({ outcome: { ok: true } })
  })

  it('honours cancellation', async () => {
    const bridge = new AiSurfaceBridge()
    void bridge.poll('s1', 'demo')
    const controller = new AbortController()
    const dispatched = bridge.dispatch('s1', { op: 'observe', kind: 'demo' }, controller.signal)
    controller.abort()
    await expect(dispatched).resolves.toEqual({ error: 'the request was cancelled' })
  })
})
