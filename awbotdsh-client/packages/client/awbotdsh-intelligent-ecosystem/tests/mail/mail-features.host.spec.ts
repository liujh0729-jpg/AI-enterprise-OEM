import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MailEngine, type MailEngineDeps } from '../../src/mail/mail-engine.ts'
import { MailStore, type MailDraft } from '../../src/mail/mail-state.ts'
import type { ImapClientLike, ImapFetchLike, ParsedMessage, PopLines, SmtpTransportLike } from '../../src/mail/mail-net.ts'
import { fetchStream } from './fetch-stream.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function store(): MailStore {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'mail-features-')))
  roots.push(root)
  return MailStore.open(root)
}

function imapRows(rows: unknown[]): ImapClientLike {
  return {
    connect: vi.fn(async () => undefined),
    mailboxOpen: vi.fn(async () => ({})),
    search: vi.fn(async () => {
      const uids = rows.map(row => Number((row as { uid?: number }).uid) || 0)
      return [[Math.min(...uids, 1), Math.max(...uids, 1)]]
    }),
    fetch: (sequence: string) => fetchStream(rows.filter(row => String((row as { uid?: number }).uid) === sequence) as ImapFetchLike[]),
    messageFlags: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
  }
}

function linesOf(responses: Array<string | null>): PopLines {
  const queue = [...responses]
  return { write: () => undefined, read: async () => (queue.length ? queue.shift() as string | null : null), end: () => undefined }
}

const parsed = (): ParsedMessage => ({
  messageId: '<m1@corp.test>', subject: '标题', date: new Date('2026-12-05T08:00:00.000Z'), text: '正文',
  from: { value: [{ address: 'peer@other.test', name: '对方' }] },
})

interface Harness {
  engine: MailEngine
  mailbox: MailStore
  sendMail: ReturnType<typeof vi.fn>
}

function harness(options: {
  rows?: unknown[]
  client?: ImapClientLike
  smtp?: SmtpTransportLike
  parse?: MailEngineDeps['parse']
  attachmentsDir?: string
} = {}): Harness {
  const mailbox = store()
  mailbox.saveAccount({
    id: 'a1', name: '工作邮箱', email: 'me@corp.test',
    imapHost: 'imap.corp.test', smtpHost: 'smtp.corp.test',
  })
  const sendMail = vi.fn(async () => ({}))
  const rows = options.rows ?? [{
    uid: 1,
    flags: new Set<string>(),
    envelope: { subject: '标题', from: [{ address: 'peer@other.test', name: '对方' }], date: new Date('2026-12-05T08:00:00.000Z') },
    source: new TextEncoder().encode('raw'),
  }]
  const deps: MailEngineDeps = {
    store: mailbox,
    secrets: { get: async () => 'pw', set: async () => undefined, remove: async () => undefined },
    channels: {
      imap: async () => options.client ?? imapRows(rows),
      pop3: async () => linesOf([]),
      smtp: async () => options.smtp ?? { sendMail, verify: async () => undefined },
      secret: async () => 'pw',
    },
    generation: {
      summarize: async () => '一句话摘要',
      draft: async () => ({ subject: 'Re: 标题', body: '草稿正文' }),
    },
    parse: options.parse ?? (async (raw) => {
      const text = new TextDecoder().decode(raw)
      return { ...parsed(), messageId: text === '' ? '<m1@corp.test>' : `<${text}@corp.test>` }
    }),
    personas: async () => [],
    knowledge: async () => '',
  }
  if (options.attachmentsDir !== undefined) deps.attachmentsDir = options.attachmentsDir
  return { engine: new MailEngine(deps), mailbox, sendMail }
}

const message = (uid: number, subject: string, from: string, flags: string[] = []) => ({
  uid,
  flags: new Set(flags),
  envelope: { subject, from: [{ address: from, name: from.split('@')[0] }], date: new Date() },
  source: new TextEncoder().encode(`m${uid}`),
})

