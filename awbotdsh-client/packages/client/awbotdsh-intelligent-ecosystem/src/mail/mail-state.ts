/**
 * AI 邮箱的本地状态：邮箱账号、自动处理设置、数字分身绑定、处理记录与回信草稿。
 *
 * 这里只存可以明文落盘的东西。收信口令与发信口令由装配层的凭据通道按账号
 * 单独保存，本模块只记录“该账号是否已配置口令”。所有写入走临时文件加改名，避免半截 JSON。
 * @module @aipdd/dsh-awbotdsh-intelligent-work/mail-state
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

/** 收信协议；POP3 没有已发送与已读概念，只能按 UIDL 去重。 */
export type MailProtocol = 'IMAP' | 'POP3'
/** 传输加密方式，与主流邮箱服务商的三种取值一致。 */
export type MailEncryption = 'SSL' | 'STARTTLS' | 'NONE'

/** 一个邮箱账号的连接信息与最近状态。 */
export interface MailAccount {
  id: string
  name: string
  email: string
  protocol: MailProtocol
  encryption: MailEncryption
  imapHost: string | null
  imapPort: number | null
  smtpHost: string | null
  smtpPort: number | null
  enabled: boolean
  status: 'active' | 'paused' | 'error'
  /** 有口令文件即为 true；本模块不持有口令本身。 */
  hasIncomingSecret: boolean
  hasOutgoingSecret: boolean
  lastErrorCode: string | null
  lastErrorText: string | null
  createdAt: string
}

/** 单个账号的自动处理设置。 */
export interface MailAutomation {
  id: string
  autoRead: boolean
  unreadOnly: boolean
  /** `'SUMMARY'` 生成摘要，`'DRAFT'` 生成回信草稿；两者都不自动发送。 */
  actions: string[]
  intervalMinutes: number
}

/** 账号与本地数字分身的绑定；分身名在读取时由知识库解析。 */
export interface MailBinding {
  id: string
  twinId: string
}

/** 一封邮件被处理过的记录，面板按页展示。 */
export interface MailRecord {
  id: string
  accountId: string
  /** 去重键：`mid:<Message-ID>`、`uid:<folder>:<uid>` 或 `uidl:<uidl>`。 */
  key: string
  subject: string
  fromAddress: string
  action: string
  status: 'pending' | 'done' | 'failed' | 'skipped'
  summary: string | null
  errorCode: string | null
  receivedAt: string
}

/** 待用户确认后才能发出的回信草稿。 */
export interface MailDraft {
  id: string
  accountId: string
  subject: string
  body: string
  toAddress: string
  status: 'DRAFT' | 'SENT'
  createdAt: string
}

/** 记录分页读取的返回形状。 */
export interface MailPage {
  list: MailRecord[]
  total: number
  page: number
  pageSize: number
  hasMore: boolean
}

/** 落盘的完整状态。 */
export interface MailState {
  version: 1
  accounts: MailAccount[]
  automations: MailAutomation[]
  bindings: MailBinding[]
  records: MailRecord[]
  drafts: MailDraft[]
}

/** 账号数量、记录保留量与文本长度上限，防止本地状态无限增长。 */
export const MAIL_LIMITS = {
  accounts: 20,
  nameChars: 80,
  recordsPerAccount: 500,
  summaryChars: 1000,
  subjectChars: 300,
  draftBodyChars: 8000,
  intervalMinutes: { min: 5, max: 1440 },
} as const

const PROTOCOLS = ['IMAP', 'POP3'] as const
const ENCRYPTIONS = ['SSL', 'STARTTLS', 'NONE'] as const
const ACTIONS: readonly string[] = ['SUMMARY', 'DRAFT']
const EMAIL = /^[^\s@,;]{1,254}@[^\s@,;]{1,253}$/

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function port(value: unknown): number | null {
  const port = typeof value === 'number' ? value : Number(text(value, 5))
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? value as T : fallback
}

/** 账号写入前的输入；口令不在此处，另走 vault。 */
export interface MailAccountInput {
  readonly id?: unknown
  readonly name?: unknown
  readonly email?: unknown
  readonly protocol?: unknown
  readonly encryption?: unknown
  readonly imapHost?: unknown
  readonly imapPort?: unknown
  readonly smtpHost?: unknown
  readonly smtpPort?: unknown
  readonly enabled?: unknown
}

