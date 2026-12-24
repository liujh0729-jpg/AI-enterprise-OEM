/**
 * AI 邮箱的本地状态：邮箱账号、自动处理设置、数字分身绑定、处理记录与回信草稿。
 *
 * 这里只存可以明文落盘的东西。收信口令与发信口令由装配层的凭据通道按账号
 * 单独保存，本模块只记录“该账号是否已配置口令”。所有写入走临时文件加改名，避免半截 JSON。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-state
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
  /** 回信与写信时自动附加的签名；空串即不附加。 */
  signature: string
  lastSyncAt: string | null
  /** 最近一次同步看到的未读封数；POP3 恒为 0。 */
  unreadCount: number
  /** 自动回复开关：关闭时只生成草稿（默认）。 */
  autoSend: boolean
  /** 自动回复每日上限；0 视为上限关闭。 */
  autoSendDailyLimit: number
  /** 收信后把邮件原文保存到本地，并把服务器上的副本移入已删除文件夹（默认关闭）。 */
  keepLocal: boolean
  /** 当日已自动发送计数与日期（YYYY-MM-DD）。 */
  autoSentDay: string
  autoSentCount: number
  createdAt: string
}

/** 轻索引的一行：只存邮件头，正文与附件不入库。 */
export interface MailIndexEntry {
  accountId: string
  key: string
  subject: string
  fromAddress: string
  fromName: string
  receivedAt: string
  unread: boolean
  hasAttachments: boolean
  folder: string
  /** IMAP `\Flagged`：列表里的星标。 */
  starred?: boolean
  /** 用户自建的标签（本地归类，不动服务器）。 */
  labels?: string[]
  /** 优先级：0 普通，1 重要，2 紧急；用于列表排序与视觉标记。 */
  priority?: 0 | 1 | 2
}

/** 收信规则：条件同时满足才命中；动作从「跳过」到「自动已读」。 */
export interface MailRule {
  id: string
  accountId: string
  name: string
  matchSender: string
  matchSubject: string
  matchHasAttachment: boolean
  action: 'skip' | 'summary' | 'draft' | 'auto_read' | 'move' | 'label' | 'delete' | 'forward'
  /** 动作参数：move 是文件夹路径，label 是标签名，forward 是收件地址。 */
  target: string
  enabled: boolean
}

/** 快捷回复模板；占位符在套用时替换。 */
export interface MailTemplate {
  id: string
  accountId: string
  name: string
  subject: string
  body: string
}

/** 自动回复台账：同一发件人的冷却窗口按真实回复时间计算。 */
export interface MailAutoReply {
  accountId: string
  address: string
  at: string
}

/** 通讯录：往来地址自动收录，可按次数与最近时间排序。 */
export interface MailContact {
  address: string
  name: string
  accountId: string
  count: number
  lastSeenAt: string
  /** 联系人分组名；空串表示未分组。 */
  group?: string
}

/** 异常收件人：退信、投诉或用户手拉黑的地址；写信时提示、发信后自动计数。 */
export interface MailBlockedRecipient {
  address: string
  /** bad = 退信/投诉，manual = 用户手动加入。 */
  reason: 'bad' | 'manual'
  /** 命中次数：多次退信优先级更高。 */
  count: number
  note: string
  updatedAt: string
}