describe('MailEngine light index and compose', () => {
  it('merges a header index, counts unread and serves unified/search', async () => {
    const rows = [message(1, '合同', 'peer@other.test'), message(2, '已读通知', 'x@y.test', ['\\Seen'])]
    const { engine, mailbox } = harness({ rows })
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY'], unreadOnly: false, autoRead: false })
    await engine.sync('a1')
    const unified = await engine.handle('unified', {}) as Array<{ subject: string; accountName: string }>
    expect(unified.map(item => item.subject)).toEqual(['合同', '已读通知'])
    expect(unified.every(item => item.accountName === '工作邮箱')).toBe(true)
    expect(mailbox.account('a1')?.unreadCount).toBe(1)
    expect(await engine.handle('search', { query: '合同' })).toHaveLength(1)
    await expect(engine.handle('search', { query: '' })).rejects.toThrow('请输入搜索关键词')
    expect(await engine.handle('clear-index', { accountId: 'a1' })).toEqual({ removed: 2 })
  })

  it('composes drafts with the signature, schedules, and sends on demand', async () => {
    const { engine, mailbox, sendMail } = harness()
    mailbox.patchAccount('a1', { signature: '— 助理小 A' })
    const draft = await engine.handle('compose', { accountId: 'a1', to: 'p@t.test', subject: 'hi', body: '正文' }) as MailDraft
    expect(draft.body).toContain('— 助理小 A')
    expect(draft.status).toBe('DRAFT')
    const scheduled = await engine.handle('compose', {
      accountId: 'a1', to: 'p@t.test', subject: '晚点', body: 'b',
      scheduleAt: new Date(Date.now() + 3600000).toISOString(),
    }) as MailDraft
    expect(scheduled.sendAt).toBeTruthy()
    await expect(engine.handle('compose', { accountId: 'a1', to: '', body: 'b' })).rejects.toThrow('请填写收件人')
    await expect(engine.handle('compose', {
      accountId: 'a1', to: 'p@t.test', body: 'b', scheduleAt: '2020-01-01T00:00:00.000Z',
    })).rejects.toThrow('晚于当前时间')
    await engine.handle('compose', { accountId: 'a1', to: 'p@t.test', subject: '现在', body: 'b', sendNow: true })
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('sends due drafts on the timer', async () => {
    const { engine, mailbox, sendMail } = harness()
    const due = mailbox.addDraft({
      accountId: 'a1', subject: '定时', body: 'b', toAddress: 'p@t.test',
      sendAt: new Date(Date.now() - 1000).toISOString(),
    })
    await engine.runDue()
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(mailbox.draft(due.id)?.status).toBe('SENT')
  })

  it('lists folders, reads one message and archives it', async () => {
    const move = vi.fn(async () => undefined)
    const client = Object.assign(imapRows([message(1, '合同', 'peer@other.test')]), {
      list: async () => [{ path: 'INBOX', name: 'INBOX' }, { path: 'Archive', name: 'Archive' }],
      messageMove: move,
    })
    const { engine } = harness({ client })
    expect(await engine.handle('folders', { id: 'a1' })).toEqual([
      { path: 'INBOX', name: 'INBOX' }, { path: 'Archive', name: 'Archive' },
    ])
    const detail = await engine.handle('message', { id: 'a1', key: 'mid:<m1@corp.test>' }) as { subject: string }
    expect(detail.subject).toBe('标题')
    expect(await engine.handle('archive', { id: 'a1', key: 'mid:<m1@corp.test>', to: 'Archive' }))
      .toEqual({ moved: true })
    expect(move).toHaveBeenCalledWith('1', 'Archive')
  })

  it('refuses POP3 for message, folders and archive', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAccount({ id: 'a1', email: 'me@corp.test', imapHost: 'pop.corp.test', protocol: 'POP3' })
    await expect(engine.handle('message', { id: 'a1', key: 'mid:x' })).rejects.toThrow('POP3')
    await expect(engine.handle('folders', { id: 'a1' })).rejects.toThrow('POP3')
    await expect(engine.handle('archive', { id: 'a1', key: 'mid:x', to: 'Archive' })).rejects.toThrow('POP3')
  })
})

describe('MailEngine rules and auto reply', () => {
  it('skips, marks read and records rule-skipped mail', async () => {
    const flags = vi.fn(async () => undefined)
    const client = Object.assign(imapRows([message(1, '广告', 'ads@spam.test')]), { messageFlags: flags })
    const { engine, mailbox } = harness({ client })
    mailbox.saveRule({ accountId: 'a1', name: '广告', matchSender: 'spam.test', action: 'skip' })
    await engine.sync('a1')
    expect(mailbox.state.drafts).toHaveLength(0)
    expect(mailbox.state.records[0]).toMatchObject({ action: 'RULE_SKIP', status: 'skipped' })
    expect(flags).toHaveBeenCalledWith([1], '+', ['\\Seen'])
  })

  it('narrows processing to a summary-only rule', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY', 'DRAFT'] })
    mailbox.saveRule({ accountId: 'a1', name: '只摘要', matchSubject: '标题', action: 'summary' })
    await engine.sync('a1')
    expect(mailbox.state.drafts).toHaveLength(0)
    expect(mailbox.state.records[0]).toMatchObject({ action: 'SUMMARY', summary: '一句话摘要' })
  })

  it('marks rule auto_read mail seen even when the account keeps it unread', async () => {
    const flags = vi.fn(async () => undefined)
    const client = Object.assign(imapRows([message(1, '发票', 'billing@corp.test')]), { messageFlags: flags })
    const { engine, mailbox } = harness({ client })
    mailbox.saveAutomation({ id: 'a1', autoRead: false })
    mailbox.saveRule({ accountId: 'a1', name: '自动已读', matchSender: 'billing', action: 'auto_read' })
    await engine.sync('a1')
    expect(flags).toHaveBeenCalled()
  })

  it('auto replies within quota but stops at one reply per sender per day', async () => {
    const sendMail = vi.fn(async () => ({}))
    const rows = [message(1, '一', 'peer@other.test'), message(2, '二', 'peer@other.test')]
    const { engine, mailbox } = harness({ rows, smtp: { sendMail, verify: async () => undefined } })
    mailbox.saveAutomation({ id: 'a1', actions: ['DRAFT'] })
    mailbox.patchAccount('a1', { autoSend: true, autoSendDailyLimit: 5 })
    await engine.sync('a1')
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(mailbox.account('a1')?.autoSentCount).toBe(1)
    expect(mailbox.state.records.filter(row => row.action.includes('AUTO_SENT'))).toHaveLength(1)
  })

  it('cools down by reply time even when the mail itself is old', async () => {
    const sendMail = vi.fn(async () => ({}))
    const rows = [message(1, '一', 'peer@other.test'), message(2, '二', 'peer@other.test')]
      .map(row => ({ ...row, envelope: { ...row.envelope, date: new Date('2026-12-05T08:00:00.000Z') } }))
    const { engine, mailbox } = harness({ rows, smtp: { sendMail, verify: async () => undefined } })
    mailbox.saveAutomation({ id: 'a1', actions: ['DRAFT'] })
    mailbox.patchAccount('a1', { autoSend: true, autoSendDailyLimit: 5 })
    await engine.sync('a1')
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('never auto replies to no-reply senders or when the switch is off', async () => {
    const sendMail = vi.fn(async () => ({}))
    const rows = [message(1, '通知', 'no-reply@corp.test')]
    const off = harness({ rows, smtp: { sendMail, verify: async () => undefined } })
    off.mailbox.saveAutomation({ id: 'a1', actions: ['DRAFT'] })
    await off.engine.sync('a1')
    const on = harness({ rows, smtp: { sendMail, verify: async () => undefined } })
    on.mailbox.saveAutomation({ id: 'a1', actions: ['DRAFT'] })
    on.mailbox.patchAccount('a1', { autoSend: true, autoSendDailyLimit: 5 })
    await on.engine.sync('a1')
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('saves a rule addressed by accountId from the panel', async () => {
    const { engine } = harness()
    const rule = await engine.handle('save-rule', {
      accountId: 'a1', name: '只草稿', matchSender: 'boss', action: 'draft',
    }) as { id: string; accountId: string }
    expect(rule.accountId).toBe('a1')
    expect(await engine.handle('rules', { id: 'a1' })).toHaveLength(1)
    expect(await engine.handle('remove-rule', { id: rule.id })).toEqual({ removed: true })
  })

  it('records the sender in contacts after sync', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY'] })
    await engine.sync('a1')
    expect(await engine.handle('contacts', {})).toEqual([
      expect.objectContaining({ address: 'peer@other.test', count: 1 }),
    ])
  })
})


describe('MailEngine threads, folders and attachments', () => {
  it('groups replies into one conversation thread', async () => {
    const rows = [
      message(1, '合同', 'peer@other.test'),
      message(2, 'Re: 合同', 'peer@other.test'),
      message(3, '别的', 'other@x.test'),
    ]
    const { engine, mailbox } = harness({ rows })
    mailbox.saveAutomation({ id: 'a1', actions: ['SUMMARY'], unreadOnly: false, autoRead: false })
    await engine.sync('a1')
    const threads = await engine.handle('threads', {}) as Array<{ subject: string; count: number; items: unknown[] }>
    expect(threads).toHaveLength(2)
    const merged = threads.find(thread => thread.count === 2)
    expect(merged?.items).toHaveLength(2)
  })

  it('lists messages in another folder', async () => {
    const client = imapRows([message(1, '归档信', 'peer@other.test')])
    const { engine } = harness({ client })
    const list = await engine.handle('folder-messages', { id: 'a1', folder: 'Archive' }) as Array<{ subject: string }>
    expect(list[0]?.subject).toBe('标题')
  })

  it('lists and saves attachments into the plugin directory', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'mail-att-')))
    roots.push(dir)
    const withAttachment = {
      uid: 1,
      flags: new Set<string>(),
      envelope: { subject: '附件', from: [{ address: 'p@x.test', name: 'p' }], date: new Date() },
      source: new TextEncoder().encode('m1'),
      bodyStructure: {
        part: '2', disposition: 'attachment', parameters: { name: '报价.pdf' },
        type: 'application', subtype: 'pdf', size: 1024,
      },
    }
    const download = vi.fn(async () => ({ content: new TextEncoder().encode('PDF') }))
    const client = Object.assign(imapRows([withAttachment]), { download })
    const { engine } = harness({ client, attachmentsDir: dir })
    const list = await engine.handle('attachments', { id: 'a1', key: 'mid:<m1@corp.test>' })
    expect(list).toEqual([{ part: '2', name: '报价.pdf', size: 1024, type: 'application/pdf' }])
    const saved = await engine.handle('download-attachment', {
      id: 'a1', key: 'mid:<m1@corp.test>', part: '2', name: '报价.pdf',
    }) as { path: string; bytes: number }
    expect(saved.bytes).toBe(3)
    expect(readFileSync(saved.path, 'utf8')).toBe('PDF')
  })

  it('refuses attachment download without a configured directory', async () => {
    const client = Object.assign(imapRows([]), { download: vi.fn(async () => ({ content: new Uint8Array() })) })
    const { engine } = harness({ client })
    await expect(engine.handle('download-attachment', { id: 'a1', key: 'mid:x', part: '2' }))
      .rejects.toThrow('附件目录')
  })
})

