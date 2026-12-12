import { describe, expect, it } from 'vitest'
import { P2PError } from '../src/bigdata/errors.ts'
import { ipv6GateError, type Ipv6GateLike } from '../src/p2p/ipv6-gate.ts'

function gate(ready: boolean): Ipv6GateLike {
  return {
    ready,
    reason: ready ? 'ready' : 'no-global-address',
    message: { zh: '共享数据业务要求先开通 IPv6。', en: 'Shared data requires IPv6.' },
    steps: [],
    checkedAt: '2026-12-03T00:00:00.000Z',
    preferredAddress: ready ? '2409:8a6c::1' : null,
  }
}

describe('bigdata IPv6 gate', () => {
  it('lets the business proceed when the gate is ready or the link service is absent', () => {
    expect(ipv6GateError(null)).toBeNull()
    expect(ipv6GateError(gate(true))).toBeNull()
  })

  it('returns P2P_IPV6_REQUIRED only when neither IPv4 nor IPv6 is usable', () => {
    const error = ipv6GateError(gate(false), false)
    expect(error).toBeInstanceOf(P2PError)
    expect(error?.code).toBe('P2P_IPV6_REQUIRED')
    expect(error?.message).toContain('IPv6')
    expect(error?.guidance('zh')).toContain('开通 IPv6')
    expect(error?.retryable).toBe(false)
  })

  it('proceeds on a dual-stack host when IPv4 is available', () => {
    // 双栈：IPv6 未就绪但有 IPv4 时不阻断
    expect(ipv6GateError(gate(false), true)).toBeNull()
  })
})