/** 单个账号的自动处理设置。 */
export interface MailAutomation {
  id: string
  autoRead: boolean
  unreadOnly: boolean
  /** `'SUMMARY'` 生成摘要，`'DRAFT'` 生成回信草稿。 */
  actions: string[]
  intervalMinutes: number
  /**
   * AI 回复的去向：`draft` 只进草稿箱等待确认（默认），`send` 自动发出。
   * `send` 仍受账号的每日上限与同一发件人冷却约束。
   */
  replyMode: 'draft' | 'send'
  /** 参与回复生成的技能包（技能名）；空表示只用提示词与本地知识。 */
  skills: string[]
  /** 用户附加的回复提示词；拼在生成提示词后面。 */
  instruction: string
  /** 自动处理使用的模型；省略时用客户端默认文本模型。 */
  model?: { provider: string; model: string }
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

/** 待用户确认后才能发出的回信草稿；`sendAt` 非空表示定时发送。 */
export interface MailDraft {
  id: string
  accountId: string
  subject: string
  body: string
  toAddress: string
  cc: string
  bcc: string
  sendAt: string | null
  status: 'DRAFT' | 'SENT'
  createdAt: string
  /** 正文按 HTML 发送（富文本）；默认纯文本。 */
  html: boolean
  /** 信纸（HTML 主题）标识；空串表示不用信纸。 */
  stationery: string
  /** 请求阅读收条（MDN）。 */
  readReceipt: boolean
  /** 发信优先级：high / normal / low 映射邮件头。 */
  importance: 'high' | 'normal' | 'low'
  /** 发出时间；仅 SENT 有值。 */
  sentAt?: string | null
  /** 服务器分配的 Message-ID；用于撤回与收发条。 */
  messageId?: string
  /** 待发送附件：只记本机路径与展示名，内容在发送时读取。 */
  attachments?: Array<{ path: string; name: string; size: number; type: string }>
  /** 回信线索：原邮件的 Message-ID，发送时写进 In-Reply-To 头。 */
  inReplyTo?: string
  /** 回信线索：会话的 Message-ID 链，发送时写进 References 头。 */
  references?: string
  /** AI 起草的原始正文；用户改过后在发送时用于学习记忆。 */
  aiOriginal?: string
  /** 这封草稿来源的来信正文（学习记忆时作上下文）。 */
  sourceText?: string
}

/** 记录分页读取的返回形状。 */
export interface MailPage {
  list: MailRecord[]
  total: number
  page: number
  pageSize: number
  hasMore: boolean
}

/** 从用户修改过的草稿里学到的一条记忆：事实或处理方式，起草时按相关性注入。 */
export interface MailMemory {
  id: string
  accountId: string
  /** 记忆内容，如「报价统一用人民币，含税」。 */
  content: string
  /** fact 是稳定事实，procedure 是遇到某情况的处理方式。 */
  kind: 'fact' | 'procedure'
  /** 适用范围：空串表示全局，`@domain.com` 表示该发件域，地址表示具体发件人。 */
  scope: string
  createdAt: string
}

/** 一封邮件生成的待办/日程：可勾选完成，带到日历。 */
export interface MailTask {
  id: string
  accountId: string
  /** 来源邮件的去重键；手工新建时为空串。 */
  key: string
  title: string
  dueAt: string | null
  done: boolean
  createdAt: string
}

/** 本地保存的一封邮件原文：只存元数据，原文 .eml 在磁盘上。 */
export interface MailLocalEntry {
  accountId: string
  key: string
  subject: string
  fromAddress: string
  fromName: string
  receivedAt: string
  folder: string
  /** 相对本地邮件目录的文件名。 */
  file: string
  savedAt: string
}

/** 落盘的完整状态。旧文件缺的集合按空处理，版本号保持 1 以便向前兼容。 */
export interface MailState {
  version: 1
  accounts: MailAccount[]
  automations: MailAutomation[]
  bindings: MailBinding[]
  records: MailRecord[]
  drafts: MailDraft[]
  index: MailIndexEntry[]
  rules: MailRule[]
  templates: MailTemplate[]
  contacts: MailContact[]
  autoReplied: MailAutoReply[]
  /** 用户自定义的邮件标签名。 */
  labels: string[]
  /** 由邮件生成的待办与日程。 */
  tasks: MailTask[]
  /** 从草稿修改里学到的回复记忆。 */
  memories: MailMemory[]
  /** 异常收件人（退信/投诉/手拉黑）。 */
  blocked: MailBlockedRecipient[]
  /** 用户自定义的联系人分组名。 */
  contactGroups: string[]
  /** 已保存到本地的完整邮件原文（.eml），文件名相对邮件数据目录的 local 子目录。 */
  localMails: MailLocalEntry[]
}

/** 账号数量、记录保留量与文本长度上限，防止本地状态无限增长。 */
export const MAIL_LIMITS = {
  accounts: 20,
  nameChars: 80,
  recordsPerAccount: 500,
  /** 草稿总数上限：每封草稿都带正文，落盘文件不能无限增长。 */
  drafts: 200,
  summaryChars: 1000,
  subjectChars: 300,
  draftBodyChars: 8000,
  htmlBodyChars: 200000,
  signatureChars: 2000,
  indexPerAccount: 2000,
  rulesPerAccount: 50,
  templates: 50,
  contacts: 500,
  autoReplyLog: 500,
  autoSendDailyLimit: 50,
  intervalMinutes: { min: 5, max: 1440 },
  labels: 200,
  tasks: 2000,
  memories: 300,
  blocked: 2000,
  contactGroups: 100,
  /** 本地保存的邮件原文条数：原文另存磁盘，这里只管元数据。 */
  localMails: 5000,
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
  readonly signature?: unknown
  readonly autoSend?: unknown
  readonly autoSendDailyLimit?: unknown
  readonly keepLocal?: unknown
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
    signature: text(input.signature === undefined ? existing?.signature : input.signature, MAIL_LIMITS.signatureChars),
    lastSyncAt: existing?.lastSyncAt ?? null,
    unreadCount: existing?.unreadCount ?? 0,
    autoSend: typeof input.autoSend === 'boolean' ? input.autoSend : existing?.autoSend ?? false,
    autoSendDailyLimit: dailyLimit(input.autoSendDailyLimit, existing?.autoSendDailyLimit ?? 10),
    keepLocal: typeof input.keepLocal === 'boolean' ? input.keepLocal : existing?.keepLocal ?? false,
    autoSentDay: existing?.autoSentDay ?? '',
    autoSentCount: existing?.autoSentCount ?? 0,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  }
}

/** 自动回复每日上限：0 表示关闭，其余取 1..50。 */
function dailyLimit(value: unknown, fallback: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  const rounded = Math.round(parsed)
  return rounded <= 0 ? 0 : Math.min(rounded, MAIL_LIMITS.autoSendDailyLimit)
}

/** 归一化自动处理设置；缺省沿用面板默认（只处理未读、生成草稿、每 15 分钟）。 */
export function normalizeAutomation(input: Record<string, unknown>, existing?: MailAutomation): MailAutomation {
  const requested = Array.isArray(input.actions) ? input.actions.map(String) : existing?.actions ?? ['DRAFT']
  const actions = [...new Set(requested.filter(action => ACTIONS.includes(action)))]
  const raw = Number.isFinite(Number(input.intervalMinutes)) ? Number(input.intervalMinutes) : existing?.intervalMinutes ?? 15
  const interval = Math.min(Math.max(Math.round(raw), MAIL_LIMITS.intervalMinutes.min), MAIL_LIMITS.intervalMinutes.max)
  const skills = Array.isArray(input.skills)
    ? [...new Set(input.skills.flatMap(skill => typeof skill === 'string' && skill.trim() !== '' ? [text(skill, 80)] : []))].slice(0, 20)
    : existing?.skills ?? []
  return {
    id: text(input.id, 64) || existing?.id || '',
    autoRead: typeof input.autoRead === 'boolean' ? input.autoRead : existing?.autoRead ?? true,
    unreadOnly: typeof input.unreadOnly === 'boolean' ? input.unreadOnly : existing?.unreadOnly ?? true,
    actions: actions.length ? actions : ['DRAFT'],
    intervalMinutes: interval,
    replyMode: input.replyMode === 'send' ? 'send' : input.replyMode === 'draft' ? 'draft' : existing?.replyMode ?? 'draft',
    skills,
    instruction: typeof input.instruction === 'string'
      ? text(input.instruction, 2000)
      : existing?.instruction ?? '',
    ...(() => {
      if (input.model === null) return {}
      const raw = input.model && typeof input.model === 'object' ? input.model as Record<string, unknown> : null
      const provider = raw ? text(raw.provider, 200) : ''
      const model = raw ? text(raw.model, 200) : ''
      if (provider && model) return { model: { provider, model } }
      return existing?.model ? { model: existing.model } : {}
    })(),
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
    signature: text(row.signature, MAIL_LIMITS.signatureChars),
    lastSyncAt: text(row.lastSyncAt, 40) || null,
    unreadCount: Math.max(0, Math.floor(Number(row.unreadCount) || 0)),
    autoSend: row.autoSend === true,
    autoSendDailyLimit: dailyLimit(row.autoSendDailyLimit, 10),
    keepLocal: row.keepLocal === true,
    autoSentDay: text(row.autoSentDay, 10),
    autoSentCount: Math.max(0, Math.floor(Number(row.autoSentCount) || 0)),
    createdAt: text(row.createdAt, 40) || new Date().toISOString(),
  }
}