describe('MailEngine server drafts and auto-mail exclusion', () => {
  it('writes a copy into the server Drafts folder when asked', async () => {
    const append = vi.fn(async () => undefined)
    const client = Object.assign(imapRows([]), {
      list: async () => [
        { path: 'INBOX', name: 'INBOX' },
        { path: 'Drafts', name: 'Drafts', specialUse: '\\Drafts' },
      ],
      append,
    })
    const { engine } = harness({ client })
    const draft = await engine.handle('compose', {
      accountId: 'a1', to: 'p@t.test', subject: '服务器草稿', body: '内容', serverDraft: true,
    }) as { serverDraftError?: string }
    expect(draft.serverDraftError).toBeUndefined()
    expect(append).toHaveBeenCalledWith('Drafts', expect.stringContaining('Subject:'), ['\\Draft', '\\Seen'])
  })

  it('skips auto reply when the message is auto-submitted or from a list', async () => {
    const sendMail = vi.fn(async () => ({}))
    const parse = async (raw: Uint8Array) => ({
      ...parsed(),
      messageId: `<auto${new TextDecoder().decode(raw)}@corp.test>`,
      headers: { 'auto-submitted': 'auto-replied' },
    })
    const rows = [message(1, '列表通知', 'list@forum.test')]
    const { engine, mailbox } = harness({ rows, smtp: { sendMail, verify: async () => undefined }, parse })
    mailbox.saveAutomation({ id: 'a1', actions: ['DRAFT'] })
    mailbox.patchAccount('a1', { autoSend: true, autoSendDailyLimit: 5 })
    await engine.sync('a1')
    expect(sendMail).not.toHaveBeenCalled()
  })
})

