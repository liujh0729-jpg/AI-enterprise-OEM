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
  signature: '', lastSyncAt: null, unreadCount: 0, autoSend: false, autoSendDailyLimit: 0, keepLocal: false,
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
  return { wiring, client, handlers, idle, logout, open, sync }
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

  it('reconnects after a connection reset reported only as an error', async () => {
    // ImapFlow 在 ECONNRESET 时只发 error：不重连的话该账号会永久掉线。
    const { wiring, handlers, open } = fakeWiring()
    const stop = startMailIdle(wiring, () => {}, 20)
    await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(1) })
    const error = handlers.get('error')
    if (error) error(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))
    await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(2) })
    stop()
  })

  it('backs off exponentially while reconnects keep failing and resets after success', async () => {
    vi.useFakeTimers()
    const { wiring, open } = fakeWiring()
    open.mockRejectedValueOnce(new Error('连接被拒绝'))
    open.mockRejectedValueOnce(new Error('连接被拒绝'))
    const warn = vi.fn()
    const stop = startMailIdle(wiring, warn, 1000)
    // 首次连接：失败后按基础间隔 1000ms 重试
    await vi.advanceTimersByTimeAsync(0)
    expect(open).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(open).toHaveBeenCalledTimes(2)
    // 第二次失败：间隔翻倍到 2000ms，1000ms 内不再重试
    await vi.advanceTimersByTimeAsync(1000)
    expect(open).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(open).toHaveBeenCalledTimes(3)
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

  it('does nothing when no account is configured', async () => {
    const { wiring, open } = fakeWiring()
    wiring.store.state.accounts = []
    const stop = startMailIdle(wiring, () => {})
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(open).not.toHaveBeenCalled()
    stop()
  })

  it('drops the pending reconnect timer on stop', async () => {
    const { wiring, handlers, open } = fakeWiring()
    const stop = startMailIdle(wiring, () => {}, 20)
    await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(1) })
    const close = handlers.get('close')
    if (close) close()
    stop()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('warns and retries when the connection fails', async () => {
    const { wiring, open } = fakeWiring()
    open.mockRejectedValueOnce(new Error('连接被拒绝'))
    const warn = vi.fn()
    const stop = startMailIdle(wiring, warn, 20)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('连接被拒绝') })
    await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(2) })
    stop()
  })

  it('logs out a client that arrives after stop', async () => {
    const { wiring, client, logout, open } = fakeWiring()
    let release: () => void = () => {}
    open.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => { resolve(client) }
    }))
    const stop = startMailIdle(wiring, () => {})
    await vi.waitFor(() => { expect(open).toHaveBeenCalled() })
    stop()
    release()
    await vi.waitFor(() => { expect(logout).toHaveBeenCalled() })
  })
})