/** 本地保存邮件的一行：原文文件与元数据都缺一不可。 */
function localMailRow(value: unknown): MailLocalEntry | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const accountId = text(row.accountId, 64)
  const key = text(row.key, 300)
  const file = text(row.file, 200)
  if (!accountId || !key || !file) return undefined
  return {
    accountId, key, file,
    subject: text(row.subject, MAIL_LIMITS.subjectChars),
    fromAddress: text(row.fromAddress, 320),
    fromName: text(row.fromName, 200),
    receivedAt: text(row.receivedAt, 40),
    folder: text(row.folder, 120) || 'INBOX',
    savedAt: text(row.savedAt, 40) || new Date().toISOString(),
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

function memoryRow(value: unknown): MailMemory | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const accountId = text(row.accountId, 64)
  const content = text(row.content, 400)
  if (!accountId || !content) return undefined
  return {
    id: text(row.id, 64) || randomUUID(),
    accountId,
    content,
    kind: row.kind === 'procedure' ? 'procedure' : 'fact',
    scope: text(row.scope, 200),
    createdAt: text(row.createdAt, 40) || new Date().toISOString(),
  }
}

function taskRow(value: unknown): MailTask | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const accountId = text(row.accountId, 64)
  const title = text(row.title, 200)
  if (!accountId || !title) return undefined
  return {
    id: text(row.id, 64) || randomUUID(),
    accountId,
    key: text(row.key, 300),
    title,
    dueAt: text(row.dueAt, 40) || null,
    done: row.done === true,
    createdAt: text(row.createdAt, 40) || new Date().toISOString(),
  }
}

function draftRow(value: unknown): MailDraft | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const accountId = text(row.accountId, 64)
  if (!accountId) return undefined
  const inReplyTo = text(row.inReplyTo, 300)
  const references = text(row.references, 1000)
  return {
    id: text(row.id, 64) || randomUUID(),
    accountId,
    subject: text(row.subject, MAIL_LIMITS.subjectChars),
    body: text(row.body, MAIL_LIMITS.draftBodyChars),
    toAddress: text(row.toAddress, 320),
    cc: text(row.cc, 320),
    bcc: text(row.bcc, 320),
    sendAt: text(row.sendAt, 40) || null,
    status: row.status === 'SENT' ? 'SENT' : 'DRAFT',
    createdAt: text(row.createdAt, 40),
    html: row.html === true,
    stationery: text(row.stationery, 40),
    readReceipt: row.readReceipt === true,
    importance: row.importance === 'high' ? 'high' : row.importance === 'low' ? 'low' : 'normal',
    sentAt: text(row.sentAt, 40) || null,
    messageId: text(row.messageId, 300),
    attachments: Array.isArray(row.attachments)
      ? row.attachments.flatMap((item) => {
        if (item === null || typeof item !== 'object') return []
        const file = item as Record<string, unknown>
        const path = text(file.path, 1024)
        if (path === '') return []
        return [{
          path, name: text(file.name, 120) || '附件',
          size: Math.max(0, Math.floor(Number(file.size) || 0)),
          type: text(file.type, 120) || 'application/octet-stream',
        }]
      }).slice(0, 20)
      : [],
    ...(inReplyTo === '' ? {} : { inReplyTo }),
    ...(references === '' ? {} : { references }),
    ...(text(row.aiOriginal, MAIL_LIMITS.draftBodyChars) === '' ? {} : { aiOriginal: text(row.aiOriginal, MAIL_LIMITS.draftBodyChars) }),
    ...(text(row.sourceText, MAIL_LIMITS.draftBodyChars) === '' ? {} : { sourceText: text(row.sourceText, MAIL_LIMITS.draftBodyChars) }),
  }
}

const RULE_ACTIONS = ['skip', 'summary', 'draft', 'auto_read', 'move', 'label', 'delete', 'forward'] as const
const RULE_TARGET_ACTIONS: readonly string[] = ['move', 'label', 'forward']

