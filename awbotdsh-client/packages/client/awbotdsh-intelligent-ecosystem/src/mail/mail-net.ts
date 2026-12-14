/**
 * AI 邮箱的收发层：IMAP 与 POP3 收取、RFC 822 解析、SMTP 发出与连通性检查。
 *
 * 本层不读配置、不写状态、也不调用模型：外部协议以参数注入（{@link ImapClientLike}、
 * {@link PopLines}、{@link SmtpTransportLike}、{@link MessageParser}），真实客户端的构造留在装配处，
 * 协议分支在这里被完整覆盖。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-net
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
  hasAttachments: boolean
  /** 自动邮件（no-reply、邮件列表、批量通知）：自动回复必须跳过。 */
  autoMail: boolean
}

/** 解析后的一封邮件：只需要头字段与纯文本。 */
export interface ParsedMessage {
  messageId?: string | null
  subject?: string | null
  date?: Date | string | null
  text?: string
  from?: { value?: Array<{ address?: string | undefined; name?: string | undefined }> } | null
  /** 只保留判断自动邮件所需的头字段（小写键）。 */
  headers?: Record<string, string>
}

/** 把原始字节变成头字段与正文的解析器。 */
export type MessageParser = (raw: Uint8Array) => Promise<ParsedMessage>

/** BODYSTRUCTURE 的最小形状：叶子节点带 part 号、类型与大小。 */
export interface BodyPartLike {
  part?: string | null
  type?: string | null
  subtype?: string | null
  size?: number | null
  childNodes?: BodyPartLike[] | null
  disposition?: string | null
  parameters?: { name?: string | null } | null
}

/** imapflow 每次 fetch 得到的条目。 */
export interface ImapFetchLike {
  uid?: number
  flags?: Set<string> | string[]
  envelope?: { subject?: string | null; from?: Array<{ address?: string; name?: string }> | null; date?: Date | null }
  source?: Uint8Array | null
  bodyStructure?: BodyPartLike | null
}

