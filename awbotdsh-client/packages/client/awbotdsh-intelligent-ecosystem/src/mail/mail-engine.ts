/**
 * AI 邮箱的本地编排：面板动作入口、按自动化设置收信、用宿主模型与本地知识库生成摘要与草稿。
 *
 * 协议、凭据、解析、模型与知识库都以参数注入，本模块只做决定与落盘，不碰网络也不碰 ctx。
 * 发送永远由用户点「发送」或到点的定时/显式开启的自动回复触发：默认只生成草稿。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-engine
 */

import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describeMailError } from './mail-errors.ts'
import {
  appendDraft, attachmentPartsOf, buildDraftRaw, deleteByKey, downloadAttachmentPart, findDraftsFolder,
  findSentFolder, listAttachments, listFolderMessages, listFolders, moveByKey, readByKey, receiveImap,
  receivePop3, sendViaSmtp, setFlagByKey,
  type ImapClientLike, type MailFolder, type MessageParser, type ParsedMessage, type PopLines,
  type ReceivedMail, type SmtpTransportLike,
} from './mail-net.ts'
import {
  MAIL_LIMITS, type MailAccount, type MailDraft, type MailRule, type MailStore,
} from './mail-state.ts'

/** 按名字读写口令的通道（由装配层的凭据服务提供）。 */
export interface MailSecrets {
  get(name: string): Promise<string | null>
  set(name: string, value: string): Promise<void>
  /** 删除一个口令；宿主凭据服务支持时由装配层提供。 */
  remove?(name: string): Promise<void>
}

/** 本地数字分身，决定回信口吻。 */
export interface MailPersona {
  id: string
  name: string
  prompt: string
}

/** 协议通道：账号到客户端。 */
export interface MailChannels {
  imap(account: MailAccount, secret: string): Promise<ImapClientLike>
  pop3(account: MailAccount): Promise<PopLines>
  smtp(account: MailAccount, secret: string): Promise<SmtpTransportLike>
  secret(account: MailAccount, kind: 'incoming' | 'outgoing'): Promise<string>
}

/** 摘要与草稿的生成器。 */
export interface MailGeneration {
  summarize(mail: ReceivedMail, persona: MailPersona | null, knowledge: string): Promise<string>
  draft(mail: ReceivedMail, persona: MailPersona | null, knowledge: string): Promise<{ subject: string; body: string }>
}

/** 引擎依赖。 */
export interface MailEngineDeps {
  store: MailStore
  secrets: MailSecrets
  channels: MailChannels
  generation: MailGeneration
  parse: MessageParser
  personas(): Promise<MailPersona[]>
  knowledge(query: string): Promise<string>
  /** 附件保存目录；缺省时拒绝下载，避免把附件写到未知位置。 */
  attachmentsDir?: string
}

/** 一端连接检查的结果。 */
export interface EndpointProbe {
  ok: boolean
  message: string
}

/** 一次收信的处理统计。 */
export interface SyncReport {
  received: number
  drafted: number
  failed: number
}

const SECRET_KINDS = ['incoming', 'outgoing'] as const
const FETCH_LIMIT = 20
const PAGE_SIZE = 10
/** 单个附件落盘上限；超出直接拒绝，避免一次下载撑满磁盘。 */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
const UNIFIED_LIMIT = 30
const AUTO_REPLY_COOLDOWN_MS = 86400000
const AUTO_MAIL = /^(no-?reply|mailer-daemon|postmaster|bounce|do-?not-reply)/i
/** 常见附件扩展名到 MIME 类型的映射，未知类型按二进制处理。 */
const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
  xml: 'application/xml', html: 'text/html', htm: 'text/html',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', mov: 'video/quicktime',
}

function needId(input: Record<string, unknown>): string {
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (id === '') throw new Error('请先选择一个邮箱账号')
  return id
}

function positive(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

function reason(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 200)
  if (typeof error === 'string') return error.slice(0, 200)
  return '未知错误'
}

/** 面板传来的字符串字段：非字符串一律按空处理。 */
function field(value: unknown, max = 64): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 会话归并用的主题：去掉 Re/Fw 等前缀与开头方括号标签。 */
function normalizeSubject(subject: string): string {
  const stripped = subject
    .replace(/^((re|fw|fwd|答复|回复|转发)\s*[:：]\s*)+/gi, '')
    .replace(/^\s*\[[^\]]{0,20}\]\s*/, '')
    .trim()
    .toLowerCase()
  return stripped === '' ? subject.trim().toLowerCase() : stripped
}

/** 规则命中：三个条件同时满足（留空的条件视为不限制）。 */
function matchesRule(rule: MailRule, mail: { fromAddress: string; subject: string; hasAttachments: boolean }): boolean {
  if (rule.matchSender !== '' && !mail.fromAddress.toLowerCase().includes(rule.matchSender)) return false
  if (rule.matchSubject !== '' && !mail.subject.toLowerCase().includes(rule.matchSubject)) return false
  if (rule.matchHasAttachment && !mail.hasAttachments) return false
  return true
}

/** 回信与写信统一附加签名。 */
function withSignature(body: string, account: MailAccount): string {
  const signature = account.signature.trim()
  return signature === '' ? body : `${body.trimEnd()}\n\n--\n${signature}`.slice(0, MAIL_LIMITS.draftBodyChars)
}

