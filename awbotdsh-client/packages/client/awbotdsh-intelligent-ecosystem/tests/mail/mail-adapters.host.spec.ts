import { describe, expect, it, vi } from 'vitest'
import { imapClient, messageParser, pop3Lines, smtpTransport, streamLines, type TcpSocket } from '../../src/mail/mail-adapters.ts'
import { MAIL_PORTS, type ImapClientLike, type ParsedMessage, type SmtpTransportLike } from '../../src/mail/mail-net.ts'
import { type MailAccount } from '../../src/mail/mail-state.ts'
import { fetchStream } from './fetch-stream.ts'

const idleClient = (): ImapClientLike => ({
  connect: async () => undefined,
  mailboxOpen: async () => undefined,
  search: async () => [],
  fetch: () => fetchStream([]),
  messageFlags: async () => undefined,
  logout: async () => undefined,
})

const account = (patch: Partial<MailAccount> = {}): MailAccount => ({
  id: 'a1',
  name: '工作邮箱',
  email: 'me@corp.test',
  protocol: 'IMAP',
  encryption: 'SSL',
  imapHost: 'imap.corp.test',
  imapPort: 993,
  smtpHost: 'smtp.corp.test',
  smtpPort: 465,
  enabled: true,
  status: 'active',
  hasIncomingSecret: true,
  hasOutgoingSecret: true,
  lastErrorCode: null,
  lastErrorText: null,
  signature: '',
  lastSyncAt: null,
  unreadCount: 0,
  autoSend: false,
  autoSendDailyLimit: 0,
  keepLocal: false,
  autoSentDay: '',
  autoSentCount: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...patch,
})

