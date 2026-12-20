import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MAIL_LIMITS, MailStore, normalizeAccount, normalizeAutomation, parseMailState, type MailAccount } from '../../src/mail/mail-state.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function dir(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'sw-mail-')))
  roots.push(root)
  return root
}

function open(): MailStore {
  return MailStore.open(dir())
}

const base = { name: '工作邮箱', email: 'Me@Corp.test', imapHost: 'imap.corp.test', smtpHost: 'smtp.corp.test' }
const EMPTY_STATE = {
  version: 1, accounts: [], automations: [], bindings: [], records: [], drafts: [],
  index: [], rules: [], templates: [], contacts: [], autoReplied: [], labels: [], tasks: [], memories: [],
  blocked: [], contactGroups: [], localMails: [],
}

describe('normalizeAccount', () => {
  it('defaults protocol, encryption and ports when only hosts are given', () => {
    const account = normalizeAccount(base)
    expect(account).toMatchObject({
      name: '工作邮箱', email: 'me@corp.test', protocol: 'IMAP', encryption: 'SSL',
      imapPort: 993, smtpPort: 465, enabled: true, status: 'active',
    })
    expect(account.id).toHaveLength(36)
  })

  it('uses POP3 and STARTTLS ports for those selections', () => {
    expect(normalizeAccount({ ...base, protocol: 'pop3', encryption: 'starttls' })).toMatchObject({
      protocol: 'POP3', encryption: 'STARTTLS', imapPort: 995, smtpPort: 587,
    })
  })

  it.each([
    [{ email: 'not-an-address' }, '邮箱地址无效'],
    [{ email: 'a@b.test', imapHost: '', smtpHost: '' }, '至少需要填写收信或发信服务器'],
  ])('rejects %j', (input, message) => {
    expect(() => normalizeAccount({ ...base, ...input })).toThrow(message)
  })

  it('keeps an existing account’s identity, state and flags when a field is absent', () => {
    const first = normalizeAccount({ ...base, id: 'a1' })
    const merged = normalizeAccount({ id: 'a1', email: first.email }, { ...first, status: 'error', lastErrorCode: 'E1', hasIncomingSecret: true, enabled: false })
    expect(merged).toMatchObject({
      id: 'a1', name: '工作邮箱', imapPort: 993, smtpPort: 465, enabled: false, status: 'error',
      lastErrorCode: 'E1', hasIncomingSecret: true, hasOutgoingSecret: false, createdAt: first.createdAt,
    })
  })

  it('drops the port of a host nobody configured and honours an explicit port', () => {
    const sent = normalizeAccount({ email: 'a@b.test', smtpHost: 'smtp.b.test', smtpPort: '2525', encryption: 'NONE' })
    expect(sent).toMatchObject({ smtpPort: 2525, imapHost: null, imapPort: null, encryption: 'NONE' })
    expect(sent.name).toBe('a@b.test')
  })
})

describe('normalizeAutomation', () => {
  it('defaults to unread-only draft generation every 15 minutes', () => {
    expect(normalizeAutomation({ id: 'a1' })).toEqual({
      id: 'a1', autoRead: true, unreadOnly: true, actions: ['DRAFT'], intervalMinutes: 15,
      replyMode: 'draft', skills: [], instruction: '',
    })
  })

  it('keeps only known actions, deduplicates them and falls back to drafts', () => {
    expect(normalizeAutomation({ id: 'a1', actions: ['DRAFT', 'draft', 'SEND', 'SUMMARY'] }).actions).toEqual(['DRAFT', 'SUMMARY'])
    expect(normalizeAutomation({ id: 'a1', actions: ['NOPE'] }).actions).toEqual(['DRAFT'])
  })

  it.each([
    [0, MAIL_LIMITS.intervalMinutes.min],
    [99999, MAIL_LIMITS.intervalMinutes.max],
    [45.6, 46],
  ])('clamps an interval of %s to %s minutes', (input, expected) => {
    expect(normalizeAutomation({ id: 'a1', intervalMinutes: input }).intervalMinutes).toBe(expected)
  })

  it('keeps existing settings when the patch omits them', () => {
    const existing = normalizeAutomation({ id: 'a1', autoRead: false, unreadOnly: false, intervalMinutes: 120, actions: ['SUMMARY'] })
    expect(normalizeAutomation({ id: 'a1' }, existing)).toEqual(existing)
  })
})

