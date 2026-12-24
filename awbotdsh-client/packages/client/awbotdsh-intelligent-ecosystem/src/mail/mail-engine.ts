/**
 * AI 邮箱的本地编排：面板动作入口、按自动化设置收信、用宿主模型与本地知识库生成摘要与草稿。
 *
 * 协议、凭据、解析、模型与知识库都以参数注入，本模块只做决定与落盘，不碰网络也不碰 ctx。
 * 发送永远由用户点「发送」或到点的定时/显式开启的自动回复触发：默认只生成草稿。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-engine
 */

import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describeMailError } from './mail-errors.ts'
import {
  appendDraft, appendSent, attachmentPartsOf, buildDraftRaw, createFolder, deleteByKey, deleteFolder,
  downloadAttachmentPart, exportRawMessage, findDraftsFolder, findSentFolder, listAttachments, listFolderMessages,
  listFolders, moveByKey, moveToJunk, notJunk, readByKey, receiveImap, receivePop3, renameFolder, searchImap,
  sendViaSmtp, setFlagByKey,
  type ImapClientLike, type MailFolder, type MessageParser, type ParsedMessage, type PopLines,
  type ReceivedMail, type SmtpTransportLike,
} from './mail-net.ts'
import {
  MAIL_LIMITS, type MailAccount, type MailDraft, type MailRule, type MailStore,
} from './mail-state.ts'
import {
  briefingPrompt, campaignPrompt, cleanPrompt, digestPrompt, extractHtml, htmlMailPrompt, parseAiRules, parseCampaign,
  parseCleanDecisions, parseSplitViews, rulesPrompt, sanitizeGeneratedHtml, splitPrompt, stylePrompt,
  type AiRuleDraft, type CampaignEmail, type SplitView,
} from './mail-ai.ts'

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

/** 一次生成要额外带上的用户设置：提示词与技能包正文。 */
export interface GenerationStyle {
  /** 用户附加的回复提示词。 */
  instruction?: string
  /** 技能包名称与正文，拼进系统提示。 */
  skills?: Array<{ name: string; content: string }>
  /** 本次使用的模型；省略时用客户端默认文本模型。 */
  model?: { provider: string; model: string }
}