describe('imapClient', () => {
  it('passes the TLS choice and credentials and connects before use', async () => {
    const connect = vi.fn(async () => undefined)
    const construct = vi.fn((): ImapClientLike => ({ ...idleClient(), connect }))
    await imapClient(construct, account(), 'pw')
    expect(construct).toHaveBeenCalledWith({ host: 'imap.corp.test', port: 993, secure: true, auth: { user: 'me@corp.test', pass: 'pw' } })
    // 少了这一步，ImapFlow 的每个命令都会抛 Connection not available。
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('uses the plaintext IMAP port when the account is not SSL', async () => {
    const construct = vi.fn((): ImapClientLike => ({
      ...idleClient(),
    }))
    await imapClient(construct, account({ encryption: 'STARTTLS', imapPort: null }), 'pw')
    expect(construct).toHaveBeenCalledWith(expect.objectContaining({ port: MAIL_PORTS.imapTls, secure: false }))
  })

  it('uses the POP3 ports when the protocol says so', async () => {
    const construct = vi.fn((): ImapClientLike => ({
      ...idleClient(),
    }))
    await imapClient(construct, account({ protocol: 'POP3', imapPort: null }), 'pw')
    expect(construct).toHaveBeenCalledWith(expect.objectContaining({ port: MAIL_PORTS.pop3Ssl }))
    await imapClient(construct, account({ protocol: 'POP3', encryption: 'NONE', imapPort: null }), 'pw')
    expect(construct).toHaveBeenLastCalledWith(expect.objectContaining({ port: MAIL_PORTS.pop3Tls }))
  })

  it('refuses an account without a receive host', async () => {
    const noHost = { ...account(), imapHost: null }
    await expect(imapClient(vi.fn(), noHost, 'pw')).rejects.toThrow('该账号没有配置收信服务器')
  })

  it('keeps a reset connection error from escaping as an uncaught exception', async () => {
    // ImapFlow 是 EventEmitter：connect 期间 socket 被重置（ECONNRESET），没有 error 监听时会直接抛出。
    const handlers: Array<(value?: unknown) => void> = []
    const construct = vi.fn((): ImapClientLike => ({
      ...idleClient(),
      on: (event: 'exists' | 'close' | 'error', handler: (value?: unknown) => void) => {
        if (event === 'error') handlers.push(handler)
      },
      connect: async () => {
        const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
        for (const handler of handlers) handler(reset)
      },
    }))
    expect(handlers).toEqual([])
    await expect(imapClient(construct, account(), 'pw')).resolves.toBeDefined()
    expect(handlers).toHaveLength(1)
  })
})

describe('smtpTransport', () => {
  const transport = (): SmtpTransportLike => ({ sendMail: async () => ({}), verify: async () => undefined })

  it('builds a TLS transport with the stored port', () => {
    const construct = vi.fn(transport)
    smtpTransport(construct, account(), 'pw')
    expect(construct).toHaveBeenCalledWith({
      host: 'smtp.corp.test', port: 465, secure: true, auth: { user: 'me@corp.test', pass: 'pw' },
    })
  })

  it('marks a plaintext account with ignoreTLS and the fallback port', () => {
    const construct = vi.fn(transport)
    smtpTransport(construct, account({ smtpPort: null }), 'pw')
    expect(construct).toHaveBeenLastCalledWith(expect.objectContaining({ port: MAIL_PORTS.smtpSsl, secure: true }))
    smtpTransport(construct, account({ encryption: 'STARTTLS', smtpPort: null }), 'pw')
    expect(construct).toHaveBeenLastCalledWith(expect.objectContaining({ port: MAIL_PORTS.smtpTls, secure: false }))
    smtpTransport(construct, account({ encryption: 'NONE', smtpPort: null }), 'pw')
    expect(construct).toHaveBeenCalledWith(expect.objectContaining({ port: MAIL_PORTS.smtpTls, ignoreTLS: true }))
  })

  it('refuses an account without a send host', () => {
    expect(() => smtpTransport(vi.fn(), { ...account(), smtpHost: null }, 'pw')).toThrow('该账号没有配置发信服务器')
  })
})

describe('pop3Lines', () => {
  it('keeps SNI for a TLS session and drops it for plaintext', () => {
    const connect = vi.fn((): TcpSocket => ({ on: () => undefined, write: () => undefined, end: () => undefined }))
    pop3Lines(connect, account({ protocol: 'POP3', imapHost: 'pop.corp.test', imapPort: 995 }))
    expect(connect).toHaveBeenCalledWith({ host: 'pop.corp.test', port: 995, servername: 'pop.corp.test' })
    pop3Lines(connect, account({ protocol: 'POP3', encryption: 'NONE', imapHost: 'pop.corp.test', imapPort: 110 }))
    expect(connect).toHaveBeenLastCalledWith({ host: 'pop.corp.test', port: 110 })
  })
})

describe('messageParser', () => {
  it('answers an empty body without calling the parser', async () => {
    const inner = vi.fn(async (): Promise<ParsedMessage> => ({ subject: '标题' }))
    expect(await messageParser(inner)(new Uint8Array())).toEqual({ subject: '', from: null })
    expect(inner).not.toHaveBeenCalled()
    expect(await messageParser(inner)(new TextEncoder().encode('raw'))).toEqual({ subject: '标题' })
  })
})

describe('streamLines', () => {
  const socket = () => {
    const handlers: Record<string, ((chunk: unknown) => void)[]> = { data: [], close: [], error: [] }
    const written: string[] = []
    let ended = false
    return {
      lines: null as null | ReturnType<typeof streamLines>,
      written,
      get ended() {
        return ended
      },
      emit: (event: keyof typeof handlers, chunk?: unknown) => {
        for (const handler of handlers[event] ?? []) handler(chunk)
      },
      adapter: {
        on: ((event: string, handler: (chunk: unknown) => void) => {
          handlers[event]?.push(handler)
        }) as TcpSocket['on'],
        write: (chunk: string) => { written.push(chunk) },
        end: () => { ended = true },
      } satisfies TcpSocket,
    }
  }

  it('splits CRLF-delimited responses and forwards writes', async () => {
    const host = socket()
    const lines = streamLines(host.adapter)
    const first = lines.read()
    const second = lines.read()
    host.emit('data', Buffer.from('+OK one\r\n+OK t'))
    await expect(first).resolves.toBe('+OK one')
    host.emit('data', Buffer.from('wo\r\n'))
    await expect(second).resolves.toBe('+OK two')
    lines.write('QUIT')
    expect(host.written).toEqual(['QUIT\r\n'])
    lines.end()
    expect(host.ended).toBe(true)
  })

  it('serves a line already buffered before the reader arrives', async () => {
    const host = socket()
    const lines = streamLines(host.adapter)
    host.emit('data', Buffer.from('+OK early\r\n'))
    await expect(lines.read()).resolves.toBe('+OK early')
  })

  it('ends waiting readers when the socket closes or errors', async () => {
    const host = socket()
    const lines = streamLines(host.adapter)
    const waiting = lines.read()
    const alsoWaiting = lines.read()
    host.emit('close')
    await expect(waiting).resolves.toBeNull()
    await expect(alsoWaiting).resolves.toBeNull()
    await expect(lines.read()).resolves.toBeNull()
    const errored = socket()
    const second = streamLines(errored.adapter)
    const pending = second.read()
    errored.emit('error', new Error('reset'))
    await expect(pending).resolves.toBeNull()
  })
})
