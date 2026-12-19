import { describe, expect, it } from 'vitest'
import { BLOCK_BACKOFF_FACTOR, HostThrottle, MAX_DELAY_MS, hostOf, retryDelay, shouldRetry } from '../src/browser/throttle.ts'

describe('host throttle', () => {
  it('seeds a host at the start delay and learns from latency', () => {
    const throttle = new HostThrottle({ startDelayMs: 500, maxDelayMs: 10_000, targetConcurrency: 1 })
    expect(throttle.delayFor('example.com')).toBe(500)
    const slow = throttle.record('example.com', 4_000, true)
    expect(slow).toBeGreaterThan(500)
    expect(throttle.delayFor('example.com')).toBe(slow)
    expect(throttle.delayFor('other.example')).toBe(500)
  })

  it('doubles on failure and never speeds a blocked host up', () => {
    const throttle = new HostThrottle({ startDelayMs: 1_000, maxDelayMs: 60_000, targetConcurrency: 1 })
    const first = throttle.record('blocked.example', 10, false)
    expect(first).toBe(1_000 * BLOCK_BACKOFF_FACTOR)
    const second = throttle.record('blocked.example', 10, false)
    expect(second).toBe(2_000 * BLOCK_BACKOFF_FACTOR)
  })

  it('caps at the configured maximum and resets', () => {
    const throttle = new HostThrottle({ startDelayMs: 30_000, maxDelayMs: 32_000, targetConcurrency: 1 })
    expect(throttle.record('slow.example', 60_000, false)).toBe(32_000)
    throttle.reset()
    expect(throttle.delayFor('slow.example')).toBe(30_000)
  })

  it('names only http(s) hosts', () => {
    expect(hostOf('https://Example.COM/path')).toBe('example.com')
    expect(hostOf('about:blank')).toBe('')
    expect(hostOf('not a url')).toBe('')
  })

  it('bounds retries and backs off exponentially', () => {
    expect(shouldRetry(0, 3)).toBe(true)
    expect(shouldRetry(2, 3)).toBe(false)
    expect(shouldRetry(0, 0)).toBe(false)
    expect(retryDelay(0, 500)).toBe(500)
    expect(retryDelay(1, 500)).toBe(1_000)
    expect(retryDelay(20, 500)).toBe(MAX_DELAY_MS)
  })
})