/** 面板 `/api/intelligent-work/mail` 背后的实现。 */
export class MailEngine {
  private readonly lastRun = new Map<string, number>()
  private readonly syncing = new Set<string>()
  private running = false

  constructor(private readonly deps: MailEngineDeps) {}

  /** 执行一个邮箱面板动作。 */
  async handle(action: string, input: Record<string, unknown>): Promise<unknown> {
    const store = this.deps.store
    switch (action) {
      case 'accounts':
        return store.accounts()
      case 'records':
        return store.records(this.account(needId(input)).id, positive(input.page, 1), positive(input.pageSize, PAGE_SIZE))
      case 'drafts':
        return store.drafts(this.account(needId(input)).id)
      case 'bindings':
        return this.bindings(this.account(needId(input)).id)
      case 'automation':
        return store.automation(this.account(needId(input)).id)
      case 'test-account':
        return this.test(needId(input))
      case 'sync':
        return this.sync(needId(input))
      case 'create-account':
        return this.createAccount(input)
      case 'save-account-meta':
        return this.saveAccountMeta(input)
      case 'remove-account': {
        const id = this.account(needId(input)).id
        store.removeAccount(id)
        for (const kind of SECRET_KINDS) await this.deps.secrets.remove?.(`mailbox-${id}-${kind}`)
        return { removed: true, id }
      }
      case 'save-automation':
        return store.saveAutomation(input)
      case 'save-binding':
        return store.saveBinding(needId(input), field(input.twinId))
      case 'update-draft':
        return store.updateDraft(field(input.id), {
          subject: input.subject, body: input.body, cc: input.cc, bcc: input.bcc, sendAt: input.sendAt,
        })
      case 'delete-draft':
        store.removeDraft(field(input.id))
        return { removed: true }
      case 'send-draft':
        return this.send(field(input.id))
      case 'compose':
        return this.compose(input)
      case 'unified':
        return this.unified(input)
      case 'threads':
        return this.threads(input)
      case 'search':
        return this.searchInbox(input)
      case 'message':
        return this.readMessage(input)
      case 'folders':
        return this.folders(needId(input))
      case 'folder-messages':
        return this.folderMessages(input)
      case 'attachments':
        return this.attachments(input)
      case 'download-attachment':
        return this.downloadAttachment(input)
      case 'archive':
        return this.archive(input)
      case 'mark':
        return this.mark(input)
      case 'delete-message':
        return this.deleteMessage(input)
      case 'labels':
        return store.labels()
      case 'tag':
        return store.tagEntry(needId(input), field(input.key, 300), field(input.label, 40), input.on === true)
      case 'priority':
        store.prioritizeEntry(needId(input), field(input.key, 300), input.priority === 2 ? 2 : input.priority === 1 ? 1 : 0)
        return { ok: true }
      case 'sent':
        return store.sent(this.account(needId(input)).id)
      case 'withdraw':
        return this.withdraw(input)
      case 'tasks':
        return store.tasks(this.account(needId(input)).id)
      case 'add-task':
        return store.addTask({
          accountId: this.account(needId(input)).id,
          key: field(input.key, 300),
          title: field(input.title, 200),
          dueAt: field(input.dueAt, 40) || null,
        })
      case 'toggle-task':
        return store.toggleTask(field(input.id, 64))
      case 'remove-task':
        return { removed: store.removeTask(field(input.id, 64)) }
      case 'list-attach-dir':
        return this.listAttachDir(input)
      case 'raw':
        return this.rawMessage(input)
      case 'send-receipt':
        return this.sendReceipt(input)
      case 'rules':
        return store.rules(this.account(needId(input)).id)
      case 'save-rule': {
        const accountId = field(input.accountId, 64) || needId(input)
        return store.saveRule({ ...input, accountId: this.account(accountId).id })
      }
      case 'remove-rule':
        return { removed: store.removeRule(field(input.id)) }
      case 'templates':
        return store.templates(typeof input.accountId === 'string' && input.accountId !== '' ? this.account(input.accountId).id : null)
      case 'save-template':
        return store.saveTemplate(input)
      case 'remove-template':
        return { removed: store.removeTemplate(field(input.id)) }
      case 'contacts':
        return store.contacts()
      case 'remove-contact':
        return { removed: store.removeContact(field(input.address, 320)) }
      case 'clear-index':
        return {
          removed: store.clearIndex(
            typeof input.accountId === 'string' && input.accountId !== '' ? this.account(input.accountId).id : undefined,
          ),
        }
      default:
        throw new Error(`未知的邮箱操作：${action.slice(0, 40)}`)
    }
  }

  /** 到点的账号依次收一次，随后发到点的定时草稿；同一时刻只跑一轮。 */
  async runDue(): Promise<string[]> {
    if (this.running) return []
    const due = this.deps.store.dueAccounts(this.lastRun, Date.now())
    if (due.length === 0) {
      await this.flushScheduled().catch(() => 0)
      return []
    }
    this.running = true
    const done: string[] = []
    try {
      for (const account of due) {
        this.lastRun.set(account.id, Date.now())
        done.push(account.id)
        await this.sync(account.id).catch(() => undefined)
      }
      await this.flushScheduled().catch(() => 0)
    } finally {
      this.running = false
    }
    return done
  }

