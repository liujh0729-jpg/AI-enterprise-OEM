/**
 * 把邮箱引擎接到真实依赖上：本地状态目录、宿主凭据服务、宿主模型与知识库，以及收信定时器。
 *
 * 库对象通过 {@link MailLibraries} 注入，因此这一段可测；`realLibraries` 只做一次导入，
 * 不做任何决定。口令只进宿主 `ctx.credentials`，不写状态文件、不进日志。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-wiring
 */

import { join } from 'node:path'
import { ImapFlow } from 'imapflow'
import { simpleParser, type ParsedMail } from 'mailparser'
import nodemailer from 'nodemailer'
import { connect } from 'node:tls'
import { MailEngine, type MailChannels, type MailEngineDeps, type MailSecrets } from './mail-engine.ts'
import { imapClient, messageParser, pop3Lines, smtpTransport, type MailLibraries, type TcpSocket } from './mail-adapters.ts'
import { createGeneration, type MailLlm } from './mail-generate.ts'
import { MailStore, type MailAccount } from './mail-state.ts'
import type { ImapClientLike, ParsedMessage, SmtpTransportLike } from './mail-net.ts'
import type { MailPersona } from './mail-engine.ts'

/** 知识库与分身对本层的读取面。 */
export interface MailKnowledge {
  personas(): Promise<MailPersona[]>
  knowledge(query: string): Promise<string>
}

/** 装配需要的环境。 */
export interface MailWiring {
  store: MailStore
  engine: MailEngine
  /** 协议通道：实时收信按账号重新建立连接，因此与引擎共用同一套通道。 */
  channels: MailChannels
  libs: MailLibraries
  secrets: MailSecrets & { exists(name: string): Promise<boolean> }
}

/** ParsedMail 的 headers 是 Map；引擎按小写键读取，这里只做类型收窄，不改内容。 */
function asParsedMessage(mail: ParsedMail): ParsedMessage {
  return mail as unknown as ParsedMessage
}

/** 真实库的注入实现。 */
export function realLibraries(): MailLibraries {
  return {
    imap: (options): ImapClientLike => new ImapFlow(options) as unknown as ImapClientLike,
    smtp: (options): SmtpTransportLike => nodemailer.createTransport(options as never),
    parse: async (raw): Promise<ParsedMessage> => asParsedMessage(await simpleParser(new TextDecoder().decode(raw))),
    socket: (options): TcpSocket => connect(options),
  }
}

/** 凭据服务在邮箱层的最小面；由 `ctx.credentials` 提供。 */
export interface MailCredentialStore {
  get(ref: string): Promise<string | null>
  set(ref: string, value: string): Promise<void>
  /** 删除一个口令；删除不存在的引用应当是空操作。 */
  remove(ref: string): Promise<void>
  exists(ref: string): Promise<boolean>
}

/**
 * 把宿主凭据服务包成邮箱口令通道。
 *
 * 每个账号的收信与发信口令各是一个引用：`mailbox-<accountId>-<kind>`（大写、非字母数字换成下划线），
 * 满足凭据引用只能由字母、数字与下划线组成的约束。
 * @param credentials - 宿主凭据服务的读写面。
 */
export function credentialSecrets(credentials: MailCredentialStore): MailSecrets & { exists(name: string): Promise<boolean> } {
  const refOf = (name: string): string => `MAILBOX_${name.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`
  return {
    get: async name => await credentials.get(refOf(name)),
    set: async (name, value) => { await credentials.set(refOf(name), value) },
    remove: async (name) => { await credentials.remove(refOf(name)) },
    exists: async name => await credentials.exists(refOf(name)),
  }
}

/**
 * 建出邮箱引擎：状态在插件数据目录，口令在宿主凭据服务，模型与知识走宿主服务。
 * @param options - 数据目录、凭据通道、可注入的协议库、模型与知识库读取面。
 */
export async function createMailWiring(options: {
  dataDir: string
  credentials: MailCredentialStore
  libs?: MailLibraries
  llm: () => MailLlm | undefined
  knowledge?: MailKnowledge
  /** 技能包正文读取面；宿主没有技能服务时缺省。 */
  skill?: (name: string) => Promise<string>
  /** 技能包列表（名称与说明），供自动回复设置选择。 */
  listSkills?: () => Promise<Array<{ name: string; description: string }>>
  /** 宿主自动化任务服务；缺席时不能在自动任务里收信。 */
  schedule?: MailEngineDeps['schedule']
  /** 附件保存目录；缺省时附件下载被拒绝。 */
  attachmentsDir?: string
}): Promise<MailWiring> {
  const libs = options.libs ?? realLibraries()
  const secrets = credentialSecrets(options.credentials)
  const store = MailStore.open(join(options.dataDir, 'mailbox'))
  await store.refreshSecrets(name => secrets.exists(name))
  const channels: MailChannels = {
    imap: (account, secret) => imapClient(libs.imap, account, secret),
    pop3: account => Promise.resolve(pop3Lines(libs.socket, account)),
    smtp: (account, secret) => Promise.resolve(smtpTransport(libs.smtp, account, secret)),
    secret: async (account, kind) => await secrets.get(`mailbox-${account.id}-${kind}`) ?? '',
  }
  const engine = new MailEngine({
    store,
    secrets,
    channels,
    dataDir: options.dataDir,
    generation: createGeneration(options.llm),
    parse: messageParser(libs.parse),
    personas: async () => (options.knowledge === undefined ? [] : options.knowledge.personas()),
    knowledge: async query => (options.knowledge === undefined ? '' : options.knowledge.knowledge(query)),
    ...(options.skill === undefined ? {} : { skill: options.skill }),
    ...(options.listSkills === undefined ? {} : { listSkills: options.listSkills }),
    ...(options.schedule === undefined ? {} : { schedule: options.schedule }),
    ...(options.attachmentsDir === undefined ? {} : { attachmentsDir: options.attachmentsDir }),
  })
  return { store, engine, libs, secrets, channels }
}

