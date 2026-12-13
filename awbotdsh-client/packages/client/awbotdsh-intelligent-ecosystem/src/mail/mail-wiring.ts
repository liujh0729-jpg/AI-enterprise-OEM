/**
 * 把邮箱引擎接到真实依赖上：本地状态目录、宿主凭据服务、宿主模型与知识库，以及收信定时器。
 *
 * 库对象通过 {@link MailLibraries} 注入，因此这一段可测；`realLibraries` 只做一次导入，
 * 不做任何决定。口令只进宿主 `ctx.credentials`，不写状态文件、不进日志。
 * @module @aipdd/dsh-awbotdsh-intelligent-work/mail-wiring
 */

import { join } from 'node:path'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import { connect } from 'node:tls'
import { MailEngine, type MailChannels, type MailSecrets } from './mail-engine.ts'
import { imapClient, messageParser, pop3Lines, smtpTransport, type MailLibraries, type TcpSocket } from './mail-adapters.ts'
import { createGeneration, type MailLlm } from './mail-generate.ts'
import { MailStore } from './mail-state.ts'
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
  libs: MailLibraries
  secrets: MailSecrets & { exists(name: string): Promise<boolean> }
}

/** 真实库的注入实现。 */
export function realLibraries(): MailLibraries {
  return {
    imap: (options): ImapClientLike => new ImapFlow(options) as unknown as ImapClientLike,
    smtp: (options): SmtpTransportLike => nodemailer.createTransport(options as never),
    parse: async (raw): Promise<ParsedMessage> => simpleParser(new TextDecoder().decode(raw)),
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
    remove: async name => { await credentials.remove(refOf(name)) },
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
    generation: createGeneration(options.llm),
    parse: messageParser(libs.parse),
    personas: async () => (options.knowledge === undefined ? [] : options.knowledge.personas()),
    knowledge: async query => (options.knowledge === undefined ? '' : options.knowledge.knowledge(query)),
  })
  return { store, engine, libs, secrets }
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