/** 规则输入归一化；条件全空视为无效，动作不在白名单按草稿处理。 */
export function normalizeRule(input: Record<string, unknown>, existing?: MailRule): MailRule {
  const rule: MailRule = {
    id: text(input.id, 64) || existing?.id || randomUUID(),
    accountId: text(input.accountId, 64) || existing?.accountId || '',
    name: text(input.name, MAIL_LIMITS.nameChars) || existing?.name || '规则',
    matchSender: text(input.matchSender, 120).toLowerCase() || existing?.matchSender || '',
    matchSubject: text(input.matchSubject, 120).toLowerCase() || existing?.matchSubject || '',
    matchHasAttachment: typeof input.matchHasAttachment === 'boolean' ? input.matchHasAttachment : existing?.matchHasAttachment ?? false,
    action: oneOf<MailRule['action']>(input.action, RULE_ACTIONS, existing?.action ?? 'draft'),
    target: text(input.target, 320) || existing?.target || '',
    enabled: typeof input.enabled === 'boolean' ? input.enabled : existing?.enabled ?? true,
  }
  if (rule.accountId === '') throw new Error('规则缺少所属账号')
  if (rule.matchSender === '' && rule.matchSubject === '' && !rule.matchHasAttachment) throw new Error('规则至少要有一个匹配条件')
  if (RULE_TARGET_ACTIONS.includes(rule.action) && rule.target === '') {
    throw new Error(rule.action === 'move' ? '移动规则需要目标文件夹' : rule.action === 'label' ? '标签规则需要标签名' : '转发规则需要收件地址')
  }
  if (rule.action === 'forward' && !EMAIL.test(rule.target)) throw new Error('转发地址无效')
  return rule
}

/** 模板输入归一化；名称必填。 */
export function normalizeTemplate(input: Record<string, unknown>, existing?: MailTemplate): MailTemplate {
  const template: MailTemplate = {
    id: text(input.id, 64) || existing?.id || randomUUID(),
    accountId: text(input.accountId, 64) || existing?.accountId || '',
    name: text(input.name, MAIL_LIMITS.nameChars) || existing?.name || '',
    subject: text(input.subject, MAIL_LIMITS.subjectChars),
    body: text(input.body, MAIL_LIMITS.draftBodyChars),
  }
  if (template.name === '') throw new Error('模板名称不能为空')
  return template
}

function indexRow(value: unknown): MailIndexEntry | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const accountId = text(row.accountId, 64)
  const key = text(row.key, 300)
  if (!accountId || !key) return undefined
  return {
    accountId,
    key,
    subject: text(row.subject, MAIL_LIMITS.subjectChars),
    fromAddress: text(row.fromAddress, 320).toLowerCase(),
    fromName: text(row.fromName, MAIL_LIMITS.nameChars),
    receivedAt: text(row.receivedAt, 40),
    unread: row.unread === true,
    hasAttachments: row.hasAttachments === true,
    folder: text(row.folder, 80) || 'INBOX',
    starred: row.starred === true,
    labels: Array.isArray(row.labels)
      ? row.labels.flatMap(label => typeof label === 'string' && label.trim() !== '' ? [text(label, 40)] : []).slice(0, 20)
      : [],
    priority: row.priority === 2 ? 2 : row.priority === 1 ? 1 : 0,
  }
}

function ruleRow(value: unknown): MailRule | undefined {
  if (value === null || typeof value !== 'object') return undefined
  try {
    return normalizeRule(value as Record<string, unknown>)
  } catch {
    return undefined
  }
}

function templateRow(value: unknown): MailTemplate | undefined {
  if (value === null || typeof value !== 'object') return undefined
  try {
    return normalizeTemplate(value as Record<string, unknown>)
  } catch {
    return undefined
  }
}

function autoReplyRow(value: unknown): MailAutoReply | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const accountId = text(row.accountId, 64)
  const address = text(row.address, 320).toLowerCase()
  const at = text(row.at, 40)
  return accountId && address && at ? { accountId, address, at } : undefined
}

function contactRow(value: unknown): MailContact | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const address = text(row.address, 320).toLowerCase()
  if (!address) return undefined
  return {
    address,
    name: text(row.name, MAIL_LIMITS.nameChars),
    accountId: text(row.accountId, 64),
    count: Math.max(1, Math.floor(Number(row.count) || 1)),
    lastSeenAt: text(row.lastSeenAt, 40) || new Date().toISOString(),
    group: text(row.group, 40),
  }
}