/**
 * 邮箱动作的入口：每次动作前刷新口令快照，让刚添加的账号口令立即可见。
 * @param wiring - 装配好的邮箱。
 * @param action - 面板动作名。
 * @param input - 动作参数。
 */
export async function mailAction(wiring: MailWiring, action: string, input: Record<string, unknown> = {}): Promise<unknown> {
  await wiring.store.refreshSecrets(name => wiring.secrets.exists(name))
  return await wiring.engine.handle(action, input)
}

/** 收信定时器：每分钟检查一次到点的账号；返回停止函数。 */
export function startMailTimer(engine: MailEngine, warn: (message: string) => void, intervalMs = 60000): () => void {
  const timer = setInterval(() => {
    engine.runDue().catch((error: unknown) => {
      warn(error instanceof Error ? error.message : typeof error === 'string' ? error : '邮箱定时器异常')
    })
  }, intervalMs)
  return () => {
    clearInterval(timer)
  }
}

/**
 * IMAP 实时收信：每个启用的 IMAP 账号保持一条长连接，服务端有新邮件就收一轮；
 * 连接断开后按 {@link reconnectMs} 重连。
 *
 * 生命周期归本函数所有：停止时必须清理重连定时器并登出全部连接，
 * 否则账号被删除/插件卸载后仍会留着一组 IMAP 会话。
 * @param wiring - 装配好的邮箱。
 * @param warn - 记录异常；不把错误扔进定时器回调。
 * @param reconnectMs - 断线重连间隔。
 * @returns 停止函数：清定时器并登出全部连接。
 */
export function startMailIdle(wiring: MailWiring, warn: (message: string) => void, reconnectMs = 1000): () => void {
  let stopped = false
  // 停止标记在 await 之间可能被置位，收窄别名读的是当前值。
  const isStopped = (): boolean => stopped
  const clients = new Map<string, ImapClientLike>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  /** 每个账号连续失败次数：重连间隔按此指数退避，连上后清零。 */
  const failures = new Map<string, number>()
  const MAX_RECONNECT_MS = 60_000

  const backoff = (account: MailAccount): number => {
    // 首次失败按基础间隔，之后每失败一次翻倍，封顶 MAX_RECONNECT_MS。
    const count = failures.get(account.id) ?? 0
    return Math.min(reconnectMs * 2 ** Math.min(Math.max(0, count - 1), 6), Math.max(reconnectMs, MAX_RECONNECT_MS))
  }

  const schedule = (account: MailAccount): void => {
    if (stopped) return
    const timer = setTimeout(() => {
      timers.delete(timer)
      void connect(account)
    }, backoff(account))
    timers.add(timer)
  }

  const connect = async (account: MailAccount): Promise<void> => {
    if (stopped || clients.has(account.id)) return
    let client: ImapClientLike | undefined
    try {
      const secret = await wiring.channels.secret(account, 'incoming')
      client = await wiring.channels.imap(account, secret)
      if (isStopped()) {
        await client.logout().catch(() => undefined)
        return
      }
      clients.set(account.id, client)
      failures.delete(account.id)
      const current = client
      client.on?.('exists', () => {
        void wiring.engine.sync(account.id).catch((error: unknown) => {
          warn(error instanceof Error ? error.message : String(error))
        })
      })
      /** 同一连接只安排一次重连：close 与 error 可能先后都到。 */
      const drop = (): void => {
        if (clients.get(account.id) !== current) return
        clients.delete(account.id)
        failures.set(account.id, (failures.get(account.id) ?? 0) + 1)
        schedule(account)
      }
      client.on?.('close', drop)
      // 连接重置（ECONNRESET）时 ImapFlow 只发 error 不发 close：同样要重连，否则该账号永久掉线。
      client.on?.('error', drop)
      await client.mailboxOpen('INBOX')
      // 没有 idle 能力的客户端只是一次连接；断开事件仍由上面的 close 处理重连。
      await client.idle?.()
    } catch (error) {
      clients.delete(account.id)
      if (client !== undefined) await client.logout().catch(() => undefined)
      if (!isStopped()) {
        failures.set(account.id, (failures.get(account.id) ?? 0) + 1)
        warn(error instanceof Error ? error.message : String(error))
      }
      schedule(account)
    }
  }

  for (const account of wiring.store.state.accounts) {
    if (account.enabled && account.protocol === 'IMAP') void connect(account)
  }

  return () => {
    stopped = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const client of clients.values()) void client.logout().catch(() => undefined)
    clients.clear()
  }
}
