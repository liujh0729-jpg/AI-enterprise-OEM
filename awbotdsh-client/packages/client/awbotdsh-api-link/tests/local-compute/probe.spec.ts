import { describe, expect, it } from 'vitest'
import { assertLoopbackUrl, isLoopbackHost } from '../../src/local-compute/environment/probe.js'

describe('回环地址约束', () => {
  it('只接受本机回环主机', () => {
    expect(assertLoopbackUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434')
    expect(assertLoopbackUrl('http://localhost:8188')).toBe('http://localhost:8188')
    expect(isLoopbackHost('::1')).toBe(true)
  })

  it('拒绝外网与非 http 地址', () => {
    expect(() => assertLoopbackUrl('http://example.com:8188')).toThrow()
    expect(() => assertLoopbackUrl('ftp://127.0.0.1')).toThrow()
    expect(() => assertLoopbackUrl('not a url')).toThrow()
  })
})