describe('parseMailState', () => {
  it('starts from an empty state for anything unreadable', () => {
    for (const raw of [null, undefined, 'nope', 7, [], { accounts: 'x', records: 3 }]) {
      expect(parseMailState(raw)).toEqual(EMPTY_STATE)
    }
  })

  it('keeps well-formed rows and drops the ones without a known account', () => {
    const state = parseMailState({
      accounts: [{ email: 'a@b.test', id: 'a1' }, { email: 'broken' }, null, 5],
      automations: [{ id: 'a1', intervalMinutes: 3 }, { id: 'ghost' }, 'x'],
      bindings: [{ id: 'a1', twinId: 't1' }, { id: 'a1' }, { id: 'ghost', twinId: 't1' }],
      records: [{ accountId: 'a1', key: 'k1', receivedAt: '2026-12-05T00:00:00.000Z' }, { key: 'no-account' }, { accountId: 'ghost', key: 'k2' }, null],
      drafts: [{ accountId: 'a1', subject: 'Re: hi', status: 'SENT' }, { subject: 'no-account' }, { accountId: 'ghost', body: 'b' }],
    })
    expect(state.accounts.map(row => row.id)).toEqual(['a1'])
    expect(state.automations).toEqual([{
      id: 'a1', autoRead: true, unreadOnly: true, actions: ['DRAFT'], intervalMinutes: MAIL_LIMITS.intervalMinutes.min,
      replyMode: 'draft', skills: [], instruction: '',
    }])
    expect(state.bindings).toEqual([{ id: 'a1', twinId: 't1' }])
    expect(state.records[0]).toMatchObject({ accountId: 'a1', key: 'k1', action: 'RECEIVED', status: 'done' })
    expect(state.drafts[0]).toMatchObject({ subject: 'Re: hi', status: 'SENT' })
  })

  it('caps the accounts it will load', () => {
    const state = parseMailState({ accounts: Array.from({ length: MAIL_LIMITS.accounts + 5 }, (_unused, index) => ({ id: `a${index}`, email: `u${index}@b.test` })) })
    expect(state.accounts).toHaveLength(MAIL_LIMITS.accounts)
  })
})

