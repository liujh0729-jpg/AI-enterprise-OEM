/**
 * AI 邮箱的收发层：IMAP 与 POP3 收取、RFC 822 解析、SMTP 发出与连通性检查。
 *
 * 本层不读配置、不写状态、也不调用模型：外部协议以参数注入（{@link ImapClientLike}、
 * {@link PopLines}、{@link SmtpTransportLike}、{@link MessageParser}），真实客户端的构造留在装配处，
 * 协议分支在这里被完整覆盖。
 * @module @aipdd/dsh-awbotdsh-intelligent-work/mail-net
 */

import { MAIL_LIMITS, type MailAccount } from './mail-state.ts'

/** 一封收到的邮件；`key` 用于跨次拉取与跨协议去重。 */
export interface ReceivedMail {
  /** `mid:<Message-ID>`、`uid:<folder>:<uid>` 或 `uidl:<uid>`。 */
  key: string
  uid: string
  subject: string
  fromAddress: string
  fromName: string
  text: string
  receivedAt: string
  unread: boolean
}

/** 解析后的一封邮件：只需要头字段与纯文本。 */
export interface ParsedMessage {
  messageId?: string | null
  subject?: string | null
  date?: Date | string | null
  text?: string
  from?: { value?: Array<{ address?: string; name?: string }> } | null
}

/** 把原始字节变成头字段与正文的解析器。 */
export type MessageParser = (raw: Uint8Array) => Promise<ParsedMessage>

/** imapflow 每次 fetch 得到的条目。 */
export interface ImapFetchLike {
  uid?: number
  flags?: Set<string> | string[]
  envelope?: { subject?: string | null; from?: Array<{ address?: string; name?: string }> | null; date?: Date | null }
  source?: Uint8Array | null
}

/** imapflow 暴露给本层的最小面。 */
export interface ImapClientLike {
  /** 建立并认证连接；ImapFlow 在首次命令前必须调用，否则抛 Connection not available。 */
  connect(): Promise<unknown>
  mailboxOpen(options: { path: string; readOnly?: boolean }): Promise<unknown>
  search(criteria: string[], options?: { uid?: boolean }): Promise<Array<number[] | number>>
  fetch(sequence: string, options: { uid: boolean; envelope: boolean; flags: boolean; source: boolean }): Iterable<ImapFetchLike>
  messageFlags(uids: number[], op: string, flags: string[]): Promise<unknown>
  logout(): Promise<void>
}

/** POP3 会话的逐行通道，由 TLS socket 适配。 */
export interface PopLines {
  write(line: string): void
  read(): Promise<string | null>
  end(): void
}

/** nodemailer 传输层的最小面。 */
export interface SmtpTransportLike {
  sendMail(mail: Record<string, unknown>): Promise<unknown>
  verify(): Promise<unknown>
}

/** 一次收信的行为选择。 */
export interface ReceiveOptions {
  /** 只处理未读；POP3 无已读概念，始终按全部处理。 */
  unreadOnly: boolean
  /** 本次最多处理多少封。 */
  limit: number
  /** 已处理过的去重键，命中即跳过。 */
  seen: Set<string>
  /** 处理完是否标记已读或删除。 */
  autoRead: boolean
}

/** POP3 还需要口令才能登录。 */
export interface Pop3Options extends ReceiveOptions {
  readonly secret: string
}

/** 收发主机与端口的缺省口径。 */
export const MAIL_PORTS = { imapSsl: 993, imapTls: 143, pop3Ssl: 995, pop3Tls: 110, smtpSsl: 465, smtpTls: 587 } as const

