import { afterEach, describe, expect, it, vi } from 'vitest'
import { ControlLease } from '../src/control-lease.ts'

function lease(onRequest = vi.fn(), onExpired = vi.fn()): ControlLease {
  return new ControlLease('connection-1', 'ticket-1', onRequest, onExpired)
}

describe('ControlLease', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps exactly one interval when start is called twice', () => {
    vi.useFakeTimers()
    const control = lease()
    control.start()
    control.start()
    expect(vi.getTimerCount()).toBe(1)
    control.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stays stopped: start after stop does not arm a new interval', () => {
    vi.useFakeTimers()
    const control = lease()
    control.start()
    control.stop()
    control.start()
    expect(vi.getTimerCount()).toBe(0)
    expect(control.valid()).toBe(false)
  })
})
