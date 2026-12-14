import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMailWiring, realLibraries, startMailTimer, credentialSecrets, type MailCredentialStore } from '../../src/mail/mail-wiring.ts'
import { type TcpSocket } from '../../src/mail/mail-adapters.ts'
import type { ImapClientLike, ParsedMessage, SmtpTransportLike } from '../../src/mail/mail-net.ts'
import { fetchStream } from './fetch-stream.ts'

vi.mock('imapflow', () => ({
  ImapFlow: class {
    connect = vi.fn(async () => undefined)
    mailboxOpen = vi.fn(async () => undefined)
    search = vi.fn(async () => [[1, 1]])
    fetch = () => []
    messageFlags = vi.fn(async () => undefined)
    logout = vi.fn(async () => undefined)
  },
}))
vi.mock('mailparser', () => ({ simpleParser: async () => ({ subject: '来信' }) }))
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: async () => ({}), verify: async () => undefined }) },
}))
vi.mock('node:tls', () => ({ connect: () => ({ on: () => undefined, write: () => undefined, end: () => undefined }) }))

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function dir(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'sw-wiring-')))
  roots.push(root)
  return root
}

function fakeCredentials(): MailCredentialStore & { held: Map<string, string> } {
  const held = new Map<string, string>()
  return {
    get: async (ref: string) => held.get(ref) ?? null,
    set: async (ref: string, value: string) => { held.set(ref, value) },
    remove: async (ref: string) => { held.delete(ref) },
    exists: async (ref: string) => held.has(ref),
    held,
  }
}

const client: ImapClientLike = {
  connect: async () => undefined,
  mailboxOpen: async () => undefined,
  search: async () => [],
  fetch: () => fetchStream([]),
  messageFlags: async () => undefined,
  logout: async () => undefined,
}
const transport: SmtpTransportLike = { sendMail: async () => ({}), verify: async () => undefined }

describe('realLibraries', () => {
  it('builds the clients the adapters expect', async () => {
    const libs = realLibraries()
    expect(libs.imap({ host: 'imap.test' })).toBeInstanceOf(Object)
    expect(await libs.smtp({ host: 'smtp.test' }).verify()).toBeUndefined()
    expect(await libs.parse(new TextEncoder().encode('raw'))).toEqual({ subject: '来信' })
    expect(libs.socket({ host: 'pop.test', port: 995 })).toBeTruthy()
  })
})

describe('credentialSecrets', () => {
  it('reads, writes and sees the value through the host credential store', async () => {
    const credentials = fakeCredentials()
    const secrets = credentialSecrets(credentials)
    expect(await secrets.exists('mailbox-a1-incoming')).toBe(false)
    await secrets.set('mailbox-a1-incoming', 'pw')
    expect(await secrets.get('mailbox-a1-incoming')).toBe('pw')
    expect(await secrets.exists('mailbox-a1-incoming')).toBe(true)
    expect(credentials.held.has('MAILBOX_MAILBOX_A1_INCOMING')).toBe(true)
  })
})