/** 校验并归一化一条账号记录；无效输入抛错，让面板显示可操作的原因。 */
export function normalizeAccount(input: MailAccountInput, existing?: MailAccount): MailAccount {
  const name = text(input.name, MAIL_LIMITS.nameChars) || text(existing?.name, MAIL_LIMITS.nameChars)
  const email = text(input.email, 320).toLowerCase() || (existing?.email ?? '')
  if (!EMAIL.test(email)) throw new Error('邮箱地址无效')
  const protocol = oneOf<MailProtocol>(input.protocol === undefined ? existing?.protocol : text(input.protocol, 8).toUpperCase(), PROTOCOLS, 'IMAP')
  const encryption = oneOf<MailEncryption>(input.encryption === undefined ? existing?.encryption : text(input.encryption, 10).toUpperCase(), ENCRYPTIONS, 'SSL')
  const imapHost = text(input.imapHost, 253) || existing?.imapHost || null
  const smtpHost = text(input.smtpHost, 253) || existing?.smtpHost || null
  if (imapHost === null && smtpHost === null) throw new Error('至少需要填写收信或发信服务器')
  const imapPort = port(input.imapHost === undefined ? existing?.imapPort : input.imapPort) ?? (protocol === 'POP3' ? 995 : 993)
  const smtpPort = port(input.smtpHost === undefined ? existing?.smtpPort : input.smtpPort) ?? (encryption === 'SSL' ? 465 : 587)
  return {
    id: text(input.id, 64) || existing?.id || randomUUID(),
    name: name || email,
    email,
    protocol,
    encryption,
    imapHost,
    imapPort: imapHost === null ? null : imapPort,
    smtpHost,
    smtpPort: smtpHost === null ? null : smtpPort,
    enabled: typeof input.enabled === 'boolean' ? input.enabled : existing?.enabled ?? true,
    status: existing?.status ?? 'active',
    hasIncomingSecret: existing?.hasIncomingSecret ?? false,
    hasOutgoingSecret: existing?.hasOutgoingSecret ?? false,
    lastErrorCode: existing?.lastErrorCode ?? null,
    lastErrorText: existing?.lastErrorText ?? null,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  }
}

/** 归一化自动处理设置；缺省沿用面板默认（只处理未读、生成草稿、每 15 分钟）。 */
export function normalizeAutomation(input: Record<string, unknown>, existing?: MailAutomation): MailAutomation {
  const requested = Array.isArray(input.actions) ? input.actions.map(String) : existing?.actions ?? ['DRAFT']
  const actions = [...new Set(requested.filter(action => ACTIONS.includes(action)))]
  const raw = Number.isFinite(Number(input.intervalMinutes)) ? Number(input.intervalMinutes) : existing?.intervalMinutes ?? 15
  const interval = Math.min(Math.max(Math.round(raw), MAIL_LIMITS.intervalMinutes.min), MAIL_LIMITS.intervalMinutes.max)
  return {
    id: text(input.id, 64) || existing?.id || '',
    autoRead: typeof input.autoRead === 'boolean' ? input.autoRead : existing?.autoRead ?? true,
    unreadOnly: typeof input.unreadOnly === 'boolean' ? input.unreadOnly : existing?.unreadOnly ?? true,
    actions: actions.length ? actions : ['DRAFT'],
    intervalMinutes: interval,
  }
}