  private async bindings(accountId: string): Promise<Array<{ id: string; twinId: string; twin: { name: string } | null }>> {
    const list = this.deps.store.bindings(accountId)
    if (list.length === 0) return []
    const personas = await this.deps.personas().catch(() => [] as MailPersona[])
    return list.map((binding) => {
      const name = personas.find(persona => persona.id === binding.twinId)?.name
      return { ...binding, twin: name === undefined ? null : { name } }
    })
  }

  private account(id: string): MailAccount {
    const account = this.deps.store.account(id)
    if (account === undefined) throw new Error('账号不存在，请重新添加')
    return account
  }

  private async createAccount(input: Record<string, unknown>): Promise<MailAccount> {
    const store = this.deps.store
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const editing = typeof input.id === 'string' ? input.id : ''
    if (store.state.accounts.some(row => row.email === email && row.id !== editing)) throw new Error('该邮箱地址已添加过')
    if (editing === '' && store.state.accounts.length >= MAIL_LIMITS.accounts) throw new Error(`最多添加 ${MAIL_LIMITS.accounts} 个邮箱账号`)
    const account = store.saveAccount(input)
    const secret = typeof input.secret === 'string' ? input.secret.trim() : ''
    if (secret !== '') {
      for (const kind of SECRET_KINDS) await this.deps.secrets.set(`mailbox-${account.id}-${kind}`, secret)
    }
    return account
  }

  /** 签名、自动回复开关与每日上限：不动连接参数。 */
  private saveAccountMeta(input: Record<string, unknown>): MailAccount {
    const account = this.account(needId(input))
    const patch: Parameters<MailStore['patchAccount']>[1] = {}
    if (typeof input.signature === 'string') patch.signature = input.signature.slice(0, MAIL_LIMITS.signatureChars)
    if (typeof input.autoSend === 'boolean') patch.autoSend = input.autoSend
    if (input.autoSendDailyLimit !== undefined) {
      const limit = Math.round(Number(input.autoSendDailyLimit))
      patch.autoSendDailyLimit = Number.isFinite(limit)
        ? Math.max(0, Math.min(limit, MAIL_LIMITS.autoSendDailyLimit))
        : account.autoSendDailyLimit
    }
    this.deps.store.patchAccount(account.id, patch)
    return this.account(account.id)
  }

  private async probeIncoming(account: MailAccount): Promise<EndpointProbe> {
    if (account.imapHost === null) return { ok: false, message: '未配置收信服务器' }
    if (account.protocol === 'POP3') {
      try {
        const lines = await this.deps.channels.pop3(account)
        const greeting = await lines.read()
        lines.end()
        return greeting !== null && greeting.startsWith('+OK') ? { ok: true, message: '收信连接正常' } : { ok: false, message: 'POP3 服务未就绪' }
      } catch (error) {
        return { ok: false, message: describeMailError(error, account).message }
      }
    }
    let client: ImapClientLike | undefined
    try {
      client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
      await client.mailboxOpen('INBOX', { readOnly: true })
      return { ok: true, message: '收信连接正常' }
    } catch (error) {
      return { ok: false, message: describeMailError(error, account).message }
    } finally {
      // 登录失败后连接可能还半开着，统一登出，避免探测一次泄漏一条 IMAP 会话。
      if (client !== undefined) await client.logout().catch(() => undefined)
    }
  }

  private async probeOutgoing(account: MailAccount): Promise<EndpointProbe> {
    if (account.smtpHost === null) return { ok: false, message: '未配置发信服务器' }
    try {
      const transport = await this.deps.channels.smtp(account, await this.deps.channels.secret(account, 'outgoing'))
      await transport.verify()
      return { ok: true, message: '发信连接正常' }
    } catch (error) {
      return { ok: false, message: describeMailError(error, account).message }
    }
  }

  /** 连通性检查并把结果写进账号状态。 */
  private async test(id: string): Promise<{ incoming: boolean; incomingMessage: string; outgoing: boolean; outgoingMessage: string }> {
    const account = this.account(id)
    const incoming = await this.probeIncoming(account)
    const outgoing = await this.probeOutgoing(account)
    const failure = incoming.ok && outgoing.ok ? null : { code: 'PROBE_FAILED', message: incoming.ok ? outgoing.message : incoming.message }
    this.deps.store.recordOutcome(account.id, failure)
    return { incoming: incoming.ok, incomingMessage: incoming.message, outgoing: outgoing.ok, outgoingMessage: outgoing.message }
  }

  /** 同一账号同时只跑一轮同步，避免定时与实时收信重复生成草稿。 */
  async sync(id: string): Promise<SyncReport> {
    if (this.syncing.has(id)) return { received: 0, drafted: 0, failed: 0 }
    this.syncing.add(id)
    try {
      return await this.syncOnce(id)
    } finally {
      this.syncing.delete(id)
    }
  }