describe('MailEngine flags, delete and move', () => {
  it('marks read and starred on the server, then in the index', async () => {
    const flags = vi.fn(async () => undefined)
    const client = Object.assign(imapRows([message(1, '合同', 'peer@other.test')]), { messageFlags: flags })
    const { engine, mailbox } = harness({ client })
    mailbox.mergeIndex('a1', [{
      key: 'mid:<m1@corp.test>', subject: '合同', fromAddress: 'peer@other.test', fromName: '对方',
      receivedAt: '2026-12-05T08:00:00.000Z', unread: true, hasAttachments: false, folder: 'INBOX',
    }])
    expect(await engine.handle('mark', { id: 'a1', key: 'mid:<m1@corp.test>', flag: 'read', value: true }))
      .toEqual({ unread: false, starred: false })
    expect(flags).toHaveBeenLastCalledWith([1], '+', ['\\Seen'])
    await engine.handle('mark', { id: 'a1', key: 'mid:<m1@corp.test>', flag: 'starred', value: true })
    expect(flags).toHaveBeenLastCalledWith([1], '+', ['\\Flagged'])
    expect(mailbox.state.index[0]).toMatchObject({ unread: false, starred: true })
  })

  it('deletes a message through the trash folder and drops its index row', async () => {
    const move = vi.fn(async () => undefined)
    const client = Object.assign(imapRows([message(1, '合同', 'peer@other.test')]), {
      list: async () => [{ path: 'INBOX', name: 'INBOX' }, { path: 'Trash', name: 'Trash', specialUse: '\\Trash' }],
      messageMove: move,
    })
    const { engine, mailbox } = harness({ client })
    mailbox.mergeIndex('a1', [{
      key: 'mid:<m1@corp.test>', subject: '合同', fromAddress: 'peer@other.test', fromName: '对方',
      receivedAt: '2026-12-05T08:00:00.000Z', unread: false, hasAttachments: false, folder: 'INBOX',
    }])
    expect(await engine.handle('delete-message', { id: 'a1', key: 'mid:<m1@corp.test>' }))
      .toEqual({ deleted: true, mode: 'moved' })
    expect(move).toHaveBeenCalledWith('1', 'Trash')
    expect(mailbox.state.index).toHaveLength(0)
  })

  it('refuses flags and deletes for a POP3 account', async () => {
    const { engine, mailbox } = harness()
    mailbox.saveAccount({ id: 'a1', email: 'me@corp.test', imapHost: 'pop.corp.test', protocol: 'POP3' })
    await expect(engine.handle('mark', { id: 'a1', key: 'mid:x' })).rejects.toThrow('POP3')
    await expect(engine.handle('delete-message', { id: 'a1', key: 'mid:x' })).rejects.toThrow('POP3')
  })
})

