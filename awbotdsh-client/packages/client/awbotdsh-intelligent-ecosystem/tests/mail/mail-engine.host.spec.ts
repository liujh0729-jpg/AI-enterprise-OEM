import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MailEngine, parseWith, type MailEngineDeps } from '../../src/mail/mail-engine.ts'
import { MailStore, type MailAccount } from '../../src/mail/mail-state.ts'
import type { ImapClientLike, ImapFetchLike, ParsedMessage, PopLines, SmtpTransportLike } from '../../src/mail/mail-net.ts'
import { fetchStream } from './fetch-stream.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function store(): MailStore {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'sw-engine-')))
  roots.push(root)
  return MailStore.open(root)
}

const accountFixture = (patch: Partial<MailAccount> = {}): MailAccount => ({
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

const parsed = (overrides: Partial<ParsedMessage> = {}): ParsedMessage => ({
  messageId: '<m1@corp.test>', subject: '标题', date: new Date('2026-12-05T08:00:00.000Z'), text: '正文',
  from: { value: [{ address: 'peer@other.test', name: '对方' }] }, ...overrides,
})

function imapRows(rows: unknown[]): ImapClientLike {
  return {
    connect: vi.fn(async () => undefined),
    mailboxOpen: vi.fn(async () => ({})),
    search: vi.fn(async () => [[1, rows.length]]),
    fetch: () => fetchStream(rows as ImapFetchLike[]),
    messageFlags: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
  }
}

function linesOf(responses: (string | null)[]): PopLines & { sent: string[] } {
  const queue = [...responses]
  const sent: string[] = []
  return {
    sent,
    write: (line) => { sent.push(line) },
    read: async () => (queue.length ? queue.shift() as string | null : null),
    end: () => undefined,
  }
}

interface Harness {
  deps: MailEngineDeps
  engine: MailEngine
  mailbox: MailStore
  secrets: ReturnType<typeof vi.fn>
  getSecret: ReturnType<typeof vi.fn>
  transport: SmtpTransportLike
  sendMail: ReturnType<typeof vi.fn>
  summarize: ReturnType<typeof vi.fn>
  draft: ReturnType<typeof vi.fn>
  knowledge: ReturnType<typeof vi.fn>
  personas: ReturnType<typeof vi.fn>
}

function harness(patch: Partial<MailEngineDeps> & { rows?: unknown[]; pop?: PopLines } = {}): Harness {
  const mailbox = store()
  mailbox.saveAccount({ id: 'a1', name: '工作邮箱', email: 'me@corp.test', imapHost: 'imap.corp.test', smtpHost: 'smtp.corp.test' })
  const sendMail = vi.fn(async () => ({}))
  const transport: SmtpTransportLike = { sendMail, verify: vi.fn(async () => true) }
  const summarize = vi.fn(async () => '一句话摘要')
  const draft = vi.fn(async () => ({ subject: 'Re: 标题', body: '草稿正文' }))
  const knowledge = vi.fn(async () => '知识条目')
  const personas = vi.fn(async () => [{ id: 't1', name: '助理小 A', prompt: '简洁专业' }])
  const getSecret = vi.fn(async () => 'app-password')
  const secrets = vi.fn(async () => undefined)
  const rows = patch.rows ?? [{ uid: 1, flags: new Set<string>(), envelope: { subject: '标题', from: [{ address: 'peer@other.test' }], date: new Date('2026-12-05T08:00:00.000Z') }, source: new TextEncoder().encode('raw') }]
  const deps: MailEngineDeps = {
    store: mailbox,
    secrets: { get: getSecret, set: secrets, remove: secrets },
    channels: {
      imap: async () => imapRows(rows),
      pop3: async () => patch.pop ?? linesOf([]),
      smtp: async () => transport,
      secret: async () => 'app-password',
    },
    generation: { summarize, draft },
    parse: async () => parsed(),
    personas,
    knowledge,
    ...patch as object,
  }
  return { deps, engine: new MailEngine(deps), mailbox, secrets, getSecret, transport, sendMail, summarize, draft, knowledge, personas }
}

describe('MailEngine reads', () => {
  it('answers the list actions from local state', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAutomation({ id: 'a1', intervalMinutes: 30 })
    mailbox.saveBinding('a1', 't1')
    mailbox.addRecord({ accountId: 'a1', key: 'k', subject: 's', fromAddress: 'f', action: 'DRAFT', status: 'done', summary: null, errorCode: null, receivedAt: new Date().toISOString() })
    mailbox.addDraft({ accountId: 'a1', subject: 'Re: s', body: 'b', toAddress: 'f@test.test' })
    expect(await engine.handle('accounts', {})).toHaveLength(1)
    expect(await engine.handle('automation', { id: 'a1' })).toMatchObject({ intervalMinutes: 30 })
    expect(await engine.handle('bindings', { id: 'a1' })).toEqual([{ id: 'a1', twinId: 't1', twin: { name: '助理小 A' } }])
    expect((await engine.handle('records', { id: 'a1' }) as { total: number }).total).toBe(1)
    expect(await engine.handle('drafts', { id: 'a1' })).toHaveLength(1)
  })

  it('reports an unbound account as having no twin and survives a persona read failure', async () => {
    const { engine, mailbox, personas } = harness()
    mailbox.saveBinding('a1', 'ghost')
    expect(await engine.handle('bindings', { id: 'a1' })).toEqual([{ id: 'a1', twinId: 'ghost', twin: null }])
    personas.mockRejectedValue(new Error('知识库未启用'))
    expect(await engine.handle('bindings', { id: 'a1' })).toEqual([{ id: 'a1', twinId: 'ghost', twin: null }])
    mailbox.removeAccount('a1')
    await expect(engine.handle('bindings', { id: 'a1' })).rejects.toThrow('账号不存在，请重新添加')
  })

  it('rejects an unknown action and a missing account id', async () => {
    const { engine } = harness()
    await expect(engine.handle('nope', {})).rejects.toThrow('未知的邮箱操作')
    await expect(engine.handle('records', {})).rejects.toThrow('请先选择一个邮箱账号')
    await expect(engine.handle('records', { id: 'missing' })).rejects.toThrow('账号不存在，请重新添加')
  })

  it('saves automation, bindings and draft edits', async () => {
    const { engine, mailbox } = harness()
    expect(await engine.handle('save-automation', { id: 'a1', intervalMinutes: 45 })).toMatchObject({ intervalMinutes: 45 })
    expect(await engine.handle('save-binding', { id: 'a1', twinId: 't1' })).toEqual({ id: 'a1', twinId: 't1' })
    const draft = mailbox.addDraft({ accountId: 'a1', subject: '旧', body: '旧', toAddress: 'p@t.test' })
    expect(await engine.handle('update-draft', { id: draft.id, subject: '新', body: '新' })).toMatchObject({ subject: '新' })
    expect(await engine.handle('delete-draft', { id: draft.id })).toEqual({ removed: true })
  })

  it('toggles an account and drops it from due accounts', async () => {
    const { engine, mailbox } = harness()
    expect(await engine.handle('toggle-account', { id: 'a1', enabled: false })).toMatchObject({ id: 'a1', enabled: false })
    expect(mailbox.account('a1')).toMatchObject({ enabled: false })
    expect(mailbox.dueAccounts(new Map(), Date.now())).toEqual([])
    expect(await engine.handle('toggle-account', { id: 'a1', enabled: true })).toMatchObject({ id: 'a1', enabled: true })
    expect(mailbox.dueAccounts(new Map(), Date.now()).map(row => row.id)).toEqual(['a1'])
    await expect(engine.handle('toggle-account', { id: 'a1' })).rejects.toThrow('enabled')
    await expect(engine.handle('toggle-account', { id: 'missing', enabled: true })).rejects.toThrow('账号不存在')
  })
})

describe('MailEngine account creation', () => {
  it('stores one application password for both directions', async () => {
    const { engine, secrets, mailbox } = harness()
    const created = await engine.handle('create-account', { email: 'Two@Corp.test', imapHost: 'imap.test', smtpHost: 'smtp.test', secret: '  pw  ' })
    const id = (created as MailAccount).id
    expect(mailbox.state.accounts.some(row => row.email === 'two@corp.test' && row.id === id)).toBe(true)
    expect((secrets.mock.calls as unknown[][]).map(call => call[0])).toEqual([`mailbox-${id}-incoming`, `mailbox-${id}-outgoing`])
  })

  it('refuses a duplicate address and an empty one', async () => {
    const { engine } = harness()
    await expect(engine.handle('create-account', { email: 'me@corp.test', imapHost: 'imap.test' })).rejects.toThrow('该邮箱地址已添加过')
    await expect(engine.handle('create-account', { email: '', imapHost: 'imap.test' })).rejects.toThrow('邮箱地址无效')
  })

  it('removes an account with its secrets, records and drafts', async () => {
    const { engine, secrets, mailbox } = harness()
    mailbox.addDraft({ accountId: 'a1', subject: 's', body: 'b', toAddress: 'p@t.test' })
    expect(await engine.handle('remove-account', { id: 'a1' })).toEqual({ removed: true, id: 'a1' })
    expect(mailbox.account('a1')).toBeUndefined()
    expect(mailbox.state.drafts).toHaveLength(0)
    expect((secrets.mock.calls as unknown[][]).map(call => call[0])).toEqual(['mailbox-a1-incoming', 'mailbox-a1-outgoing'])
    await expect(engine.handle('remove-account', { id: 'a1' })).rejects.toThrow('账号不存在')
  })

  it('stops at the account limit but still allows editing an existing row', async () => {
    const { engine, mailbox } = harness()
    for (let index = 0; index < 19; index += 1) {
      mailbox.saveAccount({ id: `b${index}`, email: `u${index}@corp.test`, imapHost: 'imap.test' })
    }
    expect(mailbox.state.accounts).toHaveLength(20)
    await expect(engine.handle('create-account', { email: 'one-more@corp.test', imapHost: 'imap.test' })).rejects.toThrow(/最多添加/)
    expect(await engine.handle('create-account', { id: 'a1', email: 'renamed@corp.test', imapHost: 'imap.test' })).toMatchObject({ id: 'a1' })
  })
})

describe('MailEngine connectivity test', () => {
  it('passes when both ends answer', async () => {
    const { engine, mailbox } = harness()
    expect(await engine.handle('test-account', { id: 'a1' })).toEqual({
      incoming: true, incomingMessage: '收信连接正常', outgoing: true, outgoingMessage: '发信连接正常',
    })
    expect(mailbox.account('a1')).toMatchObject({ status: 'active', lastErrorCode: null })
  })

  it('reports a failing IMAP login and marks the account', async () => {
    const { engine, mailbox } = harness({ channels: {
      imap: async () => {
        throw new Error('认证失败')
      },
      pop3: async () => linesOf([]),
      smtp: async () => ({ sendMail: async () => ({}), verify: async () => undefined }),
      secret: async () => 'pw',
    } })
    expect(await engine.handle('test-account', { id: 'a1' })).toMatchObject({ incoming: false, incomingMessage: '认证失败' })
    expect(mailbox.account('a1')).toMatchObject({ status: 'error', lastErrorCode: 'PROBE_FAILED' })
  })

  it('checks POP3 by its greeting and reports a silent server', async () => {
    const popAccount = accountFixture({ protocol: 'POP3', imapHost: 'pop.corp.test' })
    const ready = harness({ pop: linesOf(['+OK ready']) })
    expect(await ready.engine['probeIncoming'](popAccount)).toEqual({ ok: true, message: '收信连接正常' })
    const busy = harness({ pop: linesOf(['-ERR busy']) })
    expect(await busy.engine['probeIncoming'](popAccount)).toEqual({ ok: false, message: 'POP3 服务未就绪' })
    const closed = harness({ pop: linesOf([null]) })
    expect(await closed.engine['probeIncoming'](popAccount)).toEqual({ ok: false, message: 'POP3 服务未就绪' })
    const broken = harness({ channels: {
      imap: async () => imapRows([]),
      pop3: async () => {
        throw new Error('连接被重置')
      },
      smtp: async () => ({ sendMail: async () => ({}), verify: async () => undefined }),
      secret: async () => 'pw',
    } })
    expect(await broken.engine['probeIncoming'](popAccount)).toEqual({ ok: false, message: '连接被重置' })
  })

  it('explains a QQ 535 rejection with the 授权码 steps instead of raw English', async () => {
    const rejection = Object.assign(new Error('Command failed'), {
      authenticationFailed: true,
      responseText: '535 Login fail. Account is abnormal, service is not open',
    })
    const { engine, mailbox } = harness({ channels: {
      imap: async () => { throw rejection },
      pop3: async () => linesOf([]),
      smtp: async () => ({ sendMail: async () => ({}), verify: async () => { throw new Error('Invalid login: 535 Login fail') } }),
      secret: async () => 'pw',
    } })
    mailbox.saveAccount({ id: 'a1', email: 'me@qq.com', imapHost: 'imap.qq.com', smtpHost: 'smtp.qq.com' })
    const result = await engine.handle('test-account', { id: 'a1' }) as {
      incoming: boolean
      incomingMessage: string
      outgoing: boolean
      outgoingMessage: string
    }
    expect(result.incoming).toBe(false)
    expect(result.outgoing).toBe(false)
    expect(result.incomingMessage).toContain('授权码')
    expect(result.outgoingMessage).toContain('授权码')
  })

  it('records a readable reason when auto-sync cannot log in', async () => {
    const { engine, mailbox } = harness({ channels: {
      imap: async () => {
        throw Object.assign(new Error('Command failed'), { authenticationFailed: true })
      },
      pop3: async () => linesOf([]),
      smtp: async () => ({ sendMail: async () => ({}), verify: async () => undefined }),
      secret: async () => 'pw',
    } })
    mailbox.saveAutomation({ id: 'a1', intervalMinutes: 5 })
    await expect(engine.handle('sync', { id: 'a1' })).rejects.toThrow('登录被拒绝')
    expect(mailbox.account('a1')).toMatchObject({ status: 'error' })
    expect(mailbox.account('a1')?.lastErrorText).toContain('授权码')
  })

  it('reports missing hosts without dialling', async () => {
    const { engine } = harness()
    expect(await engine['probeIncoming'](accountFixture({ imapHost: null }))).toEqual({ ok: false, message: '未配置收信服务器' })
    expect(await engine['probeOutgoing'](accountFixture({ smtpHost: null }))).toEqual({ ok: false, message: '未配置发信服务器' })
    const broken = harness({ channels: {
      imap: async () => imapRows([]),
      pop3: async () => linesOf([]),
      smtp: async () => ({ sendMail: async () => ({}), verify: async () => {
        throw new Error('550 中继被拒')
      } }),
      secret: async () => 'pw',
    } })
    expect(await broken.engine['probeOutgoing'](accountFixture({ smtpHost: 'smtp.test' }))).toEqual({ ok: false, message: '550 中继被拒' })
  })
})

describe('MailEngine sync', () => {
  it('generates a summary and a draft, then records both', async () => {
    const { engine, mailbox, summarize, draft, knowledge } = harness()
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY', 'DRAFT'], intervalMinutes: 5 })
    mailbox.saveBinding('a1', 't1')
    const report = await engine.sync('a1')
    expect(report).toEqual({ received: 1, drafted: 1, failed: 0 })
    expect(summarize).toHaveBeenCalledWith(
      expect.objectContaining({ fromAddress: 'peer@other.test' }), { id: 't1', name: '助理小 A', prompt: '简洁专业' },
      '知识条目', {})
    expect(draft).toHaveBeenCalled()
    expect(knowledge).toHaveBeenCalledWith('标题 ')
    expect(mailbox.state.records[0]).toMatchObject({ action: 'SUMMARY+DRAFT', status: 'done', summary: '一句话摘要' })
    expect(mailbox.drafts('a1')[0]).toMatchObject({ subject: 'Re: 标题', toAddress: 'peer@other.test' })
    expect(mailbox.account('a1')).toMatchObject({ status: 'active' })
  })

  it('skips knowledge when only a summary is wanted and records a failure without a draft', async () => {
    const { engine, mailbox, knowledge } = harness()
    engine['deps'].generation.summarize = async () => {
      throw new Error('模型不可用')
    }
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY'], intervalMinutes: 5 })
    const report = await engine.sync('a1')
    expect(report).toMatchObject({ received: 1, drafted: 0, failed: 1 })
    expect(knowledge).not.toHaveBeenCalled()
    expect(mailbox.state.records[0]).toMatchObject({ status: 'failed', errorCode: '模型不可用' })
    expect(mailbox.account('a1')).toMatchObject({ status: 'error', lastErrorCode: 'GENERATE_FAILED' })
  })

  it('treats already stored mail as nothing to do on a second pass', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY'], intervalMinutes: 5 })
    expect(await engine.sync('a1')).toMatchObject({ received: 1, drafted: 0 })
    expect(await engine.sync('a1')).toMatchObject({ received: 0 })
    expect(mailbox.state.records[0]).toMatchObject({ action: 'SUMMARY', status: 'done' })
  })

  it('collects over POP3 with the account password', async () => {
    const pop = linesOf([
      '+OK hi', '+OK user', '+OK pass', '+OK list', '1 900', '.', '+OK top', 'From: peer@other.test', '.', '+OK deleted', '+OK bye',
    ])
    const { engine, mailbox } = harness({ pop })
    mailbox.saveAccount({ id: 'a1', email: 'me@corp.test', imapHost: 'pop.corp.test', protocol: 'POP3', encryption: 'SSL' })
    mailbox.saveAutomation({ id: 'a1', actions: ['DRAFT'], intervalMinutes: 5 })
    const report = await engine.sync('a1')
    expect(report).toMatchObject({ received: 1, drafted: 1 })
    expect(pop.sent).toContain('USER me@corp.test')
    expect(pop.sent).toContain('PASS app-password')
  })

  it('runs only due accounts and never overlaps', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAutomation({ id: 'a1', intervalMinutes: 5 })
    const first = engine.runDue()
    expect(await engine.runDue()).toEqual([])
    expect(await first).toEqual(['a1'])
    expect(await engine.runDue()).toEqual([])
  })

  it('logs out the IMAP client after a sync, on success and on failure', async () => {
    // 定时与实时收信每分钟都可能跑一轮：不登出会不断累积 IMAP 会话。
    const logout = vi.fn(async () => undefined)
    const { engine, mailbox } = harness({ channels: {
      imap: async () => ({ ...imapRows([{
        uid: 1, flags: new Set<string>(),
        envelope: { subject: '标题', from: [{ address: 'peer@other.test' }], date: new Date('2026-12-05T08:00:00.000Z') },
        source: new TextEncoder().encode('raw'),
      }]), logout }),
      pop3: async () => linesOf([]),
      smtp: async () => ({ sendMail: async () => ({}), verify: async () => undefined }),
      secret: async () => 'pw',
    } })
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY'], intervalMinutes: 5 })
    await engine.sync('a1')
    expect(logout).toHaveBeenCalledTimes(1)

    const failingLogout = vi.fn(async () => undefined)
    const broken = harness({ channels: {
      imap: async () => ({
        ...imapRows([]),
        search: async () => { throw new Error('连接被重置') },
        logout: failingLogout,
      }),
      pop3: async () => linesOf([]),
      smtp: async () => ({ sendMail: async () => ({}), verify: async () => undefined }),
      secret: async () => 'pw',
    } })
    await expect(broken.engine.sync('a1')).rejects.toThrow('连接被重置')
    expect(failingLogout).toHaveBeenCalledTimes(1)
  })

  it('keeps going when one account fails', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAccount({ id: 'a2', email: 'two@corp.test', imapHost: 'imap.test' })
    mailbox.saveAutomation({ id: 'a1', intervalMinutes: 5 })
    mailbox.saveAutomation({ id: 'a2', intervalMinutes: 5 })
    const broken = new MailEngine({ ...engine['deps'], store: mailbox, channels: {
      ...engine['deps'].channels,
      imap: async () => {
        throw new Error('超时')
      },
    } })
    expect(await broken.runDue()).toEqual(['a1', 'a2'])
  })

  it('ignores a persona list that cannot be read', async () => {
    const { engine, mailbox, personas } = harness()
    mailbox.saveBinding('a1', 't1')
    mailbox.saveAutomation({ id: 'a1', actions: ['DRAFT'], intervalMinutes: 5 })
    personas.mockRejectedValue(new Error('知识库未启用'))
    expect(await engine.sync('a1')).toMatchObject({ received: 1, drafted: 1 })
    expect(mailbox.drafts('a1')[0]).toMatchObject({ status: 'DRAFT' })
  })

  it('syncs every enabled account and reports each outcome', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAccount({ id: 'a2', email: 'two@corp.test', imapHost: 'imap.test' })
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY'], intervalMinutes: 5 })
    mailbox.saveAutomation({ id: 'a2', actions: ['SUMMARY'], intervalMinutes: 5 })
    const broken = new MailEngine({ ...engine['deps'], store: mailbox, channels: {
      ...engine['deps'].channels,
      imap: async (account) => {
        if (account.id === 'a2') throw new Error('超时')
        return imapRows([{
          uid: 1, flags: new Set<string>(),
          envelope: { subject: '标题', from: [{ address: 'peer@other.test' }], date: new Date('2026-12-05T08:00:00.000Z') },
          source: new TextEncoder().encode('raw'),
        }])
      },
    } })
    const rows = await broken.syncAll()
    expect(rows.map(row => row.id)).toEqual(['a1', 'a2'])
    expect(rows[0]).toMatchObject({ report: { received: 1 }, error: null })
    expect(rows[1]?.error).toContain('超时')
  })
})