function accountRow(value: unknown): MailAccount | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const email = text(row.email, 320).toLowerCase()
  if (!EMAIL.test(email)) return undefined
  return {
    id: text(row.id, 64) || randomUUID(),
    name: text(row.name, MAIL_LIMITS.nameChars) || email,
    email,
    protocol: oneOf<MailProtocol>(row.protocol, PROTOCOLS, 'IMAP'),
    encryption: oneOf<MailEncryption>(row.encryption, ENCRYPTIONS, 'SSL'),
    imapHost: text(row.imapHost, 253) || null,
    imapPort: port(row.imapPort),
    smtpHost: text(row.smtpHost, 253) || null,
    smtpPort: port(row.smtpPort),
    enabled: row.enabled !== false,
    status: oneOf<'active' | 'paused' | 'error'>(row.status, ['active', 'paused', 'error'], 'active'),
    hasIncomingSecret: row.hasIncomingSecret === true,
    hasOutgoingSecret: row.hasOutgoingSecret === true,
    lastErrorCode: text(row.lastErrorCode, 64) || null,
    lastErrorText: text(row.lastErrorText, 400) || null,
    createdAt: text(row.createdAt, 40) || new Date().toISOString(),
  }
}

function recordRow(value: unknown): MailRecord | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const accountId = text(row.accountId, 64)
  const key = text(row.key, 300)
  if (!accountId || !key) return undefined
  return {
    id: text(row.id, 64) || randomUUID(),
    accountId,
    key,
    subject: text(row.subject, MAIL_LIMITS.subjectChars),
    fromAddress: text(row.fromAddress, 320),
    action: text(row.action, 32) || 'RECEIVED',
    status: oneOf<'pending' | 'done' | 'failed' | 'skipped'>(row.status, ['pending', 'done', 'failed', 'skipped'], 'done'),
    summary: text(row.summary, MAIL_LIMITS.summaryChars) || null,
    errorCode: text(row.errorCode, 64) || null,
    receivedAt: text(row.receivedAt, 40),
  }
}

function draftRow(value: unknown): MailDraft | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const accountId = text(row.accountId, 64)
  if (!accountId) return undefined
  return {
    id: text(row.id, 64) || randomUUID(),
    accountId,
    subject: text(row.subject, MAIL_LIMITS.subjectChars),
    body: text(row.body, MAIL_LIMITS.draftBodyChars),
    toAddress: text(row.toAddress, 320),
    status: row.status === 'SENT' ? 'SENT' : 'DRAFT',
    createdAt: text(row.createdAt, 40),
  }
}

/** 读回一份可能损坏或被手工改过的状态：坏行丢弃，缺字段取默认。 */
export function parseMailState(raw: unknown): MailState {
  const state = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : []
  const accounts = rows(state.accounts).flatMap((row) => {
    const account = accountRow(row)
    return account === undefined ? [] : [account]
  }).slice(0, MAIL_LIMITS.accounts)
  const known = new Set(accounts.map(account => account.id))
  const automations = rows(state.automations).flatMap((row) => {
    if (row === null || typeof row !== 'object') return []
    const id = text((row as Record<string, unknown>).id, 64)
    return id && known.has(id) ? [normalizeAutomation({ id }, row as MailAutomation)] : []
  })
  const bindings = rows(state.bindings).flatMap((row) => {
    if (row === null || typeof row !== 'object') return []
    const record = row as Record<string, unknown>
    const id = text(record.id, 64)
    const twinId = text(record.twinId, 64)
    return id && twinId && known.has(id) ? [{ id, twinId }] : []
  })
  const records = rows(state.records).flatMap((row) => {
    const record = recordRow(row)
    return record === undefined || !known.has(record.accountId) ? [] : [record]
  })
  const drafts = rows(state.drafts).flatMap((row) => {
    const draft = draftRow(row)
    return draft === undefined || !known.has(draft.accountId) ? [] : [draft]
  })
  return { version: 1, accounts, automations, bindings, records, drafts }
}

/** 状态文件与凭据口令的所有者。 */
export class MailStore {
  /** 最近一次读到的口令存在性快照；读取由 {@link refreshSecrets} 异步完成。 */
  private secretSnapshot = new Map<string, { hasIncomingSecret: boolean; hasOutgoingSecret: boolean }>()

  private constructor(readonly file: string, private mailState: MailState) {}

  /** 打开状态文件；不存在时初始化为空，损坏时按空状态重建。 */
  static open(dir: string): MailStore {
    const file = join(dir, 'mailbox', 'state.json')
    let raw: unknown = null
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
    const store = new MailStore(file, parseMailState(raw))
    store.save()
    return store
  }