describe('MailStore persistence', () => {
  it('creates the file on open, reloads it, and treats a broken file as empty', async () => {
    const root = dir()
    const store = MailStore.open(root)
    store.saveAccount({ ...base, id: 'a1' })
    await store.refreshSecrets(async name => name === 'mailbox-a1-incoming')
    const file = join(root, 'mailbox', 'state.json')
    expect((JSON.parse(readFileSync(file, 'utf8')) as { accounts: MailAccount[] }).accounts[0]).toMatchObject({ id: 'a1' })
    expect(store.account('a1')).toMatchObject({ hasIncomingSecret: true, hasOutgoingSecret: false })
    const reloaded = MailStore.open(root)
    await reloaded.refreshSecrets(async name => name === 'mailbox-a1-incoming')
    expect(reloaded.account('a1')).toMatchObject({ hasIncomingSecret: true, hasOutgoingSecret: false })
    writeFileSync(file, '{ half')
    expect(MailStore.open(root).account('a1')).toBeUndefined()
  })

  it('accounts() reports what was processed in the last day only', () => {
    const store = open()
    const account = store.saveAccount({ ...base, id: 'a1' })
    store.addRecord({ accountId: account.id, key: 'new', subject: '', fromAddress: '', action: 'SUMMARY', status: 'done', summary: null, errorCode: null, receivedAt: new Date().toISOString() })
    store.addRecord({ accountId: account.id, key: 'old', subject: '', fromAddress: '', action: 'SUMMARY', status: 'done', summary: null, errorCode: null, receivedAt: new Date(Date.now() - 3 * 86400000).toISOString() })
    expect(store.accounts()[0]).toMatchObject({ processed24h: 1 })
  })

  it('replaces the stored record for the same dedup key and trims the oldest beyond the cap', () => {
    const root = dir()
    const account = normalizeAccount({ ...base, id: 'a1' })
    const seeded = {
      version: 1,
      accounts: [account],
      automations: [],
      bindings: [],
      records: Array.from({ length: MAIL_LIMITS.recordsPerAccount }, (_unused, index) => ({
        id: `r${index}`, accountId: 'a1', key: `k${index}`, subject: '', fromAddress: '', action: 'RECEIVED',
        status: 'done' as const, summary: null, errorCode: null, receivedAt: `2026-12-0${1 + (index % 4)}T00:00:00.000Z`,
      })),
      drafts: [],
      index: [],
      rules: [],
      templates: [],
      contacts: [],
    }
    mkdirSync(join(root, 'mailbox'), { recursive: true })
    writeFileSync(join(root, 'mailbox', 'state.json'), JSON.stringify(seeded))
    const store = MailStore.open(root)
    store.addRecord({ accountId: 'a1', key: 'k0', subject: 'again', fromAddress: '', action: 'DRAFT', status: 'done', summary: null, errorCode: null, receivedAt: '2026-12-05T00:00:00.000Z' })
    expect(store.state.records).toHaveLength(MAIL_LIMITS.recordsPerAccount)
    expect(store.state.records.filter(row => row.key === 'k0')).toHaveLength(1)
    expect(store.state.records.at(-1)).toMatchObject({ key: 'k0', subject: 'again' })
    expect(store.state.records.some(row => row.id === 'r0')).toBe(false)
  })

  it('throws on a record or draft that cannot be identified', () => {
    const store = open()
    expect(() => store.addRecord({ accountId: '', key: '', subject: '', fromAddress: '', action: '', status: 'done', summary: null, errorCode: null, receivedAt: '' })).toThrow('无效的处理记录')
    expect(() => store.addDraft({ accountId: '', subject: '', body: '', toAddress: '' })).toThrow('无效的草稿')
  })
})