describe('createMailWiring', () => {
  it('serves the panel actions from local state without any platform call', async () => {
    const root = dir()
    const libs = {
      imap: () => client,
      smtp: () => transport,
      parse: async (): Promise<ParsedMessage> => ({ subject: '来信' }),
      socket: () => ({ on: () => undefined, write: () => undefined, end: () => undefined } as TcpSocket),
    }
    const wiring = await createMailWiring({ dataDir: root, credentials: fakeCredentials(), libs, llm: () => undefined })
    const { engine, store } = wiring
    await engine.handle('create-account', { email: 'Me@Corp.test', imapHost: 'imap.corp.test', smtpHost: 'smtp.corp.test', secret: 'pw' })
    await store.refreshSecrets(name => wiring.secrets.exists(name))
    const listed = await engine.handle('accounts', {})
    expect(listed).toMatchObject([{ email: 'me@corp.test', hasIncomingSecret: true, hasOutgoingSecret: true }])
    expect(await engine.handle('automation', { id: store.state.accounts[0]?.id ?? '' })).toMatchObject({ intervalMinutes: 15 })
    expect(await engine.handle('test-account', { id: store.state.accounts[0]?.id ?? '' })).toMatchObject({ incoming: true, outgoing: true })
    expect(store.state.accounts[0]?.id).toBeDefined()
    expect((await engine.handle('records', { id: store.state.accounts[0]?.id ?? '' }) as { total: number }).total).toBe(0)
    expect(await engine.handle('drafts', { id: store.state.accounts[0]?.id ?? '' })).toEqual([])
    expect(await engine.handle('bindings', { id: store.state.accounts[0]?.id ?? '' })).toEqual([])
  })

  it('falls back to empty knowledge and personas when the host service is absent', async () => {
    const root = dir()
    const wiring = await createMailWiring({
      dataDir: root,
      credentials: fakeCredentials(),
      libs: {
        imap: () => client,
        smtp: () => transport,
        parse: async () => ({}),
        socket: () => ({ on: () => undefined, write: () => undefined, end: () => undefined }),
      },
      llm: () => undefined,
    })
    await wiring.engine.handle('create-account', { email: 'a@corp.test', imapHost: 'imap.corp.test' })
    const id = wiring.store.state.accounts[0]?.id ?? ''
    expect(await wiring.engine.handle('sync', { id })).toMatchObject({ received: 0 })
  })

  it('routes through the knowledge service when the host offers one', async () => {
    const root = dir()
    const searched: string[] = []
    const wiring = await createMailWiring({
      dataDir: root,
      credentials: fakeCredentials(),
      knowledge: { personas: async () => [{ id: 't1', name: '小 A', prompt: '简洁' }], knowledge: async (query) => {
        searched.push(query)
        return '知识条目'
      } },
      libs: {
        imap: () => ({
          ...client,
          search: async () => [[1, 1]],
          fetch: () => fetchStream([{ uid: 1, flags: new Set<string>(), envelope: { subject: '标题', from: [{ address: 'p@x.test' }], date: new Date('2026-12-05T00:00:00.000Z') }, source: new TextEncoder().encode('raw') }]),
        }),
        smtp: () => transport,
        parse: async () => ({ messageId: '<m@x>', subject: '标题', from: { value: [{ address: 'p@x.test' }] }, date: new Date() }),
        socket: () => ({ on: () => undefined, write: () => undefined, end: () => undefined }),
      },
      llm: () => ({
        stream: async function* () {
          yield { type: 'text-delta', text: '一句话摘要' }
        },
        listConfigurableProviders: () => [{ provider: 'deepseek' }],
        listModels: async () => [{ model: 'chat' }],
      }),
    })
    await wiring.engine.handle('create-account', { email: 'a@corp.test', imapHost: 'imap.corp.test' })
    const id = wiring.store.state.accounts[0]?.id ?? ''
    await wiring.engine.handle('save-binding', { id, twinId: 't1' })
    await wiring.engine.handle('save-automation', { id, actions: ['SUMMARY', 'DRAFT'] })
    expect(await wiring.engine.handle('sync', { id })).toMatchObject({ received: 1, drafted: 1 })
    expect(searched.length).toBeGreaterThan(0)
    expect(wiring.store.drafts(id)[0]).toMatchObject({ body: '一句话摘要' })
    expect(await wiring.engine.handle('bindings', { id })).toEqual([{ id, twinId: 't1', twin: { name: '小 A' } }])
  })
})