/** imapflow 暴露给本层的最小面。 */
export interface ImapClientLike {
  /** 建立并认证连接；ImapFlow 在首次命令前必须调用，否则抛 Connection not available。 */
  connect(): Promise<unknown>
  mailboxOpen(path: string, options?: { readOnly?: boolean }): Promise<unknown>
  search(criteria: Record<string, unknown>, options?: { uid?: boolean }): Promise<Array<number[] | number>>
  fetch(
    sequence: string,
    options: {
      uid: boolean
      envelope: boolean
      flags: boolean
      source: boolean
      bodyStructure?: boolean
    },
  ): AsyncIterable<ImapFetchLike>
  messageFlags(uids: number[], op: string, flags: string[]): Promise<unknown>
  logout(): Promise<void>
  /** 文件夹列表与移动是可选能力：服务端或客户端不支持时由调用方降级。 */
  list?(): Promise<Array<{ path?: string; name?: string; specialUse?: string }>>
  messageMove?(range: string, destination: string): Promise<unknown>
  /** 实时监听与空闲挂起也是可选能力，用于 IMAP IDLE。 */
  on?(event: 'exists' | 'close' | 'error', handler: (value?: unknown) => void): void
  idle?(): Promise<unknown>
  /** 往文件夹追加原始报文（服务器草稿箱）与下载附件也是可选能力。 */
  append?(path: string, content: string | Uint8Array, flags?: string[]): Promise<unknown>
  download?(uid: number, part: string): Promise<{ content: Uint8Array }>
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
  /** 逐封决定是否标记已读（规则可覆盖账号开关）；缺省回落到 autoRead。 */
  markSeen?(mail: { fromAddress: string; subject: string; hasAttachments: boolean }): boolean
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
export function firstSender(
  list: Array<{ address?: string | undefined; name?: string | undefined }> | null | undefined,
): { address: string; name: string } {
  const entry = list?.[0]
  return { address: clip(entry?.address, 320).toLowerCase(), name: clip(entry?.name, MAIL_LIMITS.nameChars) }
}

/** 正文只保留纯文本，并按草稿上限截断。 */
export function plainBody(parsed: ParsedMessage): string {
  return clip(parsed.text, MAIL_LIMITS.draftBodyChars)
}

/** BODYSTRUCTURE 里任意叶子带附件标记或文件名即视为有附件。 */
export function hasAttachmentParts(node: BodyPartLike | null | undefined): boolean {
  if (node === null || node === undefined) return false
  if (Array.isArray(node.childNodes) && node.childNodes.length > 0) {
    return node.childNodes.some(child => hasAttachmentParts(child))
  }
  const disposition = (node.disposition ?? '').toLowerCase()
  const filename = (node.parameters?.name ?? '').trim()
  return disposition === 'attachment' || filename !== ''
}

/** 取一个头字段：mailparser 给的是 Map，测试/适配层也可能给普通对象。 */
function headerOf(parsed: ParsedMessage, key: string): string {
  const headers: unknown = parsed.headers
  if (headers instanceof Map) {
    const value = (headers as Map<unknown, unknown>).get(key)
    return typeof value === 'string' ? value : ''
  }
  if (headers && typeof headers === 'object') {
    const value = (headers as Record<string, unknown>)[key]
    return typeof value === 'string' ? value : ''
  }
  return ''
}

/** 自动邮件判定：Auto-Submitted、List-Id 或批量优先级任一命中。 */
export function autoMailFromHeaders(parsed: ParsedMessage): boolean {
  if (headerOf(parsed, 'auto-submitted').trim() !== '') return true
  if (headerOf(parsed, 'list-id').trim() !== '') return true
  return /bulk|list|junk/i.test(headerOf(parsed, 'precedence'))
}

/** 从 BODYSTRUCTURE 收集可下载的附件片段。 */
export interface AttachmentPart {
  part: string
  name: string
  size: number
  type: string
}

export function attachmentPartsOf(node: BodyPartLike | null | undefined): AttachmentPart[] {
  const out: AttachmentPart[] = []
  const walk = (item: BodyPartLike | null | undefined): void => {
    if (item === null || item === undefined) return
    if (Array.isArray(item.childNodes) && item.childNodes.length > 0) {
      for (const child of item.childNodes) walk(child)
      return
    }
    const disposition = (item.disposition ?? '').toLowerCase()
    const name = (item.parameters?.name ?? '').trim()
    if ((disposition !== 'attachment' && name === '') || typeof item.part !== 'string' || item.part === '') return
    out.push({
      part: item.part,
      name: name || '未命名附件',
      size: Math.max(0, Number(item.size) || 0),
      type: `${item.type ?? 'application'}/${item.subtype ?? 'octet-stream'}`,
    })
  }
  walk(node)
  return out.slice(0, 30)
}

/** 最简纯文本 MIME：存服务器草稿箱用，正文 Base64。 */
export function buildDraftRaw(
  from: { name: string; address: string }, draft: { to: string; cc?: string; subject: string; body: string },
): string {
  const encodeText = (value: string): string =>
    (/^[\x20-\x7E]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`)
  const fromLine = from.name.trim() === '' ? from.address : `${encodeText(from.name)} <${from.address}>`
  const headers = [
    `From: ${fromLine}`,
    `To: ${draft.to}`,
    ...(draft.cc && draft.cc.trim() !== '' ? [`Cc: ${draft.cc}`] : []),
    `Subject: ${encodeText(draft.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ]
  const body = Buffer.from(draft.body, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n')
  return `${headers.join('\r\n')}\r\n\r\n${body}\r\n`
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
  await client.mailboxOpen(folder)
  const found = await client.search(options.unreadOnly ? { unseen: true } : { all: true }, { uid: true })
  const mails: ReceivedMail[] = []
  const markSeen: number[] = []
  for (const uid of flattenUids(found, options.limit)) {
    let subject = ''
    let from = { address: '', name: '' }
    let text = ''
    let messageId = ''
    let received = ''
    let unread = true
    let hasAttachments = false
    let lastParsed: ParsedMessage = {}
    for await (const item of client.fetch(String(uid), { uid: true, envelope: true, flags: true, source: true, bodyStructure: true })) {
      const flags = item.flags instanceof Set ? [...item.flags] : item.flags ?? []
      unread = !flags.includes('\\Seen')
      subject = clip(item.envelope?.subject, MAIL_LIMITS.subjectChars)
      from = firstSender(item.envelope?.from)
      received = stamp(item.envelope?.date)
      hasAttachments = hasAttachmentParts(item.bodyStructure)
      const parsed = await parse(item.source ?? new Uint8Array())
      lastParsed = parsed
      messageId = clip(parsed.messageId, 300)
      text = plainBody(parsed)
    }
    if (from.address === '' || (options.unreadOnly && !unread)) continue
    const key = messageId === '' ? `uid:${folder}:${uid}` : `mid:${messageId}`
    if (options.seen.has(key)) continue
    mails.push({
      key, uid: String(uid), subject, fromAddress: from.address, fromName: from.name, text,
      receivedAt: received, unread, hasAttachments, autoMail: autoMailFromHeaders(lastParsed),
    })
    const seenWanted = options.markSeen === undefined
      ? options.autoRead
      : options.markSeen({ fromAddress: from.address, subject, hasAttachments })
    if (seenWanted) markSeen.push(uid)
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
    const subject = clip(parsed.subject, MAIL_LIMITS.subjectChars)
    mails.push({
      key,
      uid: entry.uid,
      subject,
      fromAddress: from.address,
      fromName: from.name,
      text: plainBody(parsed),
      receivedAt: stamp(parsed.date),
      unread: true,
      // POP3 不解析 MIME 结构，附件信息不承诺。
      hasAttachments: false,
      autoMail: autoMailFromHeaders(parsed),
    })
    const seenWanted = options.markSeen === undefined
      ? options.autoRead
      : options.markSeen({ fromAddress: from.address, subject, hasAttachments: false })
    if (seenWanted) drop.push(entry.index)
  }
  for (const index of drop) await expectOk(lines, `DELE ${index}`, '无法标记已读')
  await expectOk(lines, 'QUIT', '退出失败')
  lines.end()
  return mails
}

/** 用 SMTP 发出一封草稿；调用方必须已经拿到用户的明确确认。 */
export async function sendViaSmtp(
  transport: SmtpTransportLike, account: MailAccount,
  draft: { toAddress: string; cc?: string; bcc?: string; subject: string; body: string }, secret: string,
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
    cc: draft.cc?.trim() ? draft.cc.trim() : undefined,
    bcc: draft.bcc?.trim() ? draft.bcc.trim() : undefined,
    subject: draft.subject,
    text: draft.body,
  })
}

/** 按去重键读一封邮件的头与纯文本正文；不存在时抛中文原因。 */
export async function readByKey(
  client: ImapClientLike, parse: MessageParser, key: string, folder: string,
): Promise<ReceivedMail> {
  await client.mailboxOpen(folder, { readOnly: true })
  const uids = await resolveUids(client, key, folder)
  if (uids.length === 0) throw new Error('邮件不存在或已被删除')
  const uid = uids[0]
  for await (const item of client.fetch(String(uid), { uid: true, envelope: true, flags: true, source: true, bodyStructure: true })) {
    const flags = item.flags instanceof Set ? [...item.flags] : item.flags ?? []
    const parsed = await parse(item.source ?? new Uint8Array())
    const from = firstSender(item.envelope?.from)
    const messageId = clip(parsed.messageId, 300)
    const resolvedKey = messageId === '' ? `uid:${folder}:${uid}` : `mid:${messageId}`
    return {
      key: resolvedKey,
      uid: String(uid),
      subject: clip(parsed.subject, MAIL_LIMITS.subjectChars) || clip(item.envelope?.subject, MAIL_LIMITS.subjectChars),
      fromAddress: from.address,
      fromName: from.name,
      text: plainBody(parsed),
      receivedAt: stamp(parsed.date ?? item.envelope?.date),
      unread: !flags.includes('\\Seen'),
      hasAttachments: hasAttachmentParts(item.bodyStructure),
      autoMail: autoMailFromHeaders(parsed),
    }
  }
  throw new Error('邮件内容为空或无法解析')
}

/** 统计一个文件夹的未读封数。 */
export async function countUnread(client: ImapClientLike, folder = 'INBOX'): Promise<number> {
  await client.mailboxOpen(folder, { readOnly: true })
  const found = await client.search({ unseen: true }, { uid: true })
  let total = 0
  for (const range of found) {
    if (typeof range === 'number') { total += 1; continue }
    const numbers = range.filter((value): value is number => typeof value === 'number')
    if (numbers.length > 0) total += Math.max(...numbers) - Math.min(...numbers) + 1
  }
  return total
}

/** 一个可选文件夹。 */
export interface MailFolder {
  path: string
  name: string
  specialUse?: string
}

/** 列出服务端文件夹；客户端不支持时抛中文原因。 */
export async function listFolders(client: ImapClientLike): Promise<MailFolder[]> {
  if (client.list === undefined) throw new Error('当前邮箱不支持文件夹列表')
  const rows = await client.list()
  return rows.flatMap((row) => {
    if (typeof row.path !== 'string' || row.path === '') return []
    const folder: MailFolder = { path: row.path, name: row.name || row.path }
    if (row.specialUse !== undefined) folder.specialUse = row.specialUse
    return [folder]
  })
}

/** 把一封邮件移到目标文件夹；需要服务端支持 MOVE。 */
export async function moveByKey(client: ImapClientLike, key: string, from: string, to: string): Promise<void> {
  if (client.messageMove === undefined) throw new Error('当前邮箱不支持移动邮件')
  await client.mailboxOpen(from)
  const uids = await resolveUids(client, key, from)
  if (uids.length === 0) throw new Error('邮件不存在或已被删除')
  await client.messageMove(String(uids[0]), to)
}

/** 列出任意文件夹最近的消息（只读，不标记已读）。 */
export async function listFolderMessages(
  client: ImapClientLike, parse: MessageParser, folder: string, limit: number,
): Promise<ReceivedMail[]> {
  await client.mailboxOpen(folder, { readOnly: true })
  const found = await client.search({ all: true }, { uid: true })
  const mails: ReceivedMail[] = []
  for (const uid of flattenUids(found, limit)) {
    for await (const item of client.fetch(String(uid), {
      uid: true, envelope: true, flags: true, source: true, bodyStructure: true,
    })) {
      const flags = item.flags instanceof Set ? [...item.flags] : item.flags ?? []
      const from = firstSender(item.envelope?.from)
      const parsed = await parse(item.source ?? new Uint8Array())
      const messageId = clip(parsed.messageId, 300)
      mails.push({
        key: messageId === '' ? `uid:${folder}:${uid}` : `mid:${messageId}`,
        uid: String(uid),
        subject: clip(parsed.subject, MAIL_LIMITS.subjectChars) || clip(item.envelope?.subject, MAIL_LIMITS.subjectChars),
        fromAddress: from.address,
        fromName: from.name,
        text: clip(parsed.text, 300),
        receivedAt: stamp(parsed.date ?? item.envelope?.date),
        unread: !flags.includes('\\Seen'),
        hasAttachments: hasAttachmentParts(item.bodyStructure),
        autoMail: autoMailFromHeaders(parsed),
      })
    }
  }
  return mails
}

/** 列出一封邮件的附件片段（名称、大小、类型、part 号）。 */
export async function listAttachments(client: ImapClientLike, key: string, folder: string): Promise<AttachmentPart[]> {
  await client.mailboxOpen(folder, { readOnly: true })
  const uids = await resolveUids(client, key, folder)
  if (uids.length === 0) throw new Error('邮件不存在或已被删除')
  for await (const item of client.fetch(String(uids[0]), {
    uid: true, envelope: false, flags: false, source: false, bodyStructure: true,
  })) {
    return attachmentPartsOf(item.bodyStructure)
  }
  return []
}

/** 下载一个附件片段；需要客户端支持 download。 */
export async function downloadAttachmentPart(
  client: ImapClientLike, key: string, folder: string, part: string,
): Promise<Uint8Array> {
  if (client.download === undefined) throw new Error('当前邮箱不支持附件下载')
  await client.mailboxOpen(folder, { readOnly: true })
  const [uid] = await resolveUids(client, key, folder)
  if (uid === undefined) throw new Error('邮件不存在或已被删除')
  const { content } = await client.download(uid, part)
  return content
}

/** 在文件夹列表里找草稿箱：优先 specialUse，其次名称/路径关键词。 */
export function findDraftsFolder(folders: MailFolder[]): MailFolder | undefined {
  return folders.find(folder => (/^drafts?$/i).test((folder.specialUse ?? '').replace(/^\\/, '')))
    ?? folders.find(folder => /draft|草稿/i.test(`${folder.specialUse ?? ''} ${folder.name} ${folder.path}`))
}

/** 往服务器草稿箱追加一封原始报文。 */
export async function appendDraft(client: ImapClientLike, folder: string, raw: string): Promise<void> {
  if (client.append === undefined) throw new Error('当前邮箱不支持服务器草稿箱')
  await client.append(folder, raw, ['\\Draft', '\\Seen'])
}

/** 用去重键找 UID：`uid:` 直接取，`mid:` 走 MESSAGE-ID 检索。 */
async function resolveUids(client: ImapClientLike, key: string, folder: string): Promise<number[]> {
  if (key.startsWith('uid:')) {
    const [, scope, uid] = key.split(':')
    if (scope !== folder) return []
    const value = Number(uid)
    return Number.isInteger(value) && value > 0 ? [value] : []
  }
  const messageId = key.startsWith('mid:') ? key.slice(4) : key
  if (messageId === '') return []
  const found = await client.search({ header: { 'message-id': messageId } }, { uid: true })
  return flattenUids(found, 1)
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
    await client.mailboxOpen('INBOX', { readOnly: true })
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
