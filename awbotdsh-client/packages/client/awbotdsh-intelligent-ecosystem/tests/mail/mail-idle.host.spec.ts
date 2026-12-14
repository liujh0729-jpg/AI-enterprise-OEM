import { afterEach, describe, expect, it, vi } from 'vitest'
import { startMailIdle, type MailWiring } from '../../src/mail/mail-wiring.ts'
import type { ImapClientLike } from '../../src/mail/mail-net.ts'
import { fetchStream } from './fetch-stream.ts'
import type { MailAccount } from '../../src/mail/mail-state.ts'

afterEach(() => { vi.useRealTimers() })

const account: MailAccount = {
  id: 'a1', name: '工作邮箱', email: 'me@corp.test', protocol: 'IMAP', encryption: 'SSL',
  imapHost: 'imap.corp.test', imapPort: 993, smtpHost: null, smtpPort: null, enabled: true, status: 'active',
  hasIncomingSecret: false, hasOutgoingSecret: false, lastErrorCode: null, lastErrorText: null,
  signature: '', lastSyncAt: null, unreadCount: 0, autoSend: false, autoSendDailyLimit: 0,
  autoSentDay: '', autoSentCount: 0, createdAt: '2026-12-01T00:00:00.000Z',
}

function fakeWiring() {
  const handlers = new Map<string, (value?: unknown) => void>()
  const idle = vi.fn(async () => undefined)
  const logout = vi.fn(async () => undefined)
  const client: ImapClientLike = {
    connect: vi.fn(async () => undefined),
    mailboxOpen: vi.fn(async () => undefined),
    search: vi.fn(async () => []),
    fetch: () => fetchStream([]),
    messageFlags: vi.fn(async () => undefined),
    logout,
    on: (event, handler) => { handlers.set(event, handler) },
    idle,
  }
  const open = vi.fn(async () => client)
  const sync = vi.fn(async () => ({ received: 0, drafted: 0, failed: 0 }))
  const wiring = {
    store: {
      account: (id: string) => (id === 'a1' ? account : undefined),
      state: { accounts: [account] },
    },
    engine: { sync },
    channels: { secret: async () => 'pw', imap: open },
    libs: {},
    secrets: {},
  } as unknown as MailWiring
  return { wiring, handlers, idle, logout, open, sync }
}

describe('startMailIdle', () => {
  it('syncs on new mail and stops cleanly', async () => {
    const { wiring, handlers, idle, logout, sync } = fakeWiring()
    const stop = startMailIdle(wiring, () => {})
    await vi.waitFor(() => { expect(idle).toHaveBeenCalled() })
    const exists = handlers.get('exists')
    if (exists) exists()
    await vi.waitFor(() => { expect(sync).toHaveBeenCalledWith('a1') })
    stop()
    expect(logout).toHaveBeenCalled()
  })

  it('reconnects after the server closes the connection', async () => {
    const { wiring, handlers, open } = fakeWiring()
    const stop = startMailIdle(wiring, () => {}, 50)
    await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(1) })
    const close = handlers.get('close')
    if (close) close()
    await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(2) })
    stop()
  })

  it('skips POP3 and disabled accounts', async () => {
    const { wiring, open } = fakeWiring()
    const pop = { ...account, id: 'p1', protocol: 'POP3' as const }
    const off = { ...account, id: 'o1', enabled: false }
    wiring.store.state.accounts = [pop, off]
    const stop = startMailIdle(wiring, () => {})
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(open).not.toHaveBeenCalled()
    stop()
  })
})