  /**
   * 按凭据服务的现状刷新每个账号的口令存在性。
   * 凭据服务是异步的，而账号列表是同步读取，因此由装配层在打开与每次动作前后调用。
   * @param existsSecret - 按口令名（`mailbox-<id>-<kind>`）判断是否已配置。
   */
  async refreshSecrets(existsSecret: (name: string) => Promise<boolean>): Promise<void> {
    const entries = await Promise.all(this.mailState.accounts.map(async (account) => [account.id, {
      hasIncomingSecret: await existsSecret(`mailbox-${account.id}-incoming`),
      hasOutgoingSecret: await existsSecret(`mailbox-${account.id}-outgoing`),
    }] as const))
    this.secretSnapshot = new Map(entries)
  }

  /** 当前状态的只读视图。 */
  get state(): MailState {
    return this.mailState
  }

  /** 口令存在与否按最近一次凭据快照推导，避免状态文件里的标记与实际凭据漂移。 */
  private withSecrets(account: MailAccount): MailAccount {
    return { ...account, ...(this.secretSnapshot.get(account.id) ?? { hasIncomingSecret: false, hasOutgoingSecret: false }) }
  }

  private set(next: MailState): void {
    this.mailState = next
    this.save()
  }

  /** 临时文件加改名，读者永远看不到半截 JSON。 */
  save(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify(this.mailState, undefined, 2)}\n`, { mode: 0o600 })
    renameSync(temp, this.file)
  }

  /** 面板读到的账号列表，带最近 24 小时处理量。 */
  accounts(): (MailAccount & { processed24h: number })[] {
    const dayAgo = Date.now() - 86400000
    const recent = (id: string): number => this.mailState.records
      .filter(record => record.accountId === id && Date.parse(record.receivedAt) >= dayAgo).length
    return this.mailState.accounts.map(account => ({ ...this.withSecrets(account), processed24h: recent(account.id) }))
  }

  account(id: string): MailAccount | undefined {
    const account = this.mailState.accounts.find(row => row.id === id)
    return account === undefined ? undefined : this.withSecrets(account)
  }

  /** 新增或按 id 覆盖一个账号；地址唯一的检查在调用方按当前列表做。 */
  saveAccount(input: MailAccountInput): MailAccount {
    const requested = text(input.id, 64)
    const existing = requested === '' ? undefined : this.account(requested)
    const account = normalizeAccount(input, existing)
    const accounts = existing === undefined
      ? [...this.mailState.accounts, account].slice(-MAIL_LIMITS.accounts)
      : this.mailState.accounts.map(row => row.id === account.id ? account : row)
    this.set({ ...this.mailState, accounts })
    return account
  }

  removeAccount(id: string): void {
    this.set({
      ...this.mailState,
      accounts: this.mailState.accounts.filter(account => account.id !== id),
      automations: this.mailState.automations.filter(automation => automation.id !== id),
      bindings: this.mailState.bindings.filter(binding => binding.id !== id),
      records: this.mailState.records.filter(record => record.accountId !== id),
      drafts: this.mailState.drafts.filter(draft => draft.accountId !== id),
    })
  }

  automation(id: string): MailAutomation {
    return this.mailState.automations.find(row => row.id === id) ?? normalizeAutomation({ id })
  }

  saveAutomation(input: Record<string, unknown>): MailAutomation {
    const automation = normalizeAutomation(input, this.mailState.automations.find(row => row.id === text(input.id, 64)))
    const automations = this.mailState.automations.some(row => row.id === automation.id)
      ? this.mailState.automations.map(row => row.id === automation.id ? automation : row)
      : [...this.mailState.automations, automation]
    this.set({ ...this.mailState, automations })
    return automation
  }

  bindings(accountId: string): MailBinding[] {
    return this.mailState.bindings.filter(binding => binding.id === accountId)
  }

  saveBinding(id: string, twinId: string): MailBinding {
    const binding = { id, twinId: text(twinId, 64) }
    if (!binding.twinId) throw new Error('分身 ID 不能为空')
    const bindings = this.mailState.bindings.some(row => row.id === id)
      ? this.mailState.bindings.map(row => row.id === id ? binding : row)
      : [...this.mailState.bindings, binding]
    this.set({ ...this.mailState, bindings })
    return binding
  }

  /** 记下一封邮件的处理结果；同一去重键只保留最新一次，每个账号只留最近的若干条。 */
  addRecord(input: Omit<MailRecord, 'id'>): MailRecord {
    const record = recordRow(input)
    if (record === undefined) throw new Error('无效的处理记录')
    const appended = [...this.mailState.records.filter(row => !(row.accountId === record.accountId && row.key === record.key)), record]
    const counted = new Map<string, number>()
    const trimmed = appended.slice().reverse().filter((row) => {
      const seen = (counted.get(row.accountId) ?? 0) + 1
      counted.set(row.accountId, seen)
      return seen <= MAIL_LIMITS.recordsPerAccount
    }).reverse()
    this.set({ ...this.mailState, records: trimmed })
    return record
  }

  records(accountId: string, page: number, pageSize: number): MailPage {
    const size = Math.min(Math.max(pageSize, 1), 100)
    const current = Math.max(page, 1)
    const all = this.mailState.records.filter(record => record.accountId === accountId)
      .sort((left, right) => Date.parse(right.receivedAt) - Date.parse(left.receivedAt))
    const start = (current - 1) * size
    return { list: all.slice(start, start + size), total: all.length, page: current, pageSize: size, hasMore: start + size < all.length }
  }

  drafts(accountId: string): MailDraft[] {
    return this.mailState.drafts.filter(draft => draft.accountId === accountId && draft.status === 'DRAFT')
  }

  draft(id: string): MailDraft | undefined {
    return this.mailState.drafts.find(draft => draft.id === id)
  }

  addDraft(input: Omit<MailDraft, 'id' | 'status' | 'createdAt'>): MailDraft {
    const draft = draftRow({ ...input, status: 'DRAFT', createdAt: new Date().toISOString() })
    if (draft === undefined) throw new Error('无效的草稿')
    this.set({ ...this.mailState, drafts: [...this.mailState.drafts, draft] })
    return draft
  }

  updateDraft(id: string, patch: { subject?: unknown; body?: unknown }): MailDraft {
    const current = this.draft(id)
    if (current === undefined) throw new Error('草稿不存在')
    const next: MailDraft = {
      ...current,
      subject: patch.subject === undefined ? current.subject : text(patch.subject, MAIL_LIMITS.subjectChars),
      body: patch.body === undefined ? current.body : text(patch.body, MAIL_LIMITS.draftBodyChars),
    }
    this.set({ ...this.mailState, drafts: this.mailState.drafts.map(row => row.id === id ? next : row) })
    return next
  }

  markDraftSent(id: string): MailDraft {
    const current = this.draft(id)
    if (current === undefined) throw new Error('草稿不存在')
    const next: MailDraft = { ...current, status: 'SENT' }
    this.set({ ...this.mailState, drafts: this.mailState.drafts.map(row => row.id === id ? next : row) })
    return next
  }

  removeDraft(id: string): void {
    this.set({ ...this.mailState, drafts: this.mailState.drafts.filter(draft => draft.id !== id) })
  }

  /** 记录一次连接或处理结果，并把账号状态同步到面板可读的形状。 */
  recordOutcome(id: string, failure: { code: string; message: string } | null): void {
    const secret = this.secretSnapshot.get(id) ?? { hasIncomingSecret: false, hasOutgoingSecret: false }
    const accounts = this.mailState.accounts.map(account => account.id === id
      ? { ...account, ...secret, status: failure === null ? 'active' as const : 'error' as const, lastErrorCode: failure?.code ?? null, lastErrorText: failure === null ? null : text(failure.message, 400) }
      : account)
    this.set({ ...this.mailState, accounts })
  }

  /** 到期该收信的账号：启用、有收信服务器、且距上次处理超过自己的间隔。 */
  dueAccounts(lastRun: Map<string, number>, now: number): MailAccount[] {
    return this.mailState.accounts.filter((account) => {
      if (!account.enabled || account.imapHost === null) return false
      const automation = this.automation(account.id)
      const previous = lastRun.get(account.id)
      return previous === undefined || now - previous >= automation.intervalMinutes * 60000
    })
  }
}