  /** 收取一个账号的新邮件，并按规则与自动化设置生成摘要、草稿或自动回复。 */
  private async syncOnce(id: string): Promise<SyncReport> {
    const store = this.deps.store
    const account = this.account(id)
    const automation = store.automation(id)
    const rules = store.rules(id).filter(rule => rule.enabled)
    const seen = new Set(store.state.records.filter(row => row.accountId === id).map(row => row.key))
    const secret = await this.deps.channels.secret(account, 'incoming')
    const markSeen = (mail: { fromAddress: string; subject: string; hasAttachments: boolean }): boolean => {
      const rule = rules.find(item => matchesRule(item, mail))
      // 跳过与自动已读都必须标记已读，否则「只处理未读」会每轮重复抓同一封。
      if (rule !== undefined && (rule.action === 'skip' || rule.action === 'auto_read')) return true
      return automation.autoRead
    }
    const options = { unreadOnly: automation.unreadOnly, limit: FETCH_LIMIT, seen, autoRead: automation.autoRead, markSeen }
    let mails: ReceivedMail[]
    try {
      mails = account.protocol === 'POP3'
        ? await receivePop3(await this.deps.channels.pop3(account), this.deps.parse, account, { ...options, secret })
        : await receiveImap(await this.deps.channels.imap(account, secret), this.deps.parse, account, options)
    } catch (error) {
      // 收信失败要落在账号状态上，让面板显示可操作的中文原因，而不是上游英文原文。
      const failure = describeMailError(error, account)
      store.recordOutcome(id, failure)
      throw new Error(failure.message)
    }
    if (mails.length > 0) {
      store.mergeIndex(id, mails.map(mail => ({
        key: mail.key,
        subject: mail.subject,
        fromAddress: mail.fromAddress,
        fromName: mail.fromName,
        receivedAt: mail.receivedAt,
        unread: mail.unread,
        hasAttachments: mail.hasAttachments,
        folder: 'INBOX',
        starred: mail.starred,
      })))
      store.touchContacts(id, mails.map(mail => ({ address: mail.fromAddress, name: mail.fromName })), new Date().toISOString())
    }
    const persona = await this.persona(id)
    const dayKey = new Date().toISOString().slice(0, 10)
    let drafted = 0
    let failed = 0
    for (const mail of mails) {
      const rule = rules.find(item => matchesRule(item, mail))
      const seenWanted = rule?.action === 'skip' || rule?.action === 'auto_read' ? true : automation.autoRead
      if (seenWanted) {
        // 标为已读的邮件在轻索引里同步成已读，否则未读数会一直虚高。
        store.mergeIndex(id, [{
          key: mail.key, subject: mail.subject, fromAddress: mail.fromAddress, fromName: mail.fromName,
          receivedAt: mail.receivedAt, unread: false, hasAttachments: mail.hasAttachments, folder: 'INBOX',
          starred: mail.starred,
        }])
      }
      if (rule?.action === 'skip') {
        store.addRecord({
          accountId: id, key: mail.key, subject: mail.subject, fromAddress: mail.fromAddress,
          action: 'RULE_SKIP', receivedAt: mail.receivedAt, status: 'skipped', summary: null, errorCode: null,
        })
        continue
      }
      const chosen = rule === undefined || rule.action === 'auto_read'
        ? automation.actions
        : rule.action === 'summary' ? ['SUMMARY'] : ['DRAFT']
      const action = chosen.join('+')
      const base = {
        accountId: id, key: mail.key, subject: mail.subject, fromAddress: mail.fromAddress,
        action, receivedAt: mail.receivedAt,
      }
      try {
        const query = `${mail.subject} ${mail.fromName}`
        const wanted = chosen.includes('DRAFT') ? await this.deps.knowledge(query).catch(() => '') : ''
        let summary: string | null = null
        if (chosen.includes('SUMMARY')) {
          summary = (await this.deps.generation.summarize(mail, persona, wanted)).slice(0, MAIL_LIMITS.summaryChars)
        }
        if (!chosen.includes('DRAFT')) {
          store.addRecord({ ...base, status: 'done', summary, errorCode: null })
          continue
        }
        const draft = await this.deps.generation.draft(mail, persona, wanted)
        const saved = store.addDraft({
          accountId: id, subject: draft.subject, body: withSignature(draft.body, account), toAddress: mail.fromAddress,
        })
        drafted += 1
        const auto = await this.tryAutoSend(store.account(id) ?? account, saved.id, mail, dayKey)
        store.addRecord({
          ...base,
          action: auto.sent ? `${action}+AUTO_SENT` : action,
          status: 'done',
          summary,
          errorCode: auto.error,
        })
      } catch (error) {
        failed += 1
        store.addRecord({ ...base, status: 'failed', summary: null, errorCode: reason(error).slice(0, 64) })
      }
    }
    const unreadCount = account.protocol === 'POP3'
      ? 0
      : store.indexEntries(id, MAIL_LIMITS.indexPerAccount)
        .filter(entry => entry.folder === 'INBOX' && entry.unread).length
    store.patchAccount(id, { unreadCount, lastSyncAt: new Date().toISOString() })
    store.recordOutcome(id, failed === 0 ? null : { code: 'GENERATE_FAILED', message: `${failed} 封邮件处理失败` })
    this.lastRun.set(id, Date.now())
    return { received: mails.length, drafted, failed }
  }

