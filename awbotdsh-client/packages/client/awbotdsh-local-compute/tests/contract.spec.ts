import { describe, expect, it } from 'vitest'
import { DEFAULT_TIMING, leaseIntervalMs, resolveTiming } from '../src/session/contract.js'

describe('任务时序契约（移植自参考实现）', () => {
  it('默认值与参考实现一致', () => {
    expect(DEFAULT_TIMING).toMatchObject({
      heartbeatSecs: 15, offlineSecs: 90, leaseHeartbeatSecs: 30, initialLeaseSecs: 900,
      renewAheadSecs: 180, renewalLeaseSecs: 900, graceSecs: 120, executionTimeoutSecs: 1800,
      reportGraceSecs: 300, rpcSecs: 20,
    })
  })

  it('平台覆盖只接受正数，其余回落默认', () => {
    const timing = resolveTiming({ heartbeatSecs: 5, executionTimeoutSecs: -1, rpcSecs: 'abc' })
    expect(timing.heartbeatSecs).toBe(5)
    expect(timing.executionTimeoutSecs).toBe(DEFAULT_TIMING.executionTimeoutSecs)
    expect(timing.rpcSecs).toBe(DEFAULT_TIMING.rpcSecs)
  })

  it('契约对象不可被调用方改写', () => {
    expect(() => { (DEFAULT_TIMING as { heartbeatSecs: number }).heartbeatSecs = 1 }).toThrow()
  })

  it('租约续期间隔至少 1 秒', () => {
    expect(leaseIntervalMs({ ...DEFAULT_TIMING, leaseHeartbeatSecs: 0 })).toBe(1_000)
    expect(leaseIntervalMs(DEFAULT_TIMING)).toBe(30_000)
  })
})
