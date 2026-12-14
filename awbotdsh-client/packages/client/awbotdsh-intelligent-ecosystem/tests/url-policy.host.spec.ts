import { describe, expect, it } from 'vitest'
import { assertFetchableUrl, fetchUrlIssue } from '../src/shared/url-policy.ts'

describe('public URL policy', () => {
  it('accepts public http(s) pages and rejects credentials in the URL', () => {
    expect(fetchUrlIssue('https://example.com/a')).toBeNull()
    expect(fetchUrlIssue('http://example.com')).toBeNull()
    expect(fetchUrlIssue('https://user:pass@example.com')).toContain('账号密码')
  })

  it('rejects loopback, private, link-local, internal names and non-http(s)', () => {
    for (const url of [
      'http://127.0.0.1/x',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data',
      'http://localhost/',
      'http://service.internal/',
      'ftp://example.com/file',
    ]) {
      expect(fetchUrlIssue(url), url).not.toBeNull()
    }
  })

  it('asserts with an actionable error', () => {
    expect(() => assertFetchableUrl('http://127.0.0.1/')).toThrow('拒绝抓取')
    expect(assertFetchableUrl(' https://example.com ')).toBe('https://example.com')
  })
})
