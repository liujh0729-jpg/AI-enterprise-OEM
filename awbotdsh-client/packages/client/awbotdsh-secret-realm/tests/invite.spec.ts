import { describe, expect, it } from 'vitest'
import { decodeInvite, encodeInvite, endpointOf, isPublicEndpoint, realmIdOf, type InvitePayload } from '../src/net/invite.ts'

const payload: InvitePayload = {
  v: 1,
  realmId: realmIdOf('a'.repeat(40)),
  peerId: 'a'.repeat(40),
  name: '未名洞府',
  endpoint: 'http://[2001:db8::1]:17630',
  ticket: 'ticket-value',
  expiresAt: 2000000000000,
}

describe('邀请码', () => {
  it('编码后可以解码', () => {
    expect(decodeInvite(encodeInvite(payload))).toEqual(payload)
  })

  it('非法文本返回 null', () => {
    expect(decodeInvite('not-base64url!')).toBeNull()
    expect(decodeInvite('')).toBeNull()
  })

  it('从世界状态取 baseUrl 或 ipv6 + port', () => {
    expect(endpointOf({ baseUrl: 'http://[2001:db8::1]:17630/' })).toBe('http://[2001:db8::1]:17630')
    expect(endpointOf({ ipv6: '2001:db8::2', port: 17630 })).toBe('http://[2001:db8::2]:17630')
  })

  it('拒绝本机与私网地址', () => {
    expect(isPublicEndpoint('http://127.0.0.1:17630')).toBe(false)
    expect(isPublicEndpoint('http://192.168.1.5:17630')).toBe(false)
    expect(isPublicEndpoint('http://[::1]:17630')).toBe(false)
    expect(isPublicEndpoint('http://[2001:db8::1]:17630')).toBe(true)
  })
})