describe('MailStore operations', () => {
  const record = (accountId: string, key: string, receivedAt: string) => ({
    accountId, key, subject: key, fromAddress: 'x@y.test', action: 'RECEIVED', status: 'done' as const, summary: null, errorCode: null, receivedAt,
  })

  it('inserts then updates one account without duplicating it', () => {
    const store = open()
    const created = store.saveAccount({ ...base, id: 'a1' })
    store.saveAccount({ id: created.id, email: created.email, imapHost: 'imap.two.test' })
    expect(store.state.accounts).toHaveLength(1)
    expect(store.account('a1')).toMatchObject({ imapHost: 'imap.two.test' })
  })

  it('removes an account together with everything hanging off it', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.saveAutomation({ id: 'a1', intervalMinutes: 30 })
    store.saveBinding('a1', 't1')
    store.addRecord(record('a1', 'k1', new Date().toISOString()))
    store.addDraft({ accountId: 'a1', subject: 's', body: 'b', toAddress: 't@y.test' })
    store.removeAccount('a1')
    expect(store.state).toEqual(EMPTY_STATE)
  })

  it('answers a default automation for an account that never saved one', () => {
    const store = open()
    expect(store.automation('nope')).toEqual({
      id: 'nope', autoRead: true, unreadOnly: true, actions: ['DRAFT'], intervalMinutes: 15,
      replyMode: 'draft', skills: [], instruction: '',
    })
  })

  it('inserts then updates an automation', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.saveAutomation({ id: 'a1', intervalMinutes: 30 })
    store.saveAutomation({ id: 'a1', intervalMinutes: 60 })
    expect(store.state.automations).toHaveLength(1)
    expect(store.automation('a1').intervalMinutes).toBe(60)
  })

  it('rejects an empty binding and replaces the twin an account follows', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    expect(() => store.saveBinding('a1', '  ')).toThrow('分身 ID 不能为空')
    store.saveBinding('a1', 't1')
    store.saveBinding('a1', 't2')
    expect(store.bindings('a1')).toEqual([{ id: 'a1', twinId: 't2' }])
    expect(store.bindings('other')).toEqual([])
  })

  it('pages records newest first and clamps the page size', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.addRecord(record('a1', 'k1', '2026-12-01T00:00:00.000Z'))
    store.addRecord(record('a1', 'k2', '2026-12-03T00:00:00.000Z'))
    store.addRecord(record('a1', 'k3', '2026-12-02T00:00:00.000Z'))
    expect(store.records('a1', 1, 0)).toMatchObject({ total: 3, pageSize: 1, hasMore: true, list: [{ key: 'k2' }] })
    expect(store.records('a1', 2, 100)).toMatchObject({ total: 3, pageSize: 100, hasMore: false, list: [] })
    expect(store.records('a1', 1, 2).list.map(row => row.key)).toEqual(['k2', 'k3'])
  })

  it('edits a draft, marks it sent, and forgets it on delete', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    const draft = store.addDraft({ accountId: 'a1', subject: '问疑问', body: '正文', toAddress: 'peer@y.test' })
    expect(store.drafts('a1').map(row => row.id)).toEqual([draft.id])
    expect(store.updateDraft(draft.id, { subject: ' 改过', body: ' 新正文 ' })).toMatchObject({ subject: '改过', body: '新正文' })
    expect(store.updateDraft(draft.id, {})).toMatchObject({ subject: '改过', body: '新正文' })
    expect(store.markDraftSent(draft.id).status).toBe('SENT')
    expect(store.drafts('a1')).toEqual([])
    expect(store.draft(draft.id)).toMatchObject({ status: 'SENT' })
    store.removeDraft(draft.id)
    expect(store.draft(draft.id)).toBeUndefined()
  })

  it('caps the stored drafts and keeps the newest ones', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    for (let index = 0; index < MAIL_LIMITS.drafts + 3; index += 1) {
      store.addDraft({ accountId: 'a1', subject: `s${index}`, body: 'b', toAddress: 'p@y.test' })
    }
    expect(store.state.drafts).toHaveLength(MAIL_LIMITS.drafts)
    expect(store.state.drafts.at(-1)?.subject).toBe(`s${MAIL_LIMITS.drafts + 2}`)
    expect(store.state.drafts[0]?.subject).toBe('s3')
  })

  it.each([
    ['missing draft', (store: MailStore) => store.updateDraft('nope', {}), '草稿不存在'],
    ['missing draft on send', (store: MailStore) => store.markDraftSent('nope'), '草稿不存在'],
  ])('refuses to edit a %s', (_label, operation, message) => {
    expect(() => operation(open())).toThrow(message)
  })

  it('leaves unrelated rows untouched when one account or draft changes', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.saveAccount({ id: 'a2', email: 'b@corp.test', imapHost: 'imap.corp.test' })
    const first = store.addDraft({ accountId: 'a1', subject: 's1', body: 'b1', toAddress: 'p@y.test' })
    store.addDraft({ accountId: 'a2', subject: 's2', body: 'b2', toAddress: 'q@y.test' })
    expect(store.updateDraft(first.id, { body: '改过' }).body).toBe('改过')
    expect(store.markDraftSent(first.id).status).toBe('SENT')
    expect(store.drafts('a2').map(row => row.subject)).toEqual(['s2'])
    store.recordOutcome('a1', { code: 'E', message: 'm' })
    expect(store.account('a2')).toMatchObject({ status: 'active', lastErrorCode: null })
    store.saveBinding('a1', 't1')
    store.saveBinding('a2', 't2')
    store.saveBinding('a1', 't3')
    expect(store.bindings('a1')).toEqual([{ id: 'a1', twinId: 't3' }])
    expect(store.bindings('a2')).toEqual([{ id: 'a2', twinId: 't2' }])
    expect(store.dueAccounts(new Map(), Date.now()).map(row => row.id)).toEqual(['a1', 'a2'])
  })

  it('records a success then a failure against the account row', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.recordOutcome('a1', null)
    expect(store.account('a1')).toMatchObject({ status: 'active', lastErrorCode: null, lastErrorText: null })
    store.recordOutcome('a1', { code: 'AUTH', message: '登录被拒绝' })
    expect(store.account('a1')).toMatchObject({ status: 'error', lastErrorCode: 'AUTH', lastErrorText: '登录被拒绝' })
  })

  it('runs an account once per interval and skips the ones that cannot receive', () => {
    const store = open()
    const account = store.saveAccount({ ...base, id: 'a1' })
    store.saveAccount({ email: 'b@corp.test', imapHost: 'imap.corp.test', id: 'off', enabled: false })
    store.saveAccount({ email: 'c@corp.test', smtpHost: 'smtp.corp.test', id: 'nopop' })
    const lastRun = new Map<string, number>([[account.id, Date.now()]])
    expect(store.dueAccounts(lastRun, Date.now()).map(row => row.id)).toEqual([])
    expect(store.dueAccounts(new Map(), Date.now()).map(row => row.id)).toEqual(['a1'])
    store.saveAutomation({ id: 'a1', intervalMinutes: 5 })
    expect(store.dueAccounts(new Map([['a1', Date.now() - 6 * 60000]]), Date.now()).map(row => row.id)).toEqual(['a1'])
    expect(store.dueAccounts(new Map([['a1', Date.now() - 4 * 60000]]), Date.now())).toEqual([])
  })
})