function clip(value: string | null | undefined, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function stamp(date: Date | string | null | undefined): string {
  const ms = date instanceof Date ? date.getTime() : Date.parse(typeof date === 'string' ? date : '')
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString()
}

/** 取头字段里的第一个发件人。 */
export function firstSender(list: Array<{ address?: string; name?: string }> | null | undefined): { address: string; name: string } {
  const entry = list?.[0]
  return { address: clip(entry?.address, 320).toLowerCase(), name: clip(entry?.name, MAIL_LIMITS.nameChars) }
}

/** 正文只保留纯文本，并按草稿上限截断。 */
export function plainBody(parsed: ParsedMessage): string {
  return clip(parsed.text, MAIL_LIMITS.draftBodyChars)
}

/** 把 IMAP search 返回的区间展平，按从新到旧取前 limit 个后再还原升序。 */
export function flattenUids(ranges: Array<number[] | number>, limit: number): number[] {
  const all: number[] = []
  for (const range of ranges) {
    if (typeof range === 'number') {
      all.push(range)
      continue
    }
    const numbers = range.filter((value): value is number => typeof value === 'number')
    if (numbers.length === 0) continue
    for (let uid = Math.min(...numbers); uid <= Math.max(...numbers); uid += 1) all.push(uid)
  }
  return all.reverse().slice(0, Math.max(1, limit)).reverse()
}

/** 该账号的收信目录；没有收信主机就不该调用到这里。 */
function inbox(account: MailAccount): string {
  if (account.imapHost === null) throw new Error('该账号没有配置收信服务器')
  return 'INBOX'
}

/** 用 IMAP 拉取邮件：信封给标题与发件人，原文给 Message-ID 与正文。 */
export async function receiveImap(
  client: ImapClientLike, parse: MessageParser, account: MailAccount, options: ReceiveOptions,
): Promise<ReceivedMail[]> {
  const folder = inbox(account)
  await client.mailboxOpen({ path: folder })
  const found = await client.search(options.unreadOnly ? ['UNSEEN'] : ['ALL'], { uid: true })
  const mails: ReceivedMail[] = []
  const markSeen: number[] = []
  for (const uid of flattenUids(found, options.limit)) {
    let subject = ''
    let from = { address: '', name: '' }
    let text = ''
    let messageId = ''
    let received = ''
    let unread = true
    for (const item of client.fetch(String(uid), { uid: true, envelope: true, flags: true, source: true })) {
      const flags = item.flags instanceof Set ? [...item.flags] : item.flags ?? []
      unread = !flags.includes('\\Seen')
      subject = clip(item.envelope?.subject, MAIL_LIMITS.subjectChars)
      from = firstSender(item.envelope?.from)
      received = stamp(item.envelope?.date)
      const parsed = await parse(item.source ?? new Uint8Array())
      messageId = clip(parsed.messageId, 300)
      text = plainBody(parsed)
    }
    if (from.address === '' || (options.unreadOnly && !unread)) continue
    const key = messageId === '' ? `uid:${folder}:${uid}` : `mid:${messageId}`
    if (options.seen.has(key)) continue
    mails.push({ key, uid: String(uid), subject, fromAddress: from.address, fromName: from.name, text, receivedAt: received, unread })
    if (options.autoRead) markSeen.push(uid)
  }
  if (markSeen.length > 0) await client.messageFlags(markSeen, '+', ['\\Seen'])
  return mails
}

/** 读取一行以单独 `.` 结束的多行响应，并还原点转义。 */
async function readBlock(lines: PopLines): Promise<string> {
  const collected: string[] = []
  for (;;) {
    const line = await lines.read()
    if (line === null || line === '.') return collected.join('\r\n')
    collected.push(line.startsWith('..') ? line.slice(1) : line)
  }
}

/** 发送一条命令并要求 `+OK`；断连与 `-ERR` 都抛出可读原因。 */
async function expectOk(lines: PopLines, line: string, failure: string): Promise<void> {
  lines.write(line)
  const answer = await lines.read()
  if (answer === null) throw new Error(`${failure}：连接已断开`)
  if (!answer.startsWith('+OK')) throw new Error(`${failure}：${clip(answer, 200)}`)
}

/** 用 POP3 拉取邮件；`seen` 装的是历史 UIDL，处理完按 autoRead 删除。 */
export async function receivePop3(
  lines: PopLines, parse: MessageParser, account: MailAccount, options: Pop3Options,
): Promise<ReceivedMail[]> {
  const greeting = await lines.read()
  if (greeting === null || !greeting.startsWith('+OK')) throw new Error('POP3 服务未就绪')
  await expectOk(lines, `USER ${account.email}`, '登录被拒绝')
  await expectOk(lines, `PASS ${options.secret}`, '口令错误')
  await expectOk(lines, 'UIDL', '无法列出邮件')
  const listing = await readBlock(lines)
  const entries = listing.split('\r\n').flatMap((line) => {
    const [index, uid] = line.trim().split(/\s+/u)
    return index === undefined || uid === undefined ? [] : [{ index, uid }]
  })
  const mails: ReceivedMail[] = []
  const drop: string[] = []
  for (const entry of entries.slice(-Math.max(1, options.limit))) {
    const key = `uidl:${entry.uid}`
    if (options.seen.has(key)) {
      if (options.autoRead) drop.push(entry.index)
      continue
    }
    await expectOk(lines, `TOP ${entry.index} 0`, '无法读取邮件')
    const parsed = await parse(new TextEncoder().encode(await readBlock(lines)))
    const from = firstSender(parsed.from?.value)
    if (from.address === '') continue
    mails.push({
      key,
      uid: entry.uid,
      subject: clip(parsed.subject, MAIL_LIMITS.subjectChars),
      fromAddress: from.address,
      fromName: from.name,
      text: plainBody(parsed),
      receivedAt: stamp(parsed.date),
      unread: true,
    })
    if (options.autoRead) drop.push(entry.index)
  }
  for (const index of drop) await expectOk(lines, `DELE ${index}`, '无法标记已读')
  await expectOk(lines, 'QUIT', '退出失败')
  lines.end()
  return mails
}

/** 用 SMTP 发出一封草稿；调用方必须已经拿到用户的明确确认。 */
export async function sendViaSmtp(
  transport: SmtpTransportLike, account: MailAccount, draft: { toAddress: string; subject: string; body: string }, secret: string,
): Promise<void> {
  if (account.smtpHost === null) throw new Error('该账号没有配置发信服务器')
  if (draft.toAddress === '') throw new Error('收件人为空')
  if (secret === '') throw new Error('缺少发信口令')
  await transport.sendMail({
    host: account.smtpHost,
    port: account.smtpPort ?? (account.encryption === 'SSL' ? MAIL_PORTS.smtpSsl : MAIL_PORTS.smtpTls),
    secure: account.encryption === 'SSL',
    ...(account.encryption === 'NONE' ? { ignoreTLS: true } : {}),
    auth: { user: account.email, pass: secret },
    from: account.name === '' ? account.email : `${account.name} <${account.email}>`,
    to: draft.toAddress,
    subject: draft.subject,
    text: draft.body,
  })
}

/** 一次连接检查的结果。 */
export interface ProbeOutcome {
  ok: boolean
  message: string
}

/** 收信端检查：打开 INBOX 只读，随后登出。 */
export async function probeIncoming(open: () => Promise<ImapClientLike>, account: MailAccount): Promise<ProbeOutcome> {
  if (account.imapHost === null) return { ok: false, message: '未配置收信服务器' }
  let client: ImapClientLike | undefined
  try {
    client = await open()
    await client.mailboxOpen({ path: 'INBOX', readOnly: true })
    return { ok: true, message: '收信连接正常' }
  } catch (error) {
    return { ok: false, message: clip((error as Error).message, 200) }
  } finally {
    if (client !== undefined) await client.logout().catch(() => undefined)
  }
}

/** 发信端检查：只做 SMTP 握手验证，不投递任何邮件。 */
export async function probeOutgoing(open: () => Promise<SmtpTransportLike>, account: MailAccount): Promise<ProbeOutcome> {
  if (account.smtpHost === null) return { ok: false, message: '未配置发信服务器' }
  try {
    const transport = await open()
    await transport.verify()
    return { ok: true, message: '发信连接正常' }
  } catch (error) {
    return { ok: false, message: clip((error as Error).message, 200) }
  }
}