describe('MailEngine sending', () => {
  it('sends only after the user asks and marks the draft sent', async () => {
    const { engine, mailbox, sendMail } = harness()
    const draft = mailbox.addDraft({ accountId: 'a1', subject: '回信', body: '内容', toAddress: 'peer@other.test' })
    expect(await engine.handle('send-draft', { id: draft.id })).toEqual({ sent: true })
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(mailbox.draft(draft.id)).toMatchObject({ status: 'SENT' })
  })

  it('refuses a draft that is gone or an account without a password', async () => {
    const { engine, mailbox } = harness({ channels: {
      imap: async () => imapRows([]),
      pop3: async () => linesOf([]),
      smtp: async () => ({ sendMail: async () => ({}), verify: async () => undefined }),
      secret: async () => '',
    } })
    await expect(engine.handle('send-draft', { id: 'nope' })).rejects.toThrow('草稿不存在')
    const draft = mailbox.addDraft({ accountId: 'a1', subject: 's', body: 'b', toAddress: 'p@t.test' })
    await expect(engine.handle('send-draft', { id: draft.id })).rejects.toThrow('缺少发信口令')
  })
})

describe('parseWith', () => {
  it('short-circuits an empty body', async () => {
    const inner = vi.fn(async () => parsed())
    const parse = parseWith(inner)
    expect(await parse(new Uint8Array())).toEqual({ subject: '', from: null })
    expect(await parse(new TextEncoder().encode('raw'))).toMatchObject({ subject: '标题' })
    expect(inner).toHaveBeenCalledTimes(1)
  })
})