/** 摘要与草稿的生成器。 */
export interface MailGeneration {
  summarize(mail: ReceivedMail, persona: MailPersona | null, knowledge: string, style?: GenerationStyle): Promise<string>
  draft(mail: ReceivedMail, persona: MailPersona | null, knowledge: string, style?: GenerationStyle): Promise<{ subject: string; body: string }>
  /** 从草稿修改里提炼可复用记忆；宿主没有模型时返回空数组。 */
  learn?(prompt: string): Promise<Array<{ content: string; kind: 'fact' | 'procedure' }>>
  /** 通用纯文本补全：AI 规则、拆分、清理、摘要与风格学习共用。 */
  ask?(system: string, prompt: string): Promise<string>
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
  /** 读取技能包正文；宿主没有技能服务时缺省。 */
  skill?(name: string): Promise<string>
  /** 列出可用技能包（名称与说明），供自动回复设置选择。 */
  listSkills?(): Promise<Array<{ name: string; description: string }>>
  /** 宿主自动化任务（Schedule）的管理面；缺席时无法把收信放进自动任务。 */
  schedule?: {
    create(request: {
      title: string
      prompt: string
      timing: { readonly kind: 'cron'; readonly cron: { readonly expression: string; readonly time_zone: string } }
    }): Promise<{ id: string }>
    edit(request: { id: string; action: 'delete'; expectedUpdatedAt?: string | null }): Promise<unknown>
  }
  /** 附件保存目录；缺省时拒绝下载，避免把附件写到未知位置。 */
  attachmentsDir?: string
  /** 邮件数据目录：本地保存的原文在它的 local 子目录下；缺省时该账号不保存原文。 */
  dataDir?: string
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
      case 'skills':
        return this.deps.listSkills === undefined ? [] : await this.deps.listSkills()
      case 'schedule-sync':
        return this.scheduleSync(input)
      case 'test-account':
        return this.test(needId(input))
      case 'sync':
        return this.sync(needId(input))
      case 'sync-all':
        return this.syncAll()
      case 'create-account':
        return this.createAccount(input)
      case 'save-account-meta':
        return this.saveAccountMeta(input)
      case 'toggle-account':
        return this.toggleAccount(input)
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
          inReplyTo: input.inReplyTo, references: input.references,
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
      case 'create-folder':
        return this.mutateFolder('create', input)
      case 'rename-folder':
        return this.mutateFolder('rename', input)
      case 'delete-folder':
        return this.mutateFolder('delete', input)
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
      case 'junk':
        return this.setJunk(input, true)
      case 'not-junk':
        return this.setJunk(input, false)
      case 'export-message':
        return this.exportMessage(input)
      case 'labels':
        return store.labels()
      case 'memories':
        return store.allMemories(this.account(needId(input)).id)
      case 'remove-memory':
        return { removed: store.removeMemory(field(input.id, 64)) }
      case 'learn-from-edit':
        return this.learnFromEdit(input)
      case 'ai-rule':
        return this.aiRule(input)
      case 'ai-split':
        return this.aiSplit(input)
      case 'ai-clean':
        return this.aiClean(input)
      case 'ai-digest':
        return this.aiDigest(input)
      case 'ai-style':
        return this.aiStyle(input)
      case 'ai-briefing':
        return this.aiBriefing(input)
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
      case 'contact-groups':
        return store.contactGroups()
      case 'set-contact-group':
        return store.setContactGroup(field(input.address, 320), field(input.group, 40))
      case 'blocked-recipients':
        return store.blockedRecipients()
      case 'block-recipient':
        return store.addBlocked(field(input.address, 320), 'manual', field(input.note, 200))
      case 'unblock-recipient':
        return { removed: store.removeBlocked(field(input.address, 320)) }
      case 'ai-html':
        return this.aiHtml(input)
      case 'ai-campaign':
        return this.aiCampaign(input)
      case 'clear-index':
        return {
          removed: store.clearIndex(
            typeof input.accountId === 'string' && input.accountId !== '' ? this.account(input.accountId).id : undefined,
          ),
        }
      case 'local-mails':
        return store.localMails(typeof input.accountId === 'string' && input.accountId !== '' ? input.accountId : null)
      case 'read-local-mail':
        return this.readLocalMail(input)
      case 'export-local-mail':
        return this.exportLocalMail(input)
      case 'remove-local-mail':
        return this.removeLocalMail(input)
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
    if (typeof input.keepLocal === 'boolean') patch.keepLocal = input.keepLocal
    if (input.autoSendDailyLimit !== undefined) {
      const limit = Math.round(Number(input.autoSendDailyLimit))
      patch.autoSendDailyLimit = Number.isFinite(limit)
        ? Math.max(0, Math.min(limit, MAIL_LIMITS.autoSendDailyLimit))
        : account.autoSendDailyLimit
    }
    this.deps.store.patchAccount(account.id, patch)
    return this.account(account.id)
  }

  /** 启用/停用一个账号：停用后定时与实时收信都不再处理它（见 `dueAccounts`）。 */
  private toggleAccount(input: Record<string, unknown>): MailAccount {
    const account = this.account(needId(input))
    if (typeof input.enabled !== 'boolean') throw new Error('缺少启用状态（enabled 必须是布尔值）')
    this.deps.store.patchAccount(account.id, { enabled: input.enabled })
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

  /**
   * 同步全部启用账号并逐个报告结果：一个账号失败不阻断其余账号。
   * @returns 每个账号的收信结果与失败原因。
   */
  async syncAll(): Promise<Array<{ id: string; name: string; report: SyncReport; error: string | null }>> {
    const out: Array<{ id: string; name: string; report: SyncReport; error: string | null }> = []
    for (const account of this.deps.store.state.accounts) {
      if (!account.enabled || account.imapHost === null) continue
      try {
        const report = await this.sync(account.id)
        out.push({ id: account.id, name: account.name, report, error: null })
      } catch (error) {
        out.push({ id: account.id, name: account.name, report: { received: 0, drafted: 0, failed: 0 }, error: reason(error) })
      }
    }
    return out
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
    let client: ImapClientLike | undefined
    try {
      if (account.protocol === 'POP3') {
        mails = await receivePop3(await this.deps.channels.pop3(account), this.deps.parse, account, { ...options, secret })
      } else {
        client = await this.deps.channels.imap(account, secret)
        mails = await receiveImap(client, this.deps.parse, account, options)
      }
    } catch (error) {
      // 收信失败要落在账号状态上，让面板显示可操作的中文原因，而不是上游英文原文。
      const failure = describeMailError(error, account)
      store.recordOutcome(id, failure)
      throw new Error(failure.message)
    } finally {
      // 定时与实时收信每分钟都可能跑一轮：不登出就会不断累积 IMAP 会话。
      await client?.logout().catch(() => undefined)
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
    // 本地保存：原文写盘，服务器副本移入已删除文件夹。失败的邮件保持服务器原样并记下原因。
    if (mails.length > 0 && account.keepLocal) await this.keepMailsLocal(account, mails, client)
    const persona = await this.persona(id)
    // 技能包正文在每轮开始读一次；缺失或读取失败只跳过该技能。
    const style: GenerationStyle = {}
    if (automation.instruction.trim() !== '') style.instruction = automation.instruction.trim()
    if (automation.skills.length > 0 && this.deps.skill !== undefined) {
      const loaded = await Promise.all(automation.skills.map(async name => {
        const content = await this.deps.skill?.(name).catch(() => '')
        return content === undefined || content.trim() === '' ? null : { name, content: content.slice(0, 4000) }
      }))
      const skills = loaded.filter((item): item is { name: string; content: string } => item !== null)
      if (skills.length > 0) style.skills = skills
    }
    if (automation.model && automation.model.provider && automation.model.model) style.model = automation.model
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
      // 移动/标签/删除/转发是服务器动作：执行后不再生成摘要或草稿。
      if (rule !== undefined && ['move', 'label', 'delete', 'forward'].includes(rule.action)) {
        const outcome = await this.applyRuleAction(account, mail, rule)
        store.addRecord({
          accountId: id, key: mail.key, subject: mail.subject, fromAddress: mail.fromAddress,
          action: `RULE_${rule.action.toUpperCase()}`,
          receivedAt: mail.receivedAt, status: outcome.ok ? 'done' : 'failed',
          summary: outcome.detail, errorCode: outcome.ok ? null : outcome.detail.slice(0, 64),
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
          summary = (await this.deps.generation.summarize(mail, persona, wanted, style)).slice(0, MAIL_LIMITS.summaryChars)
        }
        if (!chosen.includes('DRAFT')) {
          store.addRecord({ ...base, status: 'done', summary, errorCode: null })
          continue
        }
        // 学到的记忆按发件人取：全局、域名、具体地址，越具体越靠前。
        const memories = store.memoriesFor(id, mail.fromAddress)
        const styled: GenerationStyle = memories.length === 0
          ? style
          : { ...style, instruction: [style.instruction ?? '', `已知事实与偏好：\n${memories.map(row => `- ${row.content}`).join('\n')}`].filter(Boolean).join('\n') }
        const draft = await this.deps.generation.draft(mail, persona, wanted, styled)
        const saved = store.addDraft({
          accountId: id, subject: draft.subject, body: withSignature(draft.body, account), toAddress: mail.fromAddress,
          // 原样保留 AI 文本与来信，发送时对比用户修改来学习记忆。
          aiOriginal: draft.body,
          sourceText: mail.text.slice(0, 4000),
        })
        drafted += 1
        const auto = await this.tryAutoSend(
          store.account(id) ?? account, saved.id, mail, dayKey, automation.replyMode === 'send')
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

  /**
   * 本地保存模式：把每封收到的邮件原文写成 .eml，再把服务器副本移入已删除文件夹。   *
   * 顺序固定为「先落盘、后删云端」：删除失败时服务器仍保留原邮件，下一轮会重试；
   * 写盘失败时不动服务器。单封失败只记一条失败记录，不影响其他邮件与本轮收信。
   * @param account - 邮件所属账号。
   * @param mails - 本轮收到的邮件（含原文）。
   * @param client - 已连接的 IMAP 客户端；POP3 账号没有文件夹，只在落盘后关闭。
   */
  private async keepMailsLocal(account: MailAccount, mails: ReceivedMail[], client: ImapClientLike | undefined): Promise<void> {
    const store = this.deps.store
    const dir = this.deps.dataDir
    const localDir = dir === undefined ? '' : join(dir, 'mailbox', 'local')
    const trashOf = async (): Promise<string> => {
      if (client === undefined) return ''
      const folders = await listFolders(client).catch(() => [] as MailFolder[])
      const trash = folders.find(row => /^\\?trash$/i.test((row.specialUse ?? '').replace(/^\\/, '')))
        ?? folders.find(row => /trash|deleted|垃圾|已删除/i.test(`${row.name} ${row.path}`))
      return trash?.path ?? ''
    }
    const trash = mails.length > 0 ? await trashOf() : ''
    for (const mail of mails) {
      try {
        if (localDir === '' || mail.raw === undefined) throw new Error('缺少邮件数据目录或原文，无法保存到本地')
        mkdirSync(localDir, { recursive: true })
        const file = `${account.id}-${mail.key.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.eml`
        writeFileSync(join(localDir, file), mail.raw)
        store.addLocalMail({
          accountId: account.id, key: mail.key, subject: mail.subject, fromAddress: mail.fromAddress,
          fromName: mail.fromName, receivedAt: mail.receivedAt, folder: 'INBOX', file,
        })
        if (client !== undefined) await deleteByKey(client, mail.key, 'INBOX', trash)
        store.addRecord({
          accountId: account.id, key: mail.key, subject: mail.subject, fromAddress: mail.fromAddress,
          action: 'KEEP_LOCAL', receivedAt: mail.receivedAt, status: 'done',
          summary: client === undefined ? '已保存到本地' : trash !== '' ? '已保存到本地，服务器副本移入已删除' : '已保存到本地，服务器副本已删除',
          errorCode: null,
        })
      } catch (error) {
        store.addRecord({
          accountId: account.id, key: mail.key, subject: mail.subject, fromAddress: mail.fromAddress,
          action: 'KEEP_LOCAL', receivedAt: mail.receivedAt, status: 'failed',
          summary: null, errorCode: reason(error).slice(0, 64),
        })
      }
    }
  }

  /** 本地保存邮件的目录；未配置数据目录时为空。 */
  private localMailDir(): string {
    return this.deps.dataDir === undefined ? '' : join(this.deps.dataDir, 'mailbox', 'local')
  }

  /** 按账号 + 去重键找出本地保存的文件路径。 */
  private localMailFile(input: Record<string, unknown>): { entry: ReturnType<MailStore['localMail']> & object; path: string } {
    const dir = this.localMailDir()
    if (dir === '') throw new Error('未配置邮件数据目录')
    const accountId = this.account(needId(input)).id
    const key = field(input.key, 300)
    const entry = this.deps.store.localMail(accountId, key)
    if (entry === undefined) throw new Error('本地没有保存这封邮件')
    return { entry, path: join(dir, entry.file) }
  }

  /** 读取一封本地保存的邮件原文（纯文本，供面板预览）。 */
  private readLocalMail(input: Record<string, unknown>): { subject: string; fromAddress: string; receivedAt: string; text: string } {
    const { entry, path } = this.localMailFile(input)
    const text = readFileSync(path, 'utf8').slice(0, MAIL_LIMITS.htmlBodyChars)
    return { subject: entry.subject, fromAddress: entry.fromAddress, receivedAt: entry.receivedAt, text }
  }

  /** 导出一封本地保存的邮件：返回文件名与 base64，面板转成下载。 */
  private exportLocalMail(input: Record<string, unknown>): { name: string; base64: string } {
    const { entry, path } = this.localMailFile(input)
    const subject = (entry.subject || 'mail').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80)
    return { name: `${subject || 'mail'}.eml`, base64: readFileSync(path).toString('base64') }
  }

  /** 删除一封本地保存的邮件：先删文件再删索引，索引留着会指向不存在的文件。 */
  private removeLocalMail(input: Record<string, unknown>): { removed: boolean } {
    const { entry, path } = this.localMailFile(input)
    rmSync(path, { force: true })
    this.deps.store.removeLocalMail(entry.accountId, entry.key)
    return { removed: true }
  }

  /** 自动回复：开关、每日上限、自动邮件与同一发件人 24 小时冷却共同决定是否寄出。 */
  private async tryAutoSend(
    account: MailAccount, draftId: string, mail: ReceivedMail, dayKey: string, allowAutoSend = false,
  ): Promise<{ sent: boolean; error: string | null }> {
    const store = this.deps.store
    if ((!account.autoSend && !allowAutoSend) || store.autoSendQuotaLeft(account, dayKey) <= 0) return { sent: false, error: null }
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
        ...(draft.inReplyTo !== undefined ? { inReplyTo: draft.inReplyTo } : {}),
        ...(draft.references !== undefined ? { references: draft.references } : {}),
        ...(draft.attachments !== undefined && draft.attachments.length > 0 ? { attachments: draft.attachments } : {}),
      }, secret)
      store.markDraftSent(draft.id, typeof (result as { messageId?: unknown } | null)?.messageId === 'string'
        ? String((result as { messageId: string }).messageId)
        : '')
      store.markAutoSent(account.id, dayKey)
      store.recordAutoReply(account.id, mail.fromAddress, new Date().toISOString())
      // 已发送副本是尽力而为：保存失败不回滚自动回复。
      await this.saveSentCopy(account, draft)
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
      inReplyTo: field(input.inReplyTo, 300),
      references: field(input.references, 1000),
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
          {
            to, cc: field(input.cc, 320), subject: subject || '（无主题）', body,
            html: input.html === true,
            inReplyTo: field(input.inReplyTo, 300),
            references: field(input.references, 1000),
          },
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
      .map((group) => {
        const items = [...group.items]
          .sort((left, right) => Date.parse(right.receivedAt) - Date.parse(left.receivedAt))
        const latest = items[0]
        // 会话状态：我们最后发过信就是等待对方，否则对方最新一封未读就是待回复。
        const lastSent = this.deps.store.state.drafts
          .filter(draft => draft.status === 'SENT' && draft.accountId === group.accountId
            && normalizeSubject(draft.subject) === normalizeSubject(group.subject))
          .sort((left, right) => Date.parse(right.sentAt ?? right.createdAt) - Date.parse(left.sentAt ?? left.createdAt))[0]
        const sentLater = lastSent !== undefined && latest !== undefined
          && Date.parse(lastSent.sentAt ?? lastSent.createdAt) >= Date.parse(latest.receivedAt)
        const status: 'toReply' | 'awaiting' | 'fyi' = sentLater
          ? 'awaiting'
          : latest?.unread === true ? 'toReply' : 'fyi'
        return { ...group, items: items.slice(0, 5), status }
      })
      .sort((left, right) => Date.parse(right.lastAt) - Date.parse(left.lastAt))
      .slice(0, positive(input.pageSize, 30))
  }

  /** 本地搜索：主题、发件人地址与名称的模糊匹配。 */
  private async searchInbox(input: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
    const query = field(input.query, 120)
    if (query === '') throw new Error('请输入搜索关键词')
    const local = this.unified({ ...input, query, limit: positive(input.limit, 50) })
    // IMAP 账号再做一次服务端搜索（含正文）；失败只保留本地结果，不让搜索整体报错。
    const accountId = typeof input.accountId === 'string' && input.accountId !== '' ? input.accountId : ''
    const account = accountId === '' ? undefined : this.deps.store.account(accountId)
    if (account === undefined || account.protocol !== 'IMAP' || account.imapHost === null) return local
    try {
      const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
      try {
        const server = await searchImap(client, query, positive(input.limit, 50))
        const seen = new Set(local.map(row => String((row as { key?: unknown }).key ?? '')))
        for (const row of server) {
          if (seen.has(row.key)) continue
          local.push({ ...row, accountId: account.id, accountName: account.name, hasAttachments: false, folder: 'INBOX' })
        }
      } finally {
        await client.logout().catch(() => undefined)
      }
    } catch {
      // 服务器搜索不可用时沿用本地结果。
    }
    return local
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

  /**
   * 新建、重命名或删除一个文件夹，随后返回刷新后的文件夹列表。
   * 收件箱是服务器保留文件夹，既不能重命名也不能删除。
   */
  private async mutateFolder(
    op: 'create' | 'rename' | 'delete', input: Record<string, unknown>,
  ): Promise<MailFolder[]> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号没有文件夹')
    const path = field(input.path, 120)
    if (path === '') throw new Error('请填写文件夹名称')
    const newPath = field(input.newPath, 120)
    if (op === 'rename' && newPath === '') throw new Error('请填写新的文件夹名称')
    if (op !== 'create' && path.toUpperCase() === 'INBOX') throw new Error('收件箱不能重命名或删除')
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      if (op === 'create') await createFolder(client, path)
      else if (op === 'rename') await renameFolder(client, path, newPath)
      else await deleteFolder(client, path)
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

  /**
   * 执行规则的服务器动作。失败只返回原因，不影响本封邮件之外的处理。
   * @param account - 邮件所属账号。
   * @param mail - 刚收到的邮件。
   * @param rule - 命中的规则（动作与 target 已归一化）。
   */
  private async applyRuleAction(
    account: MailAccount, mail: ReceivedMail, rule: MailRule,
  ): Promise<{ ok: boolean; detail: string }> {
    const store = this.deps.store
    if (rule.action === 'label') {
      try {
        store.tagEntry(account.id, mail.key, rule.target, true)
        return { ok: true, detail: `已加标签 ${rule.target}` }
      } catch (error) {
        return { ok: false, detail: reason(error) }
      }
    }
    if (account.protocol === 'POP3') return { ok: false, detail: 'POP3 账号不支持该规则动作' }
    let client: ImapClientLike | undefined
    try {
      const incoming = await this.deps.channels.secret(account, 'incoming')
      const connected = await this.deps.channels.imap(account, incoming)
      client = connected
      if (rule.action === 'move') {
        await moveByKey(connected, mail.key, 'INBOX', rule.target)
        store.dropIndexEntry(account.id, mail.key)
        return { ok: true, detail: `已移动到 ${rule.target}` }
      }
      if (rule.action === 'delete') {
        const folders = await listFolders(connected).catch(() => [] as MailFolder[])
        const trash = folders.find(row => /^\\?trash$/i.test((row.specialUse ?? '').replace(/^\\/, '')))
          ?? folders.find(row => /trash|deleted|垃圾|已删除/i.test(`${row.name} ${row.path}`))
        await deleteByKey(connected, mail.key, 'INBOX', trash?.path ?? '')
        store.dropIndexEntry(account.id, mail.key)
        return { ok: true, detail: '已删除' }
      }
      // forward：把原邮件正文与发件信息转给 target。
      const outgoing = await this.deps.channels.secret(account, 'outgoing')
      const transport = await this.deps.channels.smtp(account, outgoing)
      await sendViaSmtp(transport, account, {
        toAddress: rule.target,
        subject: `Fwd: ${mail.subject}`,
        body: `—— 转发的邮件 ——\n发件人：${mail.fromName || mail.fromAddress} <${mail.fromAddress}>\n时间：${mail.receivedAt}\n\n${mail.text}`,
      }, outgoing)
      return { ok: true, detail: `已转发到 ${rule.target}` }
    } catch (error) {
      return { ok: false, detail: describeMailError(error, account).message }
    } finally {
      await client?.logout().catch(() => undefined)
    }
  }

  /**
   * 从一次草稿修改里学习：AI 草稿与用户最终发送不同时，让模型提炼记忆并保存。
   * @param input - accountId、incoming、draft、sent 与发件人地址。
   */
  private async learnFromEdit(input: Record<string, unknown>): Promise<{ learned: number }> {
    const account = this.account(needId(input))
    const draft = field(input.draft, MAIL_LIMITS.draftBodyChars)
    const sent = field(input.sent, MAIL_LIMITS.draftBodyChars)
    if (draft === '' || sent === '' || draft.trim() === sent.trim()) return { learned: 0 }
    if (this.deps.generation.learn === undefined) return { learned: 0 }
    const sender = field(input.sender, 320).toLowerCase()
    const existing = this.deps.store.memoriesFor(account.id, sender, 16).map(row => row.content)
    const learned = await this.deps.generation.learn([
      '用户让 AI 起草了回信，但发送前自己修改了。请从修改中提炼最多 3 条可复用的记忆。',
      '只记稳定的事实或处理方式（价格口径、称呼习惯、某类问题的标准回答、发件人偏好），不要记这封邮件的一次性内容。',
      'content 不超过 120 字；kind 用 fact（事实）或 procedure（遇到某情况的处理方式）。',
      '已有的记忆不要重复：',
      existing.map(line => `- ${line}`).join('\n') || '（无）',
      '',
      '对方来信：', field(input.incoming, 4000).slice(0, 1500),
      '', 'AI 草稿：', draft.slice(0, 1500),
      '', '用户实际发送：', sent.slice(0, 1500),
      '',
      '只输出 JSON 数组，如 [{"content":"...","kind":"fact"}]；没有可记的就输出 []。',
    ].join('\n'))
    const scope = sender === '' ? '' : sender.includes('@') ? sender : ''
    let saved = 0
    for (const memory of learned) {
      try {
        this.deps.store.addMemory({ accountId: account.id, content: memory.content, kind: memory.kind, scope })
        saved += 1
      } catch {
        // 单条记忆不合法就跳过。
      }
    }
    return { learned: saved }
  }

  /** 最近邮件的紧凑文本样本，供 AI 规则、拆分、清理、摘要与简报共用。 */
  private recentSamples(accountId: string, limit: number): string[] {
    return this.deps.store.indexEntries(accountId, limit, 0, '').map(entry => {
      const sender = entry.fromName === '' ? entry.fromAddress : `${entry.fromName} <${entry.fromAddress}>`
      const flags = [entry.unread ? '未读' : '', entry.hasAttachments ? '附件' : ''].filter(Boolean).join(',')
      return `${entry.receivedAt.slice(0, 16)} | ${sender} | ${entry.subject}${flags === '' ? '' : ` | ${flags}`}`
    })
  }

  /** 用宿主模型做一次纯文本补全；没有模型服务时给出可操作的中文原因。 */
  private async askModel(system: string, prompt: string): Promise<string> {
    const ask = this.deps.generation.ask
    if (ask === undefined) throw new Error('当前没有可用的模型服务，请在「模型」设置里配置后再试')
    return await ask(system, prompt)
  }

  /**
   * 主题 + 目的 → 一封 HTML 邮件。只返回内容，不发送：
   * 面板把它填进写信，用户确认后再发出。
   */
  private async aiHtml(input: Record<string, unknown>): Promise<{ html: string; subject: string }> {
    const account = this.account(needId(input))
    const topic = field(input.topic, 200)
    if (topic === '') throw new Error('请填写邮件主题')
    const { system, prompt } = htmlMailPrompt({
      topic,
      intent: field(input.intent, 1000) || '一封礼貌、清晰的业务邮件',
      sender: account.name || account.email,
      tone: field(input.tone, 40) || '专业友好',
    })
    const html = sanitizeGeneratedHtml(extractHtml(await this.askModel(system, prompt)))
    if (html === '') throw new Error('模型没有返回可用的 HTML，请换个描述再试')
    return { html, subject: topic }
  }

  /**
   * 主题 + 受众 + 目标 → 3 封渐进式营销邮件（钩子 / 价值 / 转化）。
   * 只返回内容，不创建草稿、不发送：由面板填入写信或另存草稿，用户确认后再发出。
   */
  private async aiCampaign(input: Record<string, unknown>): Promise<{ emails: CampaignEmail[]; skipped: number }> {
    const account = this.account(needId(input))
    const topic = field(input.topic, 200)
    if (topic === '') throw new Error('请填写邮件主题')
    const audience = field(input.audience, 2000)
    if (audience === '') throw new Error('请填写收件人画像')
    const goal = field(input.goal, 40) || '预约演示'
    const { system, prompt } = campaignPrompt({ topic, audience, goal, sender: account.name || account.email })
    const emails = parseCampaign(await this.askModel(system, prompt))
    if (emails.length === 0) throw new Error('模型没有返回可用的营销邮件，请换个描述再试')
    return { emails, skipped: 0 }
  }

  /** 自然语言描述 → 规则草案；只生成，不落库，由用户确认后 save-rule。 */
  private async aiRule(input: Record<string, unknown>): Promise<{ rules: AiRuleDraft[] }> {
    this.account(needId(input))
    const description = field(input.description, 1000)
    if (description === '') throw new Error('请描述你想要的规则')
    const { system, prompt } = rulesPrompt(description)
    const rules = parseAiRules(await this.askModel(system, prompt))
      .filter(rule => rule.action !== 'move' || rule.target !== '')
    return { rules: rules.map(rule => ({ ...rule, target: rule.target.slice(0, 320) })) }
  }

  /** 按最近邮件样本提议拆分收件箱视图。 */
  private async aiSplit(input: Record<string, unknown>): Promise<{ views: SplitView[] }> {
    const account = this.account(needId(input))
    const samples = this.recentSamples(account.id, 40)
    if (samples.length === 0) return { views: [] }
    const { system, prompt } = splitPrompt(samples)
    return { views: parseSplitViews(await this.askModel(system, prompt)) }
  }

  /** 判定哪些邮件可以直接归档；只给建议，不动邮件。 */
  private async aiClean(input: Record<string, unknown>): Promise<{ archive: Array<{ key: string; subject: string; reason: string }> }> {
    const account = this.account(needId(input))
    const rows = this.deps.store.indexEntries(account.id, 30, 0, '')
    if (rows.length === 0) return { archive: [] }
    const { system, prompt } = cleanPrompt(rows.map(row => `${row.fromAddress} | ${row.subject}`))
    const decisions = parseCleanDecisions(await this.askModel(system, prompt))
    const archive = decisions.flatMap(({ index, reason }) => {
      const row = rows[index]
      return row === undefined ? [] : [{ key: row.key, subject: row.subject, reason }]
    })
    return { archive }
  }

  /** 当天邮件的摘要。 */
  private async aiDigest(input: Record<string, unknown>): Promise<{ digest: string }> {
    const account = this.account(needId(input))
    const day = field(input.day, 10) || new Date().toISOString().slice(0, 10)
    const samples = this.recentSamples(account.id, 60).filter(line => line.startsWith(day))
    if (samples.length === 0) return { digest: `${day} 没有邮件。` }
    const { system, prompt } = digestPrompt(day, samples)
    return { digest: (await this.askModel(system, prompt)).slice(0, 2000) }
  }

  /** 从已发送邮件学习写作风格，返回可编辑的风格指南。 */
  private async aiStyle(input: Record<string, unknown>): Promise<{ style: string }> {
    const account = this.account(needId(input))
    const samples = this.deps.store.sent(account.id)
      .slice(0, 30)
      .map(draft => `${draft.subject}\n${draft.body}`.slice(0, 2000))
    if (samples.length === 0) return { style: '' }
    const { system, prompt } = stylePrompt(samples)
    return { style: (await this.askModel(system, prompt)).slice(0, 1200) }
  }

  /** 围绕一个主题把相关邮件整理成会议简报。 */
  private async aiBriefing(input: Record<string, unknown>): Promise<{ briefing: string }> {
    const account = this.account(needId(input))
    const subject = field(input.subject, 200)
    if (subject === '') throw new Error('请填写会议主题')
    const samples = this.recentSamples(account.id, 80)
      .filter(line => line.toLowerCase().includes(subject.toLowerCase()))
      .slice(0, 20)
    if (samples.length === 0) return { briefing: `没有找到与「${subject}」相关的邮件。` }
    const { system, prompt } = briefingPrompt(subject, samples)
    return { briefing: (await this.askModel(system, prompt)).slice(0, 2000) }
  }

  /** 垃圾邮件标记：移入垃圾箱并从索引移除；非垃圾只清关键字。 */
  private async setJunk(input: Record<string, unknown>, junk: boolean): Promise<{ junk: boolean; mode?: 'moved' | 'expunged' }> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号不支持垃圾邮件标记')
    const key = field(input.key, 300)
    if (key === '') throw new Error('缺少邮件标识')
    const folder = field(input.folder, 120) || 'INBOX'
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      if (!junk) {
        await notJunk(client, key, folder)
        return { junk: false }
      }
      const folders = await listFolders(client).catch(() => [] as MailFolder[])
      const junkFolder = folders.find(row => /^\\?junk$/i.test((row.specialUse ?? '').replace(/^\\/, '')))
        ?? folders.find(row => /junk|spam|垃圾/i.test(`${row.name} ${row.path}`))
      const mode = await moveToJunk(client, key, folder, junkFolder?.path ?? '')
      this.deps.store.dropIndexEntry(account.id, key)
      return { junk: true, mode }
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /** 导出原始邮件为 base64 字符串（面板据此生成 .eml 下载）。 */
  private async exportMessage(input: Record<string, unknown>): Promise<{ name: string; base64: string }> {
    const account = this.account(needId(input))
    if (account.protocol === 'POP3') throw new Error('POP3 账号不支持导出原文')
    const key = field(input.key, 300)
    if (key === '') throw new Error('缺少邮件标识')
    const folder = field(input.folder, 120) || 'INBOX'
    const client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
    try {
      const { bytes, name } = await exportRawMessage(client, key, folder)
      return { name, base64: Buffer.from(bytes).toString('base64') }
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    } finally {
      await client.logout().catch(() => undefined)
    }
  }

  /**
   * 在宿主「自动化任务」里创建一个周期收信任务：每 N 分钟让 Agent 同步并处理邮箱。
   * 任务只是提示词，真正的收信动作仍由邮箱工具执行。
   */
  private async scheduleSync(input: Record<string, unknown>): Promise<{ created: boolean; id: string }> {
    const host = this.deps.schedule
    if (host === undefined) throw new Error('宿主没有可用的自动化任务服务')
    const account = this.account(needId(input))
    const minutes = Math.min(Math.max(Math.round(Number(input.intervalMinutes) || 15), 5), 1440)
    const timing = {
      kind: 'cron' as const,
      cron: { expression: `*/${minutes} * * * *`, time_zone: 'Asia/Shanghai' },
    }
    const entry = await host.create({
      title: `AI 邮箱自动收信 · ${account.name}`,
      prompt: [
        '请同步并处理 AI 邮箱的新邮件：',
        `1. 调用邮箱工具对账号「${account.name}」（id: ${account.id}）执行收信；`,
        '2. 按该账号的自动处理设置生成摘要与回信草稿，需要自动发送时遵循账号的回复去向设置；',
        '3. 完成后用一句话汇报收到、生成草稿与失败的封数。',
        '没有新邮件时直接说明，不要编造。',
      ].join('\n'),
      timing,
    })
    return { created: true, id: entry.id }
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

  /**
   * 把已发出的邮件存一份到服务器「已发送」文件夹。
   * @returns 保存失败的中文原因；成功或账号不是 IMAP 时为 undefined。
   */
  private async saveSentCopy(account: MailAccount, draft: MailDraft): Promise<string | undefined> {
    if (account.protocol !== 'IMAP' || account.imapHost === null) return undefined
    let client: ImapClientLike | undefined
    try {
      client = await this.deps.channels.imap(account, await this.deps.channels.secret(account, 'incoming'))
      // 客户端不支持列文件夹或追加时没有可存的位置，按「无需保存」处理。
      if (client.list === undefined || client.append === undefined) return undefined
      const folders = await listFolders(client)
      const target = findSentFolder(folders)
      if (target === undefined) throw new Error('未找到已发送文件夹')
      const raw = buildDraftRaw(
        { name: account.name, address: account.email },
        {
          to: draft.toAddress, cc: draft.cc, subject: draft.subject, body: draft.body, html: draft.html,
          ...(draft.inReplyTo !== undefined ? { inReplyTo: draft.inReplyTo } : {}),
          ...(draft.references !== undefined ? { references: draft.references } : {}),
        },
      )
      await appendSent(client, target.path, raw)
      return undefined
    } catch (error) {
      return describeMailError(error, account).message
    } finally {
      if (client !== undefined) await client.logout().catch(() => undefined)
    }
  }

  /** 用户确认后的发信；成功后草稿标记已发送，并尽力存一份到服务器已发送文件夹。 */
  private async send(id: string): Promise<{ sent: boolean; sentCopyError?: string }> {
    const store = this.deps.store
    const draft = store.draft(id)
    if (draft === undefined) throw new Error('草稿不存在')
    // 异常收件人（退信/投诉/手拉黑）直接拦下，避免把邮件再发给已失效的地址。
    const recipients = [draft.toAddress, draft.cc, draft.bcc].join(',').toLowerCase()
    const blocked = store.blockedRecipients().find(row => recipients.includes(row.address))
    if (blocked !== undefined) {
      throw new Error(`收件人 ${blocked.address} 在异常收件人名单里（${blocked.reason === 'manual' ? '手动添加' : `已退信/投诉 ${blocked.count} 次`}），请先确认地址再加白或移除该记录`)
    }
    const account = this.account(draft.accountId)
    const secret = await this.deps.channels.secret(account, 'outgoing')
    const transport = await this.deps.channels.smtp(account, secret)
    let result: unknown
    try {
      result = await sendViaSmtp(transport, account, {
        toAddress: draft.toAddress, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body,
        html: draft.html, readReceipt: draft.readReceipt, importance: draft.importance,
        ...(draft.inReplyTo !== undefined ? { inReplyTo: draft.inReplyTo } : {}),
        ...(draft.references !== undefined ? { references: draft.references } : {}),
        ...(draft.attachments !== undefined && draft.attachments.length > 0 ? { attachments: draft.attachments } : {}),
      }, secret)
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    }
    const messageId = typeof (result as { messageId?: unknown } | null)?.messageId === 'string'
      ? String((result as { messageId: string }).messageId)
      : ''
    // 用户改过 AI 草稿时，从差异里学习记忆；失败不影响发送。
    if (draft.aiOriginal !== undefined && draft.aiOriginal.trim() !== draft.body.trim()) {
      await this.learnFromEdit({
        id: account.id, sender: draft.toAddress, incoming: draft.sourceText ?? '',
        draft: draft.aiOriginal, sent: draft.body,
      }).catch(() => ({ learned: 0 }))
    }
    store.markDraftSent(id, messageId)
    // 已发送副本保存失败不影响发信本身，只把原因带回面板。
    const sentCopyError = await this.saveSentCopy(account, draft)
    return sentCopyError === undefined ? { sent: true } : { sent: true, sentCopyError }
  }
}

/** 解析原始邮件；空正文直接按空结果处理，避免把零字节喂给解析器。 */
export function parseWith(parse: (raw: Uint8Array) => Promise<ParsedMessage>): MessageParser {
  return async raw => (raw.byteLength === 0 ? { subject: '', from: null } : parse(raw))
}