  /** 自动回复：开关、每日上限、自动邮件与同一发件人 24 小时冷却共同决定是否寄出。 */
  private async tryAutoSend(
    account: MailAccount, draftId: string, mail: ReceivedMail, dayKey: string,
  ): Promise<{ sent: boolean; error: string | null }> {
    const store = this.deps.store
    if (!account.autoSend || store.autoSendQuotaLeft(account, dayKey) <= 0) return { sent: false, error: null }
    if (AUTO_MAIL.test(mail.fromAddress) || mail.autoMail) return { sent: false, error: null }
    if (store.repliedRecently(account.id, mail.fromAddress, Date.now(), AUTO_REPLY_COOLDOWN_MS)) {
      return { sent: false, error: null }
    }
    const draft = store.draft(draftId)
    if (draft === undefined) return { sent: false, error: null }
    try {
      const secret = await this.deps.channels.secret(account, 'outgoing')
      const transport = await this.deps.channels.smtp(account, secret)
      const result = await sendViaSmtp(transport, account, {
        toAddress: draft.toAddress, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body,
        html: draft.html, readReceipt: draft.readReceipt, importance: draft.importance,
        ...(draft.attachments !== undefined && draft.attachments.length > 0 ? { attachments: draft.attachments } : {}),
      }, secret)
      store.markDraftSent(draft.id, typeof (result as { messageId?: unknown } | null)?.messageId === 'string'
        ? String((result as { messageId: string }).messageId)
        : '')
      store.markAutoSent(account.id, dayKey)
      store.recordAutoReply(account.id, mail.fromAddress, new Date().toISOString())
      return { sent: true, error: null }
    } catch (error) {
      // 自动回复失败不回滚草稿：用户仍可在草稿箱里手动发送。
      return { sent: false, error: describeMailError(error, account).message.slice(0, 64) }
    }
  }