describe('MailEngine labels, tasks, sent and withdraw', () => {
  it('tags an indexed mail, records the label and sets priority', async () => {
    const { engine, mailbox } = harness()
    mailbox.mergeIndex('a1', [{
      key: 'k1', subject: '合同', fromAddress: 'p@x.test', fromName: 'p',
      receivedAt: '2026-12-05T08:00:00.000Z', unread: true, hasAttachments: false, folder: 'INBOX',
    }])
    const tagged = await engine.handle('tag', { id: 'a1', key: 'k1', label: '客户', on: true }) as { labels: string[] }
    expect(tagged.labels).toEqual(['客户'])
    expect(await engine.handle('labels', {})).toEqual(['客户'])
    await engine.handle('priority', { id: 'a1', key: 'k1', priority: 2 })
    expect(mailbox.state.index[0]).toMatchObject({ labels: ['客户'], priority: 2 })
    await expect(engine.handle('tag', { id: 'a1', key: 'k1', label: '', on: true })).rejects.toThrow('标签名')
  })

  it('creates one open task per mail and toggles it done', async () => {
    const { engine } = harness()
    const first = await engine.handle('add-task', { id: 'a1', key: 'k1', title: '回合同' }) as { id: string; done: boolean }
    expect(first.done).toBe(false)
    const again = await engine.handle('add-task', { id: 'a1', key: 'k1', title: '重复' }) as { id: string }
    expect(again.id).toBe(first.id)
    const done = await engine.handle('toggle-task', { id: first.id }) as { done: boolean }
    expect(done.done).toBe(true)
    expect(await engine.handle('tasks', { id: 'a1' })).toHaveLength(1)
    expect(await engine.handle('remove-task', { id: first.id })).toEqual({ removed: true })
  })

  it('keeps sent drafts, lists them, and withdraws one back to draft', async () => {
    const { engine, mailbox } = harness()
    const draft = mailbox.addDraft({ accountId: 'a1', subject: '已发', body: 'b', toAddress: 'p@x.test' })
    mailbox.markDraftSent(draft.id, '<sent@x.test>')
    const sent = await engine.handle('sent', { id: 'a1' }) as Array<{ id: string; status: string }>
    expect(sent[0]).toMatchObject({ id: draft.id, status: 'SENT' })
    const result = await engine.handle('withdraw', { id: draft.id }) as { withdrawn: boolean; server: boolean }
    expect(result.withdrawn).toBe(true)
    expect(result.server).toBe(false)
    expect(mailbox.draft(draft.id)?.status).toBe('DRAFT')
  })

  it('sends html with priority headers and a read-receipt request', async () => {
    const sendMail = vi.fn(async (_options: Record<string, unknown>) => ({ messageId: '<m1@x.test>' }))
    const { engine, mailbox } = harness({ smtp: { sendMail, verify: async () => undefined } })
    await engine.handle('compose', {
      accountId: 'a1', to: 'p@t.test', subject: 'hi', body: '<p>hi</p>',
      html: true, importance: 'high', readReceipt: true, sendNow: true,
    })
    const options = sendMail.mock.calls[0]?.[0] as Record<string, unknown>
    expect(options.html).toBe('<p>hi</p>')
    expect(options.text).toBeUndefined()
    expect(options.headers).toMatchObject({
      'X-Priority': '1', Importance: 'High', 'Disposition-Notification-To': 'me@corp.test',
    })
    expect(mailbox.state.drafts[0]?.messageId).toBe('<m1@x.test>')
  })
})