describe('MailStore account cap', () => {
  it('keeps the newest accounts within the configured limit', () => {
    const store = open()
    for (let index = 0; index <= MAIL_LIMITS.accounts; index += 1) {
      store.saveAccount({ id: `a${index}`, email: `u${index}@corp.test`, imapHost: 'imap.corp.test' })
    }
    expect(store.state.accounts).toHaveLength(MAIL_LIMITS.accounts)
    expect(store.state.accounts.at(-1)?.id).toBe(`a${MAIL_LIMITS.accounts}`)
    expect(store.state.accounts.some(row => row.id === 'a0')).toBe(false)
  })
})

describe('defaults taken from the row being replaced', () => {
  it('keeps identity, ports and automation fields the patch omits', () => {
    const first = normalizeAccount({ ...base, id: 'a1' })
    expect(normalizeAccount({ imapHost: 'imap.two.test' }, first)).toMatchObject({
      id: 'a1', email: 'me@corp.test', name: '工作邮箱', smtpPort: 465,
    })
    expect(normalizeAutomation({}).id).toBe('')
    expect(normalizeAutomation({}, normalizeAutomation({ id: 'a9' }))).toMatchObject({ id: 'a9', actions: ['DRAFT'], intervalMinutes: 15 })
    expect(normalizeAutomation({ actions: [], intervalMinutes: Number.NaN, id: 'a1' }).intervalMinutes).toBe(15)
  })

  it('drops rows that are not objects at all', () => {
    expect(parseMailState({ accounts: [7], automations: ['x'], bindings: ['b', 3], records: ['r'], drafts: ['d'] }))
      .toEqual(EMPTY_STATE)
  })

  it('updates one row while the others stay in place', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.saveAccount({ id: 'a2', email: 'b@corp.test', imapHost: 'imap.corp.test' })
    store.saveAutomation({ id: 'a1', intervalMinutes: 20 })
    store.saveAutomation({ id: 'a2', intervalMinutes: 20 })
    store.saveAccount({ id: 'a1', email: 'new@corp.test' })
    store.saveAutomation({ id: 'a1', intervalMinutes: 40 })
    expect(store.account('a1')).toMatchObject({ email: 'new@corp.test' })
    expect(store.automation('a1').intervalMinutes).toBe(40)
    expect(store.automation('a2').intervalMinutes).toBe(20)
  })

  it('refuses to open a state path that is not a file', () => {
    const root = dir()
    mkdirSync(join(root, 'mailbox', 'state.json'), { recursive: true })
    expect(() => MailStore.open(root)).toThrow()
  })

  it('falls back to an empty address, a generated id and no existing row', () => {
    expect(() => normalizeAccount({ imapHost: 'imap.test' })).toThrow('邮箱地址无效')
    expect(parseMailState({ accounts: [{ email: 'gen@corp.test' }] }).accounts[0]?.id).toHaveLength(36)
    const store = open()
    store.saveAccount({ id: 'ghost', email: 'g@corp.test', imapHost: 'imap.test' })
    expect(store.state.accounts.map(row => row.id)).toEqual(['ghost'])
    expect(store.saveAccount({ email: 'anon@corp.test', imapHost: 'imap.test' }).id).toHaveLength(36)
  })
})

