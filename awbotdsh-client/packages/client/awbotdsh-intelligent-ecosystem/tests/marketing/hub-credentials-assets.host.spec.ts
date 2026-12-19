import { describe, expect, it } from 'vitest'
import { credentialHealth, credentialSummary } from '../../src/awb-marketing/hub/hub-credentials.ts'
import { kindOf, safeFileName, sha256Of } from '../../src/awb-marketing/hub/hub-assets.ts'
import type { HubCredential } from '../../src/awb-marketing/hub/hub-store.ts'

const base: HubCredential = {
  id: 1, platform: 'douyin', accountId: 3, accessToken: 'secret-access', refreshToken: 'secret-refresh',
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(), refreshExpiresAt: '', scope: 'user.video.list.info',
  status: 'ACTIVE', updatedAt: new Date().toISOString(),
}

describe('hub credentials and assets', () => {
  it('never exposes tokens in the summary', () => {
    const summary = credentialSummary(base)
    expect(JSON.stringify(summary)).not.toContain('secret-access')
    expect(JSON.stringify(summary)).not.toContain('secret-refresh')
    expect(summary).toMatchObject({ platform: 'douyin', accountId: 3, hasAccess: true, hasRefresh: true, status: 'ACTIVE' })
  })

  it('classifies credentials by expiry and status', () => {
    const now = Date.now()
    const rows: HubCredential[] = [
      { ...base, id: 1, expiresAt: new Date(now + 86_400_000).toISOString() },
      { ...base, id: 2, expiresAt: new Date(now + 10 * 60_000).toISOString() },
      { ...base, id: 3, expiresAt: new Date(now - 1000).toISOString() },
      { ...base, id: 4, status: 'REVOKED' },
    ]
    expect(credentialHealth(rows, now)).toEqual({ total: 4, active: 1, expiring: 1, expired: 1, revoked: 1 })
  })

  it('dedupes assets by sha256 and keeps file names safe', () => {
    const bytes = new TextEncoder().encode('hello')
    expect(sha256Of(bytes)).toBe(sha256Of(bytes))
    expect(safeFileName('a/b:c*.mp4')).toBe('a-b-c-.mp4')
    expect(kindOf('video/mp4')).toBe('VIDEO')
    expect(kindOf('image/png')).toBe('IMAGE')
    expect(kindOf('application/json')).toBe('TEXT')
  })
})