describe('MailEngine raw view, receipts and attachments', () => {
  it('returns headers and plain text for the raw view', async () => {
    const { engine } = harness()
    const raw = await engine.handle('raw', { id: 'a1', key: 'mid:<m1@corp.test>' }) as { headers: Record<string, string>; text: string }
    expect(raw.headers.Subject).toBe('标题')
    expect(raw.text).toBe('正文')
  })

  it('sends a read receipt back to the original sender', async () => {
    const sendMail = vi.fn(async () => ({}))
    const { engine } = harness({ smtp: { sendMail, verify: async () => undefined } })
    expect(await engine.handle('send-receipt', { id: 'a1', to: 'peer@other.test', subject: '合同' }))
      .toEqual({ sent: true })
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'peer@other.test', subject: expect.stringContaining('已读'),
    }))
  })

  it('lists attachable files from a directory', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'mail-dir-')))
    roots.push(dir)
    writeFileSync(join(dir, '报价.pdf'), 'PDF')
    writeFileSync(join(dir, '说明.txt'), 'TXT')
    const { engine } = harness()
    const files = await engine.handle('list-attach-dir', { dir }) as Array<{ name: string; type: string; size: number }>
    expect(files.map(file => file.name)).toEqual(['报价.pdf', '说明.txt'])
    expect(files[0]).toMatchObject({ type: 'application/pdf', size: 3 })
    await expect(engine.handle('list-attach-dir', { dir: '' })).rejects.toThrow('附件目录')
  })

  it('keeps attachments on the draft and sends them', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'mail-att2-')))
    roots.push(dir)
    const file = join(dir, 'a.txt')
    writeFileSync(file, 'hi')
    const sendMail = vi.fn(async (_options: Record<string, unknown>) => ({}))
    const { engine, mailbox } = harness({ smtp: { sendMail, verify: async () => undefined } })
    const draft = await engine.handle('compose', {
      accountId: 'a1', to: 'p@t.test', subject: '带附件', body: 'b',
      attachments: [{ path: file, name: 'a.txt', size: 2, type: 'text/plain' }],
    }) as { attachments?: Array<{ name: string }> }
    expect(draft.attachments?.[0]?.name).toBe('a.txt')
    await engine.handle('send-draft', { id: (mailbox.state.drafts[0] as { id: string }).id })
    expect((sendMail.mock.calls[0]?.[0] as Record<string, unknown>).attachments)
      .toEqual([{ path: file, filename: 'a.txt', contentType: 'text/plain' }])
  })
})