describe('POP3 through the wiring', () => {
  it('collects POP3 mail through the injected socket channel', async () => {
    const root = dir()
    const responses = ['+OK hi', '+OK u', '+OK p', '+OK list', '1 9', '.', '+OK top', 'From: p@x.test', '.', '+OK del', '+OK bye']
    const socket = {
      on: (event: string, handler: (chunk: unknown) => void) => {
        if (event !== 'data') return
        handler(Buffer.from(responses.map(line => `${line}\r\n`).join(''), 'utf8'))
      },
      write: () => undefined,
      end: () => undefined,
    } as unknown as TcpSocket
    const wiring = await createMailWiring({
      dataDir: root,
      credentials: fakeCredentials(),
      libs: {
        imap: () => client,
        smtp: () => transport,
        parse: async () => ({ messageId: '<m@x>', subject: '标题', from: { value: [{ address: 'p@x.test' }] }, date: new Date() }),
        socket: () => socket,
      },
      llm: () => undefined,
    })
    await wiring.engine.handle('create-account', { email: 'pop@corp.test', imapHost: 'pop.corp.test', protocol: 'POP3', smtpHost: null })
    const id = wiring.store.state.accounts[0]?.id ?? ''
    await wiring.engine.handle('save-automation', { id, actions: ['SUMMARY'], intervalMinutes: 5 })
    expect(await wiring.engine.handle('sync', { id })).toMatchObject({ received: 1, drafted: 0 })
  })
})

describe('startMailTimer', () => {
  it('ticks the due accounts and reports a failure without stopping', async () => {
    vi.useFakeTimers()
    try {
      const runDue = vi.fn(async () => {
        throw new Error('状态目录不可写')
      })
      const warn = vi.fn()
      const stop = startMailTimer({ runDue } as never, warn, 1000)
      await vi.advanceTimersByTimeAsync(1000)
      expect(runDue).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith('状态目录不可写')
      stop()
      await vi.advanceTimersByTimeAsync(5000)
      expect(runDue).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('defaults', () => {
  it('builds the real libraries and empty host reads when nothing is supplied', async () => {
    const root = dir()
    const wiring = await createMailWiring({
      dataDir: root,
      credentials: fakeCredentials(),
      libs: {
        imap: () => ({
          ...client,
          search: async () => [[1, 1]],
          fetch: () => fetchStream([{ uid: 1, flags: new Set<string>(), envelope: { subject: '标题', from: [{ address: 'p@x.test' }], date: new Date() }, source: new TextEncoder().encode('raw') }]),
        }),
        smtp: () => transport,
        parse: async () => ({ messageId: '<m@x>', subject: '标题', from: { value: [{ address: 'p@x.test' }] }, date: new Date() }),
        socket: () => ({ on: () => undefined, write: () => undefined, end: () => undefined }),
      },
      llm: () => undefined,
    })
    await wiring.engine.handle('create-account', { email: 'd@corp.test', imapHost: 'imap.corp.test' })
    const id = wiring.store.state.accounts[0]?.id ?? ''
    await wiring.engine.handle('save-automation', { id, actions: ['SUMMARY', 'DRAFT'], intervalMinutes: 5 })
    await wiring.engine.handle('save-binding', { id, twinId: 'ghost-twin' })
    expect(await wiring.engine.handle('sync', { id })).toMatchObject({ received: 1, drafted: 0, failed: 1 })
    expect(wiring.store.state.records[0]).toMatchObject({ status: 'failed', errorCode: '宿主模型网关未接入' })
    expect(await wiring.engine.handle('bindings', { id })).toEqual([{ id, twinId: 'ghost-twin', twin: null }])
  })

  it('reports a non-Error tick failure', async () => {
    vi.useFakeTimers()
    try {
      const warn = vi.fn()
      const stop = startMailTimer({
        runDue: async () => {
          throw '磁盘已满'
        },
      } as never, warn, 500)
      await vi.advanceTimersByTimeAsync(500)
      expect(warn).toHaveBeenCalledWith('磁盘已满')
      stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('real library default', () => {
  it('uses the real libraries and warns on an unexpected tick failure', async () => {
    const root = dir()
    const wiring = await createMailWiring({ dataDir: root, credentials: fakeCredentials(), llm: () => undefined })
    expect(await wiring.engine.handle('accounts', {})).toEqual([])
    expect(wiring.libs.imap({ host: 'imap.test' })).toBeTruthy()
    vi.useFakeTimers()
    try {
      const warn = vi.fn()
      const stop = startMailTimer({
        runDue: async () => {
          throw { code: 'DISK' }
        },
      } as never, warn, 400)
      await vi.advanceTimersByTimeAsync(400)
      expect(warn).toHaveBeenCalledWith('邮箱定时器异常')
      stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