describe('light index, rules, templates and contacts', () => {
  const entry = (key: string, overrides: Record<string, unknown> = {}) => ({
    key, subject: `主题 ${key}`, fromAddress: 'peer@corp.test', fromName: '对方',
    receivedAt: '2026-12-05T08:00:00.000Z', unread: true, hasAttachments: false, folder: 'INBOX', ...overrides,
  })

  it('merges headers, keeps the newest per account and searches them', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.mergeIndex('a1', [entry('k1'), entry('k2', { subject: '发票 3 月', unread: false })])
    store.mergeIndex('a1', [entry('k1', { subject: '已更新' })])
    expect(store.state.index).toHaveLength(2)
    expect(store.indexEntries('a1', 10, 0, '发票')).toHaveLength(1)
    expect(store.indexEntries('a1', 10, 0, '已更新')[0]).toMatchObject({ key: 'k1' })
    expect(store.clearIndex('a1')).toBe(2)
    expect(store.state.index).toHaveLength(0)
  })

  it('caps the index per account', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.mergeIndex('a1', Array.from({ length: MAIL_LIMITS.indexPerAccount + 5 }, (_unused, index) =>
      entry(`k${index}`, { receivedAt: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString() })))
    expect(store.indexEntries('a1', MAIL_LIMITS.indexPerAccount + 10)).toHaveLength(MAIL_LIMITS.indexPerAccount)
    // 最新的保留：k0 已被挤出。
    expect(store.indexEntries('a1', MAIL_LIMITS.indexPerAccount).some(row => row.key === 'k0')).toBe(false)
  })

  it('normalizes rules, refuses empty conditions and removes them', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    const rule = store.saveRule({ accountId: 'a1', name: '广告', matchSender: 'SPAM.test', action: 'skip' })
    expect(rule).toMatchObject({ matchSender: 'spam.test', action: 'skip', enabled: true })
    expect(() => store.saveRule({ accountId: 'a1', name: '空', action: 'draft' })).toThrow('至少要有一个匹配条件')
    expect(store.rules('a1')).toHaveLength(1)
    expect(store.removeRule(rule.id)).toBe(true)
    expect(store.removeRule(rule.id)).toBe(false)
  })

  it('keeps templates and refuses a nameless one', () => {
    const store = open()
    expect(() => store.saveTemplate({ accountId: '', subject: 's', body: 'b' })).toThrow('模板名称不能为空')
    const template = store.saveTemplate({ accountId: 'a1', name: '报价', subject: '报价单', body: '{{日期}}' })
    expect(store.templates('a1')).toHaveLength(1)
    expect(store.removeTemplate(template.id)).toBe(true)
  })

  it('collects contacts and counts repeat senders', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.touchContacts('a1', [{ address: 'Peer@Corp.test', name: '对方' }], '2026-12-05T00:00:00.000Z')
    store.touchContacts('a1', [{ address: 'peer@corp.test', name: '' }], '2026-12-06T00:00:00.000Z')
    expect(store.contacts()).toEqual([{
      address: 'peer@corp.test', name: '对方', accountId: 'a1', count: 2, lastSeenAt: '2026-12-06T00:00:00.000Z',
    }])
    expect(store.removeContact('peer@corp.test')).toBe(true)
    expect(store.contacts()).toHaveLength(0)
  })

  it('reports scheduled drafts only when due and tracks the daily quota', () => {
    const store = open()
    const account = store.saveAccount({ ...base, id: 'a1' })
    store.addDraft({ accountId: 'a1', subject: '晚点', body: 'b', toAddress: 'p@t.test', sendAt: '2026-12-05T08:00:00.000Z' })
    store.addDraft({ accountId: 'a1', subject: '更晚', body: 'b', toAddress: 'p@t.test', sendAt: '2030-01-01T00:00:00.000Z' })
    expect(store.dueDrafts(Date.parse('2026-12-06T00:00:00.000Z'))).toHaveLength(1)
    store.patchAccount('a1', { autoSend: true, autoSendDailyLimit: 2 })
    const enabled = store.account('a1') ?? account
    expect(store.autoSendQuotaLeft(enabled, '2026-12-06')).toBe(2)
    store.markAutoSent('a1', '2026-12-06')
    expect(store.autoSendQuotaLeft(store.account('a1') ?? enabled, '2026-12-06')).toBe(1)
    expect(store.autoSendQuotaLeft(store.account('a1') ?? enabled, '2026-12-07')).toBe(2)
  })
})