/** 异常收件人一行；地址不合法就丢弃。 */
function blockedRow(value: unknown): MailBlockedRecipient | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const address = text(row.address, 320).toLowerCase()
  if (!EMAIL.test(address)) return undefined
  return {
    address,
    reason: row.reason === 'manual' ? 'manual' : 'bad',
    count: Math.max(1, Math.floor(Number(row.count) || 1)),
    note: text(row.note, 200),
    updatedAt: text(row.updatedAt, 40) || new Date().toISOString(),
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
  }).slice(-MAIL_LIMITS.drafts)
  const index = rows(state.index).flatMap((row) => {
    const entry = indexRow(row)
    return entry === undefined || !known.has(entry.accountId) ? [] : [entry]
  })
  const rules = rows(state.rules).flatMap((row) => {
    const rule = ruleRow(row)
    return rule === undefined || !known.has(rule.accountId) ? [] : [rule]
  })
  const templates = rows(state.templates).flatMap((row) => {
    const template = templateRow(row)
    return template === undefined ? [] : [template]
  }).slice(0, MAIL_LIMITS.templates)
  const contacts = rows(state.contacts).flatMap((row) => {
    const contact = contactRow(row)
    return contact === undefined ? [] : [contact]
  }).slice(0, MAIL_LIMITS.contacts)
  const autoReplied = rows(state.autoReplied).flatMap((row) => {
    const reply = autoReplyRow(row)
    return reply === undefined || !known.has(reply.accountId) ? [] : [reply]
  }).slice(-MAIL_LIMITS.autoReplyLog)
  const labels = [...new Set(rows(state.labels).flatMap(label =>
    typeof label === 'string' && label.trim() !== '' ? [text(label, 40)] : []))].slice(0, MAIL_LIMITS.labels)
  const tasks = rows(state.tasks).flatMap((row) => {
    const task = taskRow(row)
    return task === undefined || !known.has(task.accountId) ? [] : [task]
  }).slice(-MAIL_LIMITS.tasks)
  const memories = rows(state.memories).flatMap((row) => {
    const memory = memoryRow(row)
    return memory === undefined || !known.has(memory.accountId) ? [] : [memory]
  }).slice(-MAIL_LIMITS.memories)
  const blocked = rows(state.blocked).flatMap((row) => {
    const entry = blockedRow(row)
    return entry === undefined ? [] : [entry]
  }).slice(-MAIL_LIMITS.blocked)
  const contactGroups = [...new Set(rows(state.contactGroups).flatMap(group =>
    typeof group === 'string' && group.trim() !== '' ? [text(group, 40)] : []))].slice(0, MAIL_LIMITS.contactGroups)
  const localMails = rows(state.localMails).flatMap((row) => {
    const entry = localMailRow(row)
    return entry === undefined || !known.has(entry.accountId) ? [] : [entry]
  }).slice(-MAIL_LIMITS.localMails)
  return {
    version: 1, accounts, automations, bindings, records, drafts,
    index, rules, templates, contacts, autoReplied, labels, tasks, memories, blocked, contactGroups, localMails,
  }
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
    const entries = await Promise.all(this.mailState.accounts.map(async account => [account.id, {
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
      index: this.mailState.index.filter(entry => entry.accountId !== id),
      rules: this.mailState.rules.filter(rule => rule.accountId !== id),
      autoReplied: this.mailState.autoReplied.filter(reply => reply.accountId !== id),
      tasks: this.mailState.tasks.filter(task => task.accountId !== id),
      memories: this.mailState.memories.filter(memory => memory.accountId !== id),
      localMails: this.mailState.localMails.filter(entry => entry.accountId !== id),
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

  addDraft(input: Omit<MailDraft, 'id' | 'status' | 'createdAt' | 'cc' | 'bcc' | 'sendAt' | 'html' | 'stationery' | 'readReceipt' | 'importance' | 'attachments' | 'inReplyTo' | 'references' | 'aiOriginal' | 'sourceText'>
    & Partial<Pick<MailDraft, 'cc' | 'bcc' | 'sendAt' | 'html' | 'stationery' | 'readReceipt' | 'importance' | 'attachments' | 'inReplyTo' | 'references' | 'aiOriginal' | 'sourceText'>>): MailDraft {
    const draft = draftRow({ ...input, status: 'DRAFT', createdAt: new Date().toISOString() })
    if (draft === undefined) throw new Error('无效的草稿')
    // 只保留最近的草稿，最旧的先丢：每封都带正文，不设上限会让状态文件无限增长。
    this.set({ ...this.mailState, drafts: [...this.mailState.drafts, draft].slice(-MAIL_LIMITS.drafts) })
    return draft
  }

  updateDraft(id: string, patch: {
    subject?: unknown; body?: unknown; cc?: unknown; bcc?: unknown; sendAt?: unknown
    html?: unknown; stationery?: unknown; readReceipt?: unknown; importance?: unknown
    attachments?: unknown; inReplyTo?: unknown; references?: unknown
  }): MailDraft {
    const current = this.draft(id)
    if (current === undefined) throw new Error('草稿不存在')
    const next: MailDraft = {
      ...current,
      subject: patch.subject === undefined ? current.subject : text(patch.subject, MAIL_LIMITS.subjectChars),
      body: patch.body === undefined ? current.body : text(patch.body, MAIL_LIMITS.draftBodyChars),
      cc: patch.cc === undefined ? current.cc : text(patch.cc, 320),
      bcc: patch.bcc === undefined ? current.bcc : text(patch.bcc, 320),
      sendAt: patch.sendAt === undefined ? current.sendAt : (text(patch.sendAt, 40) || null),
      html: patch.html === undefined ? current.html : patch.html === true,
      stationery: patch.stationery === undefined ? current.stationery : text(patch.stationery, 40),
      readReceipt: patch.readReceipt === undefined ? current.readReceipt : patch.readReceipt === true,
      importance: patch.importance === undefined
        ? current.importance
        : patch.importance === 'high' ? 'high' : patch.importance === 'low' ? 'low' : 'normal',
      attachments: patch.attachments === undefined
        ? (current.attachments ?? [])
        : draftRow({ ...current, attachments: patch.attachments })?.attachments ?? [],
    }
    // 回信线索留空即删除，避免在状态里留下空串。
    const inReplyTo = patch.inReplyTo === undefined ? current.inReplyTo : text(patch.inReplyTo, 300)
    if (inReplyTo === undefined || inReplyTo === '') delete next.inReplyTo
    else next.inReplyTo = inReplyTo
    const references = patch.references === undefined ? current.references : text(patch.references, 1000)
    if (references === undefined || references === '') delete next.references
    else next.references = references
    this.set({ ...this.mailState, drafts: this.mailState.drafts.map(row => row.id === id ? next : row) })
    return next
  }

  markDraftSent(id: string, messageId = ''): MailDraft {
    const current = this.draft(id)
    if (current === undefined) throw new Error('草稿不存在')
    const next: MailDraft = {
      ...current, status: 'SENT', sendAt: null,
      sentAt: new Date().toISOString(), messageId: text(messageId, 300) || current.messageId || '',
    }
    this.set({ ...this.mailState, drafts: this.mailState.drafts.map(row => row.id === id ? next : row) })
    return next
  }

  /** 已发送邮件：最近发出的草稿，按发出时间倒序。 */
  sent(accountId: string): MailDraft[] {
    return this.mailState.drafts
      .filter(draft => draft.accountId === accountId && draft.status === 'SENT')
      .sort((left, right) => Date.parse(right.sentAt ?? right.createdAt) - Date.parse(left.sentAt ?? left.createdAt))
  }

  /** 撤回：把已发送草稿改回可编辑草稿，便于修正后重发。 */
  withdrawDraft(id: string): MailDraft {
    const current = this.draft(id)
    if (current === undefined) throw new Error('草稿不存在')
    if (current.status !== 'SENT') throw new Error('只有已发送的邮件可以撤回')
    const next: MailDraft = { ...current, status: 'DRAFT', sendAt: null, sentAt: null }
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

  /** 局部更新账号元数据（启用开关、签名、未读数、自动回复计数等），不动连接参数。 */
  patchAccount(id: string, patch: Partial<Pick<MailAccount,
    'enabled' | 'signature' | 'lastSyncAt' | 'unreadCount' | 'autoSend' | 'autoSendDailyLimit' | 'keepLocal'
    | 'autoSentDay' | 'autoSentCount' | 'status' | 'lastErrorCode' | 'lastErrorText'>>): void {
    const accounts = this.mailState.accounts.map(account => account.id === id ? { ...account, ...patch } : account)
    this.set({ ...this.mailState, accounts })
  }

  /** 轻索引读取：跨账号或单账号，按时间倒序，可按主题/发件人模糊过滤。 */
  indexEntries(accountId: string | null, limit: number, offset = 0, query = ''): MailIndexEntry[] {
    const needle = query.trim().toLowerCase()
    const rows = this.mailState.index
      .filter(entry => accountId === null || entry.accountId === accountId)
      .filter(entry => needle === '' || entry.subject.toLowerCase().includes(needle)
        || entry.fromAddress.includes(needle) || entry.fromName.toLowerCase().includes(needle))
      .sort((left, right) => Date.parse(right.receivedAt) - Date.parse(left.receivedAt))
    return rows.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, limit))
  }

  /** 合并同步得到的邮件头：按 accountId+key 覆盖，每账号只留最近若干条。 */
  mergeIndex(accountId: string, entries: Omit<MailIndexEntry, 'accountId'>[]): void {
    if (entries.length === 0) return
    const incoming = new Map(entries.map(entry => [entry.key, { ...entry, accountId }]))
    const kept = this.mailState.index.filter(entry => entry.accountId !== accountId || !incoming.has(entry.key))
    const merged = [...kept, ...incoming.values()]
      .sort((left, right) => Date.parse(right.receivedAt) - Date.parse(left.receivedAt))
    const counts = new Map<string, number>()
    const trimmed = merged.filter((entry) => {
      const seen = (counts.get(entry.accountId) ?? 0) + 1
      counts.set(entry.accountId, seen)
      return seen <= MAIL_LIMITS.indexPerAccount
    })
    this.set({ ...this.mailState, index: trimmed })
  }

  /** 给邮件加/去标签：标签本身进标签集，邮件行只存名字。 */
  tagEntry(accountId: string, key: string, label: string, on: boolean): MailIndexEntry {
    const name = text(label, 40)
    if (name === '') throw new Error('标签名不能为空')
    const entry = this.mailState.index.find(row => row.accountId === accountId && row.key === key)
    if (entry === undefined) throw new Error('邮件不在本地索引里，请先收信')
    const labels = on
      ? [...new Set([...(entry.labels ?? []), name])]
      : (entry.labels ?? []).filter(item => item !== name)
    const index = this.mailState.index.map(row => row.accountId === accountId && row.key === key ? { ...row, labels } : row)
    const known = this.mailState.labels.includes(name)
    this.set({ ...this.mailState, index, labels: on && !known ? [...this.mailState.labels, name] : this.mailState.labels })
    return { ...entry, labels }
  }

  /** 设优先级（0 普通 / 1 重要 / 2 紧急）。 */
  prioritizeEntry(accountId: string, key: string, priority: 0 | 1 | 2): void {
    const index = this.mailState.index.map(row =>
      row.accountId === accountId && row.key === key ? { ...row, priority } : row)
    this.set({ ...this.mailState, index })
  }

  labels(): string[] {
    return this.mailState.labels
  }

  /** 记一条回复记忆：同账号同内容只保留一条，超出上限丢最旧的。 */
  addMemory(input: { accountId: string; content: string; kind: 'fact' | 'procedure'; scope: string }): MailMemory {
    const memory = memoryRow({ ...input, createdAt: new Date().toISOString() })
    if (memory === undefined) throw new Error('记忆内容不能为空')
    const same = this.mailState.memories.find(row => row.accountId === memory.accountId
      && row.content.toLowerCase() === memory.content.toLowerCase())
    if (same !== undefined) return same
    const memories = [...this.mailState.memories, memory].slice(-MAIL_LIMITS.memories)
    this.set({ ...this.mailState, memories })
    return memory
  }

  /** 与某个发件人相关的记忆：全局 + 发件域 + 该地址，最多取若干条。 */
  memoriesFor(accountId: string, sender: string, limit = 12): MailMemory[] {
    const domain = sender.includes('@') ? `@${sender.split('@')[1]?.toLowerCase() ?? ''}` : ''
    const relevant = this.mailState.memories.filter((row) => {
      if (row.accountId !== accountId) return false
      if (row.scope === '') return true
      const scope = row.scope.toLowerCase()
      return scope === sender.toLowerCase() || (domain !== '' && scope === domain)
    })
    // 越具体越靠前：地址 > 域名 > 全局。
    const rank = (row: MailMemory): number => row.scope === '' ? 0 : row.scope.startsWith('@') ? 1 : 2
    return [...relevant].sort((left, right) => rank(right) - rank(left)
      || Date.parse(right.createdAt) - Date.parse(left.createdAt)).slice(0, limit)
  }

  allMemories(accountId: string): MailMemory[] {
    return this.mailState.memories.filter(row => row.accountId === accountId)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
  }

  removeMemory(id: string): boolean {
    const memories = this.mailState.memories.filter(row => row.id !== id)
    if (memories.length === this.mailState.memories.length) return false
    this.set({ ...this.mailState, memories })
    return true
  }

  /** 从邮件生成待办：同一封邮件只建一条未完成的。 */
  addTask(input: { accountId: string; key?: string; title: string; dueAt?: string | null }): MailTask {
    const task = taskRow({
      accountId: input.accountId, key: input.key ?? '', title: input.title, dueAt: input.dueAt ?? null,
    })
    if (task === undefined) throw new Error('待办标题不能为空')
    const existing = this.mailState.tasks.find(row => !row.done && row.accountId === task.accountId
      && task.key !== '' && row.key === task.key)
    if (existing !== undefined) return existing
    if (this.mailState.tasks.length >= MAIL_LIMITS.tasks) throw new Error(`待办最多 ${MAIL_LIMITS.tasks} 条`)
    this.set({ ...this.mailState, tasks: [...this.mailState.tasks, task] })
    return task
  }

  tasks(accountId: string): MailTask[] {
    return this.mailState.tasks
      .filter(task => task.accountId === accountId)
      .sort((left, right) => Number(left.done) - Number(right.done)
        || Date.parse(left.dueAt ?? '9999') - Date.parse(right.dueAt ?? '9999'))
  }

  toggleTask(id: string): MailTask {
    const current = this.mailState.tasks.find(task => task.id === id)
    if (current === undefined) throw new Error('待办不存在')
    const next: MailTask = { ...current, done: !current.done }
    this.set({ ...this.mailState, tasks: this.mailState.tasks.map(task => task.id === id ? next : task) })
    return next
  }

  removeTask(id: string): boolean {
    const tasks = this.mailState.tasks.filter(task => task.id !== id)
    if (tasks.length === this.mailState.tasks.length) return false
    this.set({ ...this.mailState, tasks })
    return true
  }

  /** 更新一行邮件头的标记（已读、星标）：服务端操作成功后调用。 */
  patchIndexEntry(accountId: string, key: string, patch: { unread?: boolean; starred?: boolean }): void {
    let changed = false
    const index = this.mailState.index.map((entry) => {
      if (entry.accountId !== accountId || entry.key !== key) return entry
      changed = true
      return { ...entry, ...patch }
    })
    if (changed) this.set({ ...this.mailState, index })
  }

  /** 邮件移出收件箱后，从轻索引移除对应行。 */
  dropIndexEntry(accountId: string, key: string): void {
    const index = this.mailState.index.filter(entry => !(entry.accountId === accountId && entry.key === key))
    if (index.length !== this.mailState.index.length) this.set({ ...this.mailState, index })
  }

  clearIndex(accountId?: string): number {
    const before = this.mailState.index.length
    const index = accountId === undefined
      ? []
      : this.mailState.index.filter(entry => entry.accountId !== accountId)
    this.set({ ...this.mailState, index })
    return before - index.length
  }

  rules(accountId: string): MailRule[] {
    return this.mailState.rules.filter(rule => rule.accountId === accountId)
  }

  saveRule(input: Record<string, unknown>): MailRule {
    const id = text(input.id, 64)
    const existing = id === '' ? undefined : this.mailState.rules.find(rule => rule.id === id)
    const rule = normalizeRule(input, existing)
    const sameAccount = this.mailState.rules.filter(row => row.accountId === rule.accountId && row.id !== rule.id)
    if (sameAccount.length >= MAIL_LIMITS.rulesPerAccount) throw new Error(`每个账号最多 ${MAIL_LIMITS.rulesPerAccount} 条规则`)
    const rules = existing === undefined
      ? [...this.mailState.rules, rule]
      : this.mailState.rules.map(row => row.id === rule.id ? rule : row)
    this.set({ ...this.mailState, rules })
    return rule
  }

  removeRule(id: string): boolean {
    const rules = this.mailState.rules.filter(rule => rule.id !== id)
    if (rules.length === this.mailState.rules.length) return false
    this.set({ ...this.mailState, rules })
    return true
  }

  templates(accountId: string | null): MailTemplate[] {
    return this.mailState.templates.filter(template => accountId === null || template.accountId === '' || template.accountId === accountId)
  }

  saveTemplate(input: Record<string, unknown>): MailTemplate {
    const id = text(input.id, 64)
    const existing = id === '' ? undefined : this.mailState.templates.find(template => template.id === id)
    const template = normalizeTemplate(input, existing)
    if (existing === undefined && this.mailState.templates.length >= MAIL_LIMITS.templates) {
      throw new Error(`最多保存 ${MAIL_LIMITS.templates} 个模板`)
    }
    const templates = existing === undefined
      ? [...this.mailState.templates, template]
      : this.mailState.templates.map(row => row.id === template.id ? template : row)
    this.set({ ...this.mailState, templates })
    return template
  }

  removeTemplate(id: string): boolean {
    const templates = this.mailState.templates.filter(template => template.id !== id)
    if (templates.length === this.mailState.templates.length) return false
    this.set({ ...this.mailState, templates })
    return true
  }

  /** 记下一封已保存到本地的邮件；同一封（账号 + 去重键）只保留最新一条。 */
  addLocalMail(input: Omit<MailLocalEntry, 'savedAt'>): MailLocalEntry {
    const entry: MailLocalEntry = { ...input, savedAt: new Date().toISOString() }
    const rows = [...this.mailState.localMails
      .filter(row => !(row.accountId === entry.accountId && row.key === entry.key)), entry]
      .slice(-MAIL_LIMITS.localMails)
    this.set({ ...this.mailState, localMails: rows })
    return entry
  }

  /** 本地保存的邮件，按收信时间倒序；可按账号过滤。 */
  localMails(accountId: string | null = null): MailLocalEntry[] {
    return this.mailState.localMails
      .filter(row => accountId === null || row.accountId === accountId)
      .sort((left, right) => Date.parse(right.receivedAt) - Date.parse(left.receivedAt))
  }

  /** 按账号 + 去重键取下一条本地保存记录，用于读取或删除对应文件。 */
  localMail(accountId: string, key: string): MailLocalEntry | undefined {
    return this.mailState.localMails.find(row => row.accountId === accountId && row.key === key)
  }

  /** 从索引里移除一条本地保存记录并返回它；文件由调用方删除。 */
  removeLocalMail(accountId: string, key: string): MailLocalEntry | undefined {
    const entry = this.localMail(accountId, key)
    if (entry === undefined) return undefined
    this.set({ ...this.mailState, localMails: this.mailState.localMails.filter(row => row !== entry) })
    return entry
  }

  contacts(): MailContact[] {
    return [...this.mailState.contacts].sort((left, right) =>
      right.count - left.count || Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt))
  }

  /** 把一个联系人归入分组；分组名同时进分组表。 */
  setContactGroup(address: string, group: string): MailContact {
    const target = address.trim().toLowerCase()
    const entry = this.mailState.contacts.find(row => row.address === target)
    if (entry === undefined) throw new Error('联系人不存在')
    const name = text(group, 40)
    const contacts = this.mailState.contacts.map(row => row.address === target ? { ...row, group: name } : row)
    const contactGroups = name === '' || this.mailState.contactGroups.includes(name)
      ? this.mailState.contactGroups
      : [...this.mailState.contactGroups, name].slice(0, MAIL_LIMITS.contactGroups)
    this.set({ ...this.mailState, contacts, contactGroups })
    return { ...entry, group: name }
  }

  contactGroups(): string[] {
    return this.mailState.contactGroups
  }

  /** 异常收件人列表：退信多的排前面。 */
  blockedRecipients(): MailBlockedRecipient[] {
    return [...this.mailState.blocked].sort((left, right) =>
      right.count - left.count || Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
  }

  /** 记一个异常收件人：已存在则累加次数，手动原因优先保留。 */
  addBlocked(address: string, reason: 'bad' | 'manual', note = ''): MailBlockedRecipient {
    const target = text(address, 320).toLowerCase()
    if (!EMAIL.test(target)) throw new Error('收件人地址无效')
    const current = this.mailState.blocked.find(row => row.address === target)
    const entry: MailBlockedRecipient = current === undefined
      ? { address: target, reason, count: 1, note: text(note, 200), updatedAt: new Date().toISOString() }
      : {
          ...current,
          reason: current.reason === 'manual' || reason === 'manual' ? 'manual' : 'bad',
          count: current.count + 1,
          note: text(note, 200) || current.note,
          updatedAt: new Date().toISOString(),
        }
    const blocked = current === undefined
      ? [...this.mailState.blocked, entry].slice(-MAIL_LIMITS.blocked)
      : this.mailState.blocked.map(row => row.address === target ? entry : row)
    this.set({ ...this.mailState, blocked })
    return entry
  }

  removeBlocked(address: string): boolean {
    const target = address.trim().toLowerCase()
    const blocked = this.mailState.blocked.filter(row => row.address !== target)
    if (blocked.length === this.mailState.blocked.length) return false
    this.set({ ...this.mailState, blocked })
    return true
  }

  /** 收到来信时自动收录发件人：按地址累加次数并刷新最近时间。 */
  touchContacts(accountId: string, people: Array<{ address: string; name: string }>, seenAt: string): void {
    if (people.length === 0) return
    const byAddress = new Map(this.mailState.contacts.map(contact => [contact.address, contact]))
    for (const person of people) {
      const address = person.address.trim().toLowerCase()
      if (!address) continue
      const current = byAddress.get(address)
      byAddress.set(address, {
        address,
        name: person.name || current?.name || '',
        accountId: current?.accountId || accountId,
        count: (current?.count ?? 0) + 1,
        lastSeenAt: seenAt,
      })
    }
    const contacts = [...byAddress.values()]
      .sort((left, right) => Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt))
      .slice(0, MAIL_LIMITS.contacts)
    this.set({ ...this.mailState, contacts })
  }

  removeContact(address: string): boolean {
    const target = address.trim().toLowerCase()
    const contacts = this.mailState.contacts.filter(contact => contact.address !== target)
    if (contacts.length === this.mailState.contacts.length) return false
    this.set({ ...this.mailState, contacts })
    return true
  }

  /** 到点的定时草稿。 */
  dueDrafts(now: number): MailDraft[] {
    return this.mailState.drafts.filter(draft =>
      draft.status === 'DRAFT' && draft.sendAt !== null && Date.parse(draft.sendAt) <= now)
  }

  /** 同一发件人是否已在冷却窗口内被自动回复过。 */
  repliedRecently(accountId: string, address: string, now: number, windowMs: number): boolean {
    const target = address.trim().toLowerCase()
    return this.mailState.autoReplied.some(reply =>
      reply.accountId === accountId && reply.address === target && now - Date.parse(reply.at) < windowMs)
  }

  /** 记一次自动回复，供冷却判断；只保留最近的若干条。 */
  recordAutoReply(accountId: string, address: string, at: string): void {
    const entry = autoReplyRow({ accountId, address, at })
    if (entry === undefined) return
    const autoReplied = [...this.mailState.autoReplied, entry].slice(-MAIL_LIMITS.autoReplyLog)
    this.set({ ...this.mailState, autoReplied })
  }

  /** 记一次自动发送；跨天自动清零，供每日上限判断。 */
  markAutoSent(id: string, dayKey: string): number {
    const account = this.mailState.accounts.find(row => row.id === id)
    if (account === undefined) return 0
    const count = (account.autoSentDay === dayKey ? account.autoSentCount : 0) + 1
    this.patchAccount(id, { autoSentDay: dayKey, autoSentCount: count })
    return count
  }

  /** 自动回复的当日剩余额度；上限为 0 表示关闭。 */
  autoSendQuotaLeft(account: MailAccount, dayKey: string): number {
    // 上限 0 表示不限量；是否允许自动发送由调用方（autoSend 开关或回复去向）决定。
    if (account.autoSendDailyLimit <= 0) return Number.POSITIVE_INFINITY
    const used = account.autoSentDay === dayKey ? account.autoSentCount : 0
    return Math.max(0, account.autoSendDailyLimit - used)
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
