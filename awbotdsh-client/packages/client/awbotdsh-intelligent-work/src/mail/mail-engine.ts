/**
 * AI 邮箱的本地编排：面板动作入口、按自动化设置收信、用宿主模型与本地知识库生成摘要与草稿。
 *
 * 协议、凭据、解析、模型与知识库都以参数注入，本模块只做决定与落盘，不碰网络也不碰 ctx。
 * 发送永远由用户点「发送」触发：自动处理只生成摘要与草稿，不会寄出任何邮件。
 * @module @aipdd/dsh-awbotdsh-intelligent-work/mail-engine
 */

import { describeMailError } from './mail-errors.ts'
import {
  receiveImap, receivePop3, sendViaSmtp,
  type ImapClientLike, type MessageParser, type ParsedMessage, type PopLines, type ReceivedMail, type SmtpTransportLike,
} from './mail-net.ts'
import { MAIL_LIMITS, type MailAccount, type MailStore } from './mail-state.ts'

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

/** 面板 `/api/intelligent-work/mail` 背后的实现。 */
export class MailEngine {
  private readonly lastRun = new Map<string, number>()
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
        return store.updateDraft(field(input.id), { subject: input.subject, body: input.body })
      case 'delete-draft':
        store.removeDraft(field(input.id))
        return { removed: true }
      case 'send-draft':
        return this.send(field(input.id))
      default:
        throw new Error(`未知的邮箱操作：${action.slice(0, 40)}`)
    }
  }

  /** 到点的账号依次收一次；同一时刻只跑一轮。 */
  async runDue(): Promise<string[]> {
    if (this.running) return []
    const due = this.deps.store.dueAccounts(this.lastRun, Date.now())
    if (due.length === 0) return []
    this.running = true
    const done: string[] = []
    try {
      for (const account of due) {
        this.lastRun.set(account.id, Date.now())
        done.push(account.id)
        await this.sync(account.id).catch(() => undefined)
      }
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
      await client.mailboxOpen({ path: 'INBOX', readOnly: true })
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

  /** 收取一个账号的新邮件，并按自动化设置生成摘要与草稿。 */
  async sync(id: string): Promise<SyncReport> {
    const store = this.deps.store
    const account = this.account(id)
    const automation = store.automation(id)
    const seen = new Set(store.state.records.filter(row => row.accountId === id).map(row => row.key))
    const secret = await this.deps.channels.secret(account, 'incoming')
    const options = { unreadOnly: automation.unreadOnly, limit: FETCH_LIMIT, seen, autoRead: automation.autoRead }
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
    const persona = await this.persona(id)
    const action = automation.actions.join('+')
    let drafted = 0
    let failed = 0
    for (const mail of mails) {
      const base = {
        accountId: id, key: mail.key, subject: mail.subject, fromAddress: mail.fromAddress, action, receivedAt: mail.receivedAt,
      }
      const query = `${mail.subject} ${mail.fromName}`
      const wanted = automation.actions.includes('DRAFT') ? await this.deps.knowledge(query).catch(() => '') : ''
      try {
        let summary: string | null = null
        if (automation.actions.includes('SUMMARY')) {
          summary = (await this.deps.generation.summarize(mail, persona, wanted)).slice(0, MAIL_LIMITS.summaryChars)
        }
        if (automation.actions.includes('DRAFT')) {
          const draft = await this.deps.generation.draft(mail, persona, wanted)
          store.addDraft({ accountId: id, subject: draft.subject, body: draft.body, toAddress: mail.fromAddress })
          drafted += 1
        }
        store.addRecord({ ...base, status: 'done', summary, errorCode: null })
      } catch (error) {
        failed += 1
        store.addRecord({ ...base, status: 'failed', summary: null, errorCode: reason(error).slice(0, 64) })
      }
    }
    this.lastRun.set(id, Date.now())
    store.recordOutcome(id, failed === 0 ? null : { code: 'GENERATE_FAILED', message: `${failed} 封邮件处理失败` })
    return { received: mails.length, drafted, failed }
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
    try {
      await sendViaSmtp(transport, account, { toAddress: draft.toAddress, subject: draft.subject, body: draft.body }, secret)
    } catch (error) {
      throw new Error(describeMailError(error, account).message)
    }
    store.markDraftSent(id)
    return { sent: true }
  }
}

/** 解析原始邮件；空正文直接按空结果处理，避免把零字节喂给解析器。 */
export function parseWith(parse: (raw: Uint8Array) => Promise<ParsedMessage>): MessageParser {
  return async raw => (raw.byteLength === 0 ? { subject: '', from: null } : parse(raw))
}