describe('MailEngine edge inputs', () => {
  it('falls back to the default page when the panel sends junk paging', async () => {
    const { engine } = harness()
    expect(await engine.handle('records', { id: 'a1', page: 'x', pageSize: 0 })).toMatchObject({ page: 1, pageSize: 10 })
    expect(await engine.handle('records', { id: 'a1', page: 2, pageSize: 5 })).toMatchObject({ page: 2, pageSize: 5 })
  })

  it('reads every action through handle, including sync', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY'], intervalMinutes: 5 })
    expect(await engine.handle('sync', { id: 'a1' })).toMatchObject({ received: 1, drafted: 0 })
    expect(await engine.handle('test-account', { id: 'a1' })).toMatchObject({ incoming: true })
    expect(await engine.handle('drafts', { id: 'a1' })).toEqual([])
    expect(await engine.handle('automation', { id: 'a1' })).toMatchObject({ intervalMinutes: 5 })
  })

  it('accepts an empty bindings list and an account that never bound a twin', async () => {
    const { engine } = harness()
    expect(await engine.handle('bindings', { id: 'a1' })).toEqual([])
  })

  it('treats absent patch fields as empty strings', async () => {
    const { engine } = harness()
    await expect(engine.handle('save-binding', { id: 'a1' })).rejects.toThrow('分身 ID 不能为空')
    await expect(engine.handle('update-draft', {})).rejects.toThrow('草稿不存在')
    await expect(engine.handle('delete-draft', {})).resolves.toEqual({ removed: true })
    await expect(engine.handle('send-draft', {})).rejects.toThrow('草稿不存在')
    await expect(engine.handle('create-account', { email: 42, imapHost: 'imap.test' })).rejects.toThrow('邮箱地址无效')
  })

  it('reports the failing side when only outgoing breaks', async () => {
    const { engine, mailbox } = harness({ channels: {
      imap: async () => imapRows([]),
      pop3: async () => linesOf([]),
      smtp: async () => {
        throw 'SMTP 直接断连'
      },
      secret: async () => 'pw',
    } })
    expect(await engine.handle('test-account', { id: 'a1' })).toMatchObject({
      incoming: true, outgoing: false, outgoingMessage: 'SMTP 直接断连',
    })
    expect(mailbox.account('a1')).toMatchObject({ status: 'error', lastErrorCode: 'PROBE_FAILED', lastErrorText: 'SMTP 直接断连' })
  })

  it('keeps summarizing when the knowledge read fails', async () => {
    const { engine, mailbox, knowledge } = harness()
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY', 'DRAFT'], intervalMinutes: 5 })
    knowledge.mockRejectedValue(new Error('知识库未启用'))
    expect(await engine.sync('a1')).toMatchObject({ received: 1, drafted: 1, failed: 0 })
  })
})

describe('MailEngine failure wording', () => {
  it('names an unexpected failure shape with an actionable line instead of dumping it', async () => {
    const { engine } = harness({ channels: {
      imap: async () => {
        throw { weird: true }
      },
      pop3: async () => linesOf([]),
      smtp: async () => ({ sendMail: async () => ({}), verify: async () => undefined }),
      secret: async () => 'pw',
    } })
    const result = await engine.handle('test-account', { id: 'a1' }) as { incoming: boolean; incomingMessage: string }
    expect(result.incoming).toBe(false)
    expect(result.incomingMessage).toContain('授权码')
  })
})