describe('auto reply ledger', () => {
  it('remembers the last reply per sender and forgets it after the window', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    expect(store.repliedRecently('a1', 'Peer@Corp.test', Date.now(), 86400000)).toBe(false)
    store.recordAutoReply('a1', 'peer@corp.test', new Date().toISOString())
    expect(store.repliedRecently('a1', 'peer@corp.test', Date.now(), 86400000)).toBe(true)
    expect(store.repliedRecently('a1', 'peer@corp.test', Date.now() + 2 * 86400000, 86400000)).toBe(false)
  })
})

describe('automation reply settings', () => {
  it('keeps reply mode, deduplicated skills and a trimmed instruction', () => {
    const row = normalizeAutomation({
      id: 'a1', replyMode: 'send', skills: ['销售话术', '销售话术', '', 7], instruction: '  先确认收到  ',
    })
    expect(row).toMatchObject({ replyMode: 'send', skills: ['销售话术'], instruction: '先确认收到' })
    expect(normalizeAutomation({ id: 'a1', replyMode: 'nonsense' }).replyMode).toBe('draft')
  })

  it('caps skills at 20 and instruction at 2000 characters', () => {
    const row = normalizeAutomation({
      id: 'a1', skills: Array.from({ length: 30 }, (_v, i) => `s${i}`), instruction: 'x'.repeat(3000),
    })
    expect(row.skills).toHaveLength(20)
    expect(row.instruction).toHaveLength(2000)
  })
})

describe('reply memories', () => {
  it('dedupes by content and ranks the most specific scope first', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    store.addMemory({ accountId: 'a1', content: '统一含税报价', kind: 'fact', scope: '' })
    store.addMemory({ accountId: 'a1', content: '对方是财务', kind: 'fact', scope: '@corp.test' })
    store.addMemory({ accountId: 'a1', content: '张总喜欢简短', kind: 'procedure', scope: 'boss@corp.test' })
    store.addMemory({ accountId: 'a1', content: '统一含税报价', kind: 'fact', scope: '' })
    expect(store.allMemories('a1')).toHaveLength(3)
    expect(store.memoriesFor('a1', 'boss@corp.test').map(row => row.scope))
      .toEqual(['boss@corp.test', '@corp.test', ''])
    expect(store.memoriesFor('a1', 'other@elsewhere.test').map(row => row.scope)).toEqual([''])
  })

  it('removes one memory and clears them with the account', () => {
    const store = open()
    store.saveAccount({ ...base, id: 'a1' })
    const memory = store.addMemory({ accountId: 'a1', content: '只用中文回复', kind: 'fact', scope: '' })
    expect(store.removeMemory(memory.id)).toBe(true)
    expect(store.removeMemory(memory.id)).toBe(false)
    store.addMemory({ accountId: 'a1', content: '再记一条', kind: 'fact', scope: '' })
    store.removeAccount('a1')
    expect(store.state.memories).toHaveLength(0)
  })
})
