/**
 * 邮箱协议的真实通道装配：imapflow、nodemailer、mailparser，以及 POP3 的 TLS/socket 会话。
 *
 * 库对象与 connect 函数都以参数注入，本模块只负责“把账号变成协议客户端”，
 * 因此装配处可以决定用哪个实现，测试可以喂假对象。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-adapters
 */

import type { ImapClientLike, MessageParser, PopLines, SmtpTransportLike } from './mail-net.ts'
import { MAIL_PORTS, type ParsedMessage } from './mail-net.ts'
import type { MailAccount } from './mail-state.ts'

/** 建立 TCP/TLS 连接的函数形状。 */
export type SocketConnect = (options: { host: string; port: number; servername?: string }) => TcpSocket

/** 本层需要的 socket 事件面。 */
export interface TcpSocket {
  on(event: 'data', handler: (chunk: Buffer) => void): void
  on(event: 'close' | 'error', handler: (error?: unknown) => void): void
  write(chunk: string): void
  end(): void
}

/** IMAP 客户端构造函数的形状（imapflow 的 ImapFlow）。 */
export type ImapConstructor = (options: Record<string, unknown>) => ImapClientLike
/** SMTP 传输构造函数的形状（nodemailer 的 createTransport）。 */
export type SmtpConstructor = (options: Record<string, unknown>) => SmtpTransportLike
/** mailparser 的 simpleParser 形状。 */
export type RawParser = (raw: Uint8Array) => Promise<ParsedMessage>

/** 真实库的注入集合：装配处一次给齐，本层不再自行导入。 */
export interface MailLibraries {
  imap: ImapConstructor
  smtp: SmtpConstructor
  parse: RawParser
  socket: SocketConnect
}

/** 收信主机与缺省端口。 */
function incomingHost(account: MailAccount): { host: string; port: number } {
  if (account.imapHost === null) throw new Error('该账号没有配置收信服务器')
  const plain = account.encryption !== 'SSL'
  const fallback = account.protocol === 'POP3' ? (plain ? MAIL_PORTS.pop3Tls : MAIL_PORTS.pop3Ssl) : (plain ? MAIL_PORTS.imapTls : MAIL_PORTS.imapSsl)
  return { host: account.imapHost, port: account.imapPort ?? fallback }
}

/**
 * 构造并连接 IMAP 客户端。
 * ImapFlow 在首次命令前必须显式 connect()，否则任何命令都会抛 `Connection not available`；
 * 探测、收信、自动处理都经这一入口，因此连接在这里完成。
 */
export async function imapClient(construct: ImapConstructor, account: MailAccount, secret: string): Promise<ImapClientLike> {
  const { host, port } = incomingHost(account)
  const client = construct({ host, port, secure: account.encryption === 'SSL', auth: { user: account.email, pass: secret } })
  // ImapFlow 是 EventEmitter：没有 error 监听时，服务器重置连接（ECONNRESET）
  // 会直接抛成进程级未捕获异常。这里只做兜底吞掉，操作自身的失败仍经
  // await 的 reject 与调用方的 describeMailError 报告。
  client.on?.('error', () => undefined)
  await client.connect()
  return client
}

/** 构造 POP3 逐行会话；STARTTLS 与明文都按端口是否 TLS 选择通道。 */
export function pop3Lines(connect: SocketConnect, account: MailAccount): PopLines {
  const { host, port } = incomingHost(account)
  if (account.encryption === 'SSL') return streamLines(connect({ host, port, servername: host }))
  return streamLines(connect({ host, port }))
}

/** 构造 SMTP 传输。 */
export function smtpTransport(construct: SmtpConstructor, account: MailAccount, secret: string): SmtpTransportLike {
  if (account.smtpHost === null) throw new Error('该账号没有配置发信服务器')
  const port = account.smtpPort ?? (account.encryption === 'SSL' ? MAIL_PORTS.smtpSsl : MAIL_PORTS.smtpTls)
  return construct({
    host: account.smtpHost,
    port,
    secure: account.encryption === 'SSL',
    ...(account.encryption === 'NONE' ? { ignoreTLS: true } : {}),
    auth: { user: account.email, pass: secret },
  })
}

/** 用注入的解析器把原文变成头字段与正文。 */
export function messageParser(parse: RawParser): MessageParser {
  return async (raw) => {
    if (raw.byteLength === 0) return { subject: '', from: null }
    return parse(raw)
  }
}

/**
 * 把按块到达的 socket 变成按行读取的通道。
 *
 * 行分隔固定 CRLF；连接关闭或出错时，等待中的读取按 `null` 结束，让上层报“连接已断开”。
 */
export function streamLines(socket: TcpSocket): PopLines {
  let buffered = ''
  let closed = false
  const waiting: Array<(line: string | null) => void> = []
  const settle = (): void => {
    const index = buffered.indexOf('\r\n')
    if (index < 0 || waiting.length === 0) return
    const resolve = waiting.shift()
    const line = buffered.slice(0, index)
    buffered = buffered.slice(index + 2)
    resolve?.(line)
    if (waiting.length > 0) settle()
  }
  socket.on('data', (chunk) => {
    buffered += chunk.toString('utf8')
    settle()
  })
  const fail = () => {
    closed = true
    while (waiting.length > 0) waiting.shift()?.(null)
  }
  socket.on('close', fail)
  socket.on('error', fail)
  return {
    write: (line) => { socket.write(`${line}\r\n`) },
    read: () => new Promise((resolve) => {
      if (closed) {
        resolve(null)
        return
      }
      waiting.push(resolve)
      settle()
    }),
    end: () => { socket.end() },
  }
}