  /**
   * 附件落到本机：普通路径直接校验存在；`remote:` 前缀（转发原邮件的附件）
   * 先把 part 下载到附件目录，再交给发信层。
   */
  private async materializeAttachments(
    account: MailAccount, list: unknown[],
  ): Promise<Array<{ path: string; name: string; size: number; type: string }>> {
    const out: Array<{ path: string; name: string; size: number; type: string }> = []
    const dir = this.deps.attachmentsDir
    for (const item of list.slice(0, 20)) {
      if (item === null || typeof item !== 'object') continue
      const file = item as Record<string, unknown>
      const path = field(file.path, 1024)
      const name = field(file.name, 120) || '附件'
      const type = field(file.type, 120) || 'application/octet-stream'
      if (path.startsWith('remote:')) {
        if (dir === undefined || account.protocol === 'POP3') continue
        const [, accountId, folder, key, part] = path.split(':')
        if (accountId !== account.id || folder === undefined || key === undefined || part === undefined) continue
        const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
        try {
          const content = await downloadAttachmentPart(client, key, folder, part)
          if (content.byteLength > MAX_ATTACHMENT_BYTES) continue
          const targetDir = join(dir, account.id, 'forward')
          mkdirSync(targetDir, { recursive: true })
          const safe = name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 100)
          const target = join(targetDir, `${Date.now()}-${safe}`)
          writeFileSync(target, content)
          out.push({ path: target, name, size: content.byteLength, type })
        } catch {
          // 单个附件失败不阻断写信，其余附件照常带上。
        } finally {
          await client.logout().catch(() => undefined)
        }
        continue
      }
      out.push({ path, name, size: Number(file.size) || 0, type })
    }
    return out
  }

  /** 写信：存本地草稿或立即发出；定时发送由 sendAt 表示。 */
  private async compose(input: Record<string, unknown>): Promise<MailDraft & { serverDraftError?: string }> {
    const accountId = field(input.accountId, 64) || field(input.id, 64)
    if (accountId === '') throw new Error('请先选择一个邮箱账号')
    const account = this.account(accountId)
    const to = field(input.to, 320)
    if (to === '') throw new Error('请填写收件人')
    const subject = field(input.subject, MAIL_LIMITS.subjectChars)
    const rawBody = typeof input.body === 'string' ? input.body.slice(0, MAIL_LIMITS.draftBodyChars) : ''
    const body = input.useSignature === false ? rawBody : withSignature(rawBody, account)
    const scheduleAt = field(input.scheduleAt, 40)
    if (scheduleAt !== '') {
      const at = Date.parse(scheduleAt)
      if (!Number.isFinite(at)) throw new Error('定时发送时间格式不正确')
      if (at <= Date.now()) throw new Error('定时发送时间需要晚于当前时间')
    }
    const draft = this.deps.store.addDraft({
      accountId: account.id,
      subject: subject || '（无主题）',
      body,
      toAddress: to,
      cc: field(input.cc, 320),
      bcc: field(input.bcc, 320),
      sendAt: scheduleAt === '' ? null : scheduleAt,
      html: input.html === true,
      stationery: field(input.stationery, 40),
      readReceipt: input.readReceipt === true,
      importance: input.importance === 'high' ? 'high' : input.importance === 'low' ? 'low' : 'normal',
      attachments: await this.materializeAttachments(account, Array.isArray(input.attachments) ? input.attachments : []),
    })
    if (input.sendNow === true) {
      await this.send(draft.id)
      return this.deps.store.draft(draft.id) ?? draft
    }
    if (input.serverDraft !== true || account.protocol !== 'IMAP') return draft
    // 同时存一份服务器草稿箱：失败不影响本地草稿，只把原因带回面板。
    try {
      const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
      try {
        const folders = await listFolders(client)
        const target = findDraftsFolder(folders)
        if (target === undefined) throw new Error('未找到草稿箱文件夹')
        const raw = buildDraftRaw(
          { name: account.name, address: account.email },
          { to, cc: field(input.cc, 320), subject: subject || '（无主题）', body },
        )
        await appendDraft(client, target.path, raw)
      } finally {
        await client.logout().catch(() => undefined)
      }
      return draft
    } catch (error) {
      return { ...draft, serverDraftError: describeMailError(error, account).message }
    }
  }

  /** 发出到点的定时草稿；失败时清掉定时，避免每分钟重试。 */
  private async flushScheduled(now = Date.now()): Promise<number> {
    const store = this.deps.store
    let sent = 0
    for (const draft of store.dueDrafts(now)) {
      try {
        await this.send(draft.id)
        sent += 1
      } catch (error) {
        store.updateDraft(draft.id, { sendAt: null })
        const account = store.account(draft.accountId)
        if (account !== undefined) {
          store.recordOutcome(account.id, { code: 'SCHEDULE_FAILED', message: reason(error) })
        }
      }
    }
    return sent
  }

  /** 统一收件箱：来自轻索引的邮件头，按时间倒序。 */
  private unified(input: Record<string, unknown>): Array<Record<string, unknown>> {
    const store = this.deps.store
    const accountId = typeof input.accountId === 'string' && input.accountId !== '' ? this.account(input.accountId).id : null
    const offset = Math.max(0, Math.floor(Number(input.offset) || 0))
    return store.indexEntries(accountId, positive(input.limit, UNIFIED_LIMIT), offset, field(input.query, 120))
      .map(entry => ({ ...entry, accountName: store.state.accounts.find(row => row.id === entry.accountId)?.name ?? '' }))
  }

  /** 会话视图：同发件人 + 去掉 Re/Fwd 前缀的主题归为一组。 */
  private threads(input: Record<string, unknown>): Array<Record<string, unknown>> {
    const limit = positive(input.limit, 100)
    const rows = this.unified({ ...input, limit }) as Array<{
      accountId: string
      accountName: string
      key: string
      subject: string
      fromAddress: string
      fromName: string
      receivedAt: string
      unread: boolean
      hasAttachments: boolean
      folder: string
    }>
    const groups = new Map<string, {
      threadKey: string
      subject: string
      fromAddress: string
      fromName: string
      accountId: string
      accountName: string
      count: number
      unread: boolean
      lastAt: string
      items: typeof rows
    }>()
    for (const row of rows) {
      const subject = normalizeSubject(row.subject)
      const threadKey = `${row.fromAddress}|${subject}`
      const current = groups.get(threadKey)
      if (current === undefined) {
        groups.set(threadKey, {
          threadKey, subject: row.subject, fromAddress: row.fromAddress, fromName: row.fromName,
          accountId: row.accountId, accountName: row.accountName, count: 1, unread: row.unread,
          lastAt: row.receivedAt, items: [row],
        })
        continue
      }
      current.count += 1
      current.unread = current.unread || row.unread
      if (Date.parse(row.receivedAt) > Date.parse(current.lastAt)) current.lastAt = row.receivedAt
      current.items.push(row)
    }
    return [...groups.values()]
      .map(group => ({
        ...group,
        items: [...group.items]
          .sort((left, right) => Date.parse(right.receivedAt) - Date.parse(left.receivedAt))
          .slice(0, 5),
      }))
      .sort((left, right) => Date.parse(right.lastAt) - Date.parse(left.lastAt))
      .slice(0, positive(input.pageSize, 30))
  }

  /** 本地搜索：主题、发件人地址与名称的模糊匹配。 */
  private searchInbox(input: Record<string, unknown>): Array<Record<string, unknown>> {
    const query = field(input.query, 120)
    if (query === '') throw new Error('请输入搜索关键词')
    return this.unified({ ...input, query, limit: positive(input.limit, 50) })
  }

  /** 实时读取一封邮件的正文；正文只在这次响应里出现。 */
  private async readMessage(input: Record<string, unknown>): Promise<
    ReceivedMail & { accountId: string; accountName: string; folder: string }
  > {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号请在「立即收信」后查看处理记录')
    const key = field(input.key, 300)
    if (key === '') throw new Error('缺少邮件标识')
    const folder = field(input.folder, 80) || 'INBOX'
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      const mail = await readByKey(client, this.deps.parse, key, folder)
      return { ...mail, accountId: account.id, accountName: account.name, folder }
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /** 浏览任意文件夹的最近邮件。 */
  private async folderMessages(input: Record<string, unknown>): Promise<ReceivedMail[]> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号没有文件夹')
    const folder = field(input.folder, 120)
    if (folder === '') throw new Error('请选择文件夹')
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      return await listFolderMessages(client, this.deps.parse, folder, positive(input.limit, 20))
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /** 一封邮件的附件清单。 */
  private async attachments(input: Record<string, unknown>): Promise<ReturnType<typeof attachmentPartsOf>> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号不支持附件下载')
    const key = field(input.key, 300)
    if (key === '') throw new Error('缺少邮件标识')
    const folder = field(input.folder, 80) || 'INBOX'
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      return await listAttachments(client, key, folder)
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /** 下载一个附件到插件数据目录；文件名做成安全片段。 */
  private async downloadAttachment(input: Record<string, unknown>): Promise<{ path: string; bytes: number }> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号不支持附件下载')
    const dir = this.deps.attachmentsDir
    if (dir === undefined) throw new Error('插件没有配置附件目录')
    const key = field(input.key, 300)
    const part = field(input.part, 40)
    if (key === '' || part === '') throw new Error('缺少邮件标识或附件片段')
    const folder = field(input.folder, 80) || 'INBOX'
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    let content: Uint8Array
    try {
      content = await downloadAttachmentPart(client, key, folder, part)
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
    if (content.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(`附件超过 ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB 上限，已拒绝落盘`)
    }
    const safeName = (field(input.name, 120) || `part-${part}`)
      .replace(/[\\/:*?"<>|]/g, '_').replace(/\.{2,}/g, '.').slice(0, 100)
    const safeKey = key.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
    const targetDir = join(dir, account.id, safeKey)
    mkdirSync(targetDir, { recursive: true })
    const target = join(targetDir, safeName)
    writeFileSync(target, content)
    return { path: target, bytes: content.byteLength }
  }

  /** 服务端文件夹列表：只有 IMAP 支持。 */
  private async folders(id: string): Promise<MailFolder[]> {
    const account = this.account(id)
    if (account.protocol === 'POP3') throw new Error('POP3 账号没有文件夹')
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      return await listFolders(client)
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /** 把一封邮件移到目标文件夹（归档）；索引同步移除该行。 */
  private async archive(input: Record<string, unknown>): Promise<{ moved: boolean }> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号不支持移动邮件')
    const key = field(input.key, 300)
    const to = field(input.to, 120)
    if (key === '') throw new Error('缺少邮件标识')
    if (to === '') throw new Error('请选择目标文件夹')
    const from = field(input.folder, 80) || 'INBOX'
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      await moveByKey(client, key, from, to)
      this.deps.store.dropIndexEntry(account.id, key)
      return { moved: true }
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /** 标记已读/未读或星标：先改服务器，成功后再改本地索引。 */
  private async mark(input: Record<string, unknown>): Promise<{ unread: boolean; starred: boolean }> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号不支持邮件标记')
    const key = field(input.key, 300)
    if (key === '') throw new Error('缺少邮件标识')
    const folder = field(input.folder, 120) || 'INBOX'
    const flag = input.flag === 'starred' ? '\\Flagged' : '\\Seen'
    // value 是目标状态：read=true 表示想要已读（加 \Seen），starred=true 表示想要星标（加 \Flagged）。
    const on = input.value === true
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      await setFlagByKey(client, key, folder, flag, on)
      const patch = flag === '\\Seen' ? { unread: !on } : { starred: on }
      this.deps.store.patchIndexEntry(account.id, key, patch)
      const entry = this.deps.store.indexEntries(account.id, MAIL_LIMITS.indexPerAccount).find(row => row.key === key)
      return { unread: entry?.unread ?? false, starred: entry?.starred ?? false }
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /** 删除一封邮件：优先移入回收站，没有回收站则永久删除。 */
  private async deleteMessage(input: Record<string, unknown>): Promise<{ deleted: boolean; mode: 'moved' | 'expunged' }> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号不支持删除服务器邮件')
    const key = field(input.key, 300)
    if (key === '') throw new Error('缺少邮件标识')
    const folder = field(input.folder, 120) || 'INBOX'
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      const folders = await listFolders(client).catch(() => [] as MailFolder[])
      const trash = folders.find(row => /^\\?trash$/i.test((row.specialUse ?? '').replace(/^\\/, '')))
        ?? folders.find(row => /trash|deleted|垃圾|已删除/i.test(`${row.name} ${row.path}`))
      const mode = await deleteByKey(client, key, folder, trash?.path ?? '')
      this.deps.store.dropIndexEntry(account.id, key)
      return { deleted: true, mode }
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /** 列出目录里可作附件的文件；路径由用户在宿主目录选择器里选定。 */
  private listAttachDir(input: Record<string, unknown>): Array<{ path: string; name: string; size: number; type: string }> {
    const dir = field(input.dir, 1024)
    if (dir === '') throw new Error('请选择附件目录')
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      throw new Error('目录不存在或无法读取')
    }
    const files: Array<{ path: string; name: string; size: number; type: string }> = []
    for (const name of entries.slice(0, 500)) {
      const path = join(dir, name)
      try {
        const stat = statSync(path)
        if (!stat.isFile() || stat.size > MAX_ATTACHMENT_BYTES) continue
        const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
        files.push({ path, name, size: stat.size, type: MIME_BY_EXT[ext] ?? 'application/octet-stream' })
      } catch {
        // 单个文件读不到就跳过，不影响其它文件。
      }
    }
    return files.sort((left, right) => left.name.localeCompare(right.name)).slice(0, 200)
  }

  /** 原文视图：完整邮件头 + 纯文本，便于排查退信与反垃圾问题。 */
  private async rawMessage(input: Record<string, unknown>): Promise<{ headers: Record<string, string>; text: string }> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号不支持查看原文')
    const key = field(input.key, 300)
    if (key === '') throw new Error('缺少邮件标识')
    const folder = field(input.folder, 120) || 'INBOX'
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      const mail = await readByKey(client, this.deps.parse, key, folder)
      return {
        headers: {
          From: `${mail.fromName} <${mail.fromAddress}>`,
          Subject: mail.subject,
          Date: mail.receivedAt,
          MessageId: mail.key,
          Folder: folder,
          Attachments: mail.hasAttachments ? 'yes' : 'no',
        },
        text: mail.text,
      }
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /** 回应阅读收条请求：给原发件人回一封标准 MDN 回执。 */
  private async sendReceipt(input: Record<string, unknown>): Promise<{ sent: boolean }> {
    const account = this.account(needId(input))
    const to = field(input.to, 320)
    const subject = field(input.subject, MAIL_LIMITS.subjectChars)
    if (to === '') throw new Error('缺少收条收件人')
    const secret = await this.deps.channels.secret(account, 'outgoing')
    const transport = await this.deps.channels.smtp(account, secret)
    const body = [
      '这是一封阅读收条。',
      '',
      `您的邮件「${subject}」已被阅读。`,
      `阅读时间：${new Date().toLocaleString()}`,
      `阅读客户端：AWBotDSH AI 邮箱`,
    ].join('\n')
    try {
      await sendViaSmtp(transport, account, {
        toAddress: to,
        subject: `已读：${subject || '（无主题）'}`,
        body,
      }, secret)
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    }
    return { sent: true }
  }

  /**
   * 撤回一封已发送邮件：服务器支持 IMAP 时把原件从已发送移回草稿箱，
   * 本地草稿恢复为可编辑。已投递的邮件无法从收件人处收回，这一点如实返回。
   */
  private async withdraw(input: Record<string, unknown>): Promise<{ withdrawn: boolean; server: boolean; note: string }> {
    const store = this.deps.store
    const draft = store.draft(field(input.id, 64))
    if (draft === undefined) throw new Error('草稿不存在')
    if (draft.status !== 'SENT') throw new Error('只有已发送的邮件可以撤回')
    const account = this.account(draft.accountId)
    let server = false
    if (account.protocol === 'IMAP' && draft.messageId !== '') {
      const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
      try {
        const folders = await listFolders(client)
        const sentFolder = findSentFolder(folders)
        const draftsFolder = findDraftsFolder(folders)
        if (sentFolder !== undefined && draftsFolder !== undefined) {
          await moveByKey(client, `mid:${draft.messageId}`, sentFolder.path, draftsFolder.path)
          server = true
        }
      } catch {
        // 服务器撤回是尽力而为：失败不影响本地恢复为草稿。
      } finally {
        await client.logout().catch(() => undefined)
      }
    }
    store.withdrawDraft(draft.id)
    return {
      withdrawn: true, server,
      note: server ? '已从服务器已发送文件夹撤回并恢复到草稿箱' : '已在本地恢复为草稿；服务器副本未能撤回，收件人可能已经收到',
    }
  }

  private async persona(id: string): Promise<MailPersona | null> {
    const [binding] = this.deps.store.bindings(id)
    if (binding === undefined) return null
    const personas = await this.deps.personas().catch(() => [] as MailPersona[])
    return personas.find(persona => persona.id === binding.twinId) ?? null
  }

  /** 用户确认后的发信；成功后草稿标记已发送。 */
  private async send(id: string): Promise<{ sent: boolean }> {
    const store = this.deps.store
    const draft = store.draft(id)
    if (draft === undefined) throw new Error('草稿不存在')
    const account = this.account(draft.accountId)
    const secret = await this.deps.channels.secret(account, 'outgoing')
    const transport = await this.deps.channels.smtp(account, secret)
    let result: unknown
    try {
      result = await sendViaSmtp(transport, account, {
        toAddress: draft.toAddress, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body,
        html: draft.html, readReceipt: draft.readReceipt, importance: draft.importance,
        ...(draft.attachments !== undefined && draft.attachments.length > 0 ? { attachments: draft.attachments } : {}),
      }, secret)
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    }
    const messageId = typeof (result as { messageId?: unknown } | null)?.messageId === 'string'
      ? String((result as { messageId: string }).messageId)
      : ''
    store.markDraftSent(id, messageId)
    return { sent: true }
  }
}

/** 解析原始邮件；空正文直接按空结果处理，避免把零字节喂给解析器。 */
export function parseWith(parse: (raw: Uint8Array) => Promise<ParsedMessage>): MessageParser {
  return async raw => (raw.byteLength === 0 ? { subject: '', from: null } : parse(raw))
}
