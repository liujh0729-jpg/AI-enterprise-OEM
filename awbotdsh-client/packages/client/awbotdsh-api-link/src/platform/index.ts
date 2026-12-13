/**
 * AWBotDSH 平台账号（Host 半）：平台配对码绑定、主机状态与环境监测。
 *
 * 协议与桌面客户端一致：
 *   POST /api/public/awbotdsh/login      账号密码 → 30 天会话令牌
 *   POST /enterprise/bot-hosts/pair      会话令牌 → 桌面 Bot 主机与 bot_ 令牌（同名主机轮换令牌）
 *   POST /api/v1/bind/claim              平台生成的 XXXX-XXXX 配对码 → 平台会话 + bot_ 主机令牌
 * 密码只在登录时使用一次，不落盘；会话令牌与主机令牌存本机 0600 文件。
 * 心跳负责两件事：同步平台下发的模型授权（写入 llm-pi-ai provider）与轮询 RPA 任务；
 * 平台 Agent 指令的执行桥接尚未接入，领到后按失败回执。
 * 环境监测（/api/link/env/*）检查本机运行时、随包音视频后端、渲染服务与凭据是否存在，
 * 不在本页返回密钥值；安装/升级由宿主所有者在设置页显式触发。
 */
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir, hostname as osHostname } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'

/** 路由处理器收到的 Peer 作用域（由 WebServer 路由签名派生，不另外引入依赖）。 */
type Peer = Parameters<NonNullable<WebRoute['handler']>>[2]
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-connection'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings'
import { AIPDD_KEY_REF, anyKeyConfigured, awcoinBalance, clearKey, describeKey, readAipddKeyRaw, saveKey, testKey } from './api-key.ts'
import { aipddBaseUrl } from '../media/api.ts'
import { DirectLink, iceServersFromEnv, type DirectPlatformOffer } from './direct-link.js'
import { DirectTunnel } from './direct-tunnel.js'
import { CommandRunner, boardStatusOf, type PhoneTaskReport } from './command-runner.js'
import { WorkspaceBrowser } from './workspace-browser.js'
import { PhoneMessageBridge } from './link-bridge.js'
import { loadWeriftFactory } from './webrtc-factory.js'
import { TaskBoard, statusOf } from './task-board.js'
import { taskBoardTools } from './task-tools.js'
import { EnvironmentMonitor } from './env-monitor.js'
import { markAllMessagesRead, markMessageRead, readMessageCenter } from './message-center.ts'
import { OLLAMA_PROVIDER_ID, normalizeOllamaModels, ollamaProviderProfile, writeOllamaManifest } from './ollama.js'
import { P2PEnvService } from './p2p.js'
import { loadP2PEnvSettings } from '@deepseek-ai/dsh-p2p-core'
import { AssetsService } from './assets-service.js'
import type { DigitalAssetsConfig } from './assets-service.ts'
import { createP2PAssetOps } from './assets-p2p.js'
import type { PortReport } from './env-ports.js'
import { prependInstalledTools } from './env-probe.js'
import { envCheckTools } from './env-tools.js'
import type { EnvReport, Ipv6Check, Ipv6Gate } from './env-types.js'
import { failureDetail, strOf } from '../narrow.js'


export const name = 'awbotdsh-link'
export const inject = ['webServer', 'settings', 'credentials']

/** Read-only environment reports shared with other Host plugins through Cordis. */
export interface AWBotDSHEnvironmentService {
  scan(force?: boolean): Promise<EnvReport>
  ipv6(force?: boolean): Promise<Ipv6Check>
  ipv6Gate(force?: boolean): Promise<Ipv6Gate>
  ports(): Promise<PortReport>
}


/** 平台「模型设置」渠道同步到本机 DSH 模型配置后的状态。 */
export type PlatformModelDefaults = Partial<Record<'text' | 'vision' | 'image' | 'video' | 'asr' | 'audio', string>>

export interface PlatformModelSyncStatus {
  paired: boolean
  syncedAt: string
  providers: Array<{ id: string; key: string; name: string; models: string[] }>
  /** 平台「模型设置」按能力配置的默认模型 key。 */
  defaults: PlatformModelDefaults
  error: string
}

/** 供营销插件等本机插件按需催同步 / 读状态。 */
export interface PlatformModelService {
  sync(force?: boolean): Promise<PlatformModelSyncStatus>
  status(): PlatformModelSyncStatus
  /** 平台按能力配置的默认模型 key（未配置的能力为空）。 */
  defaults(): PlatformModelDefaults
}

/** 把本机文件放进平台数字资产，拿到可直接给模型使用的公网地址。 */
export interface PlatformAssetService {
  upload(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{ id: number; url: string }>
}

type ServerProfile = {
  baseUrl: string
  username: string
  avatar: string
  userToken: string
  token: string
  hostId: number
  hostName: string
  siteName: string
  pairedAt: string
}

type State = ServerProfile & {
  /** 按 serverUrl 归档的服务器档案；顶层字段是 active 档案的投影，兼容旧版 link.json。 */
  servers: Record<string, ServerProfile>
  active: string
}

const EMPTY: State = {
  baseUrl: '', username: '', avatar: '', userToken: '', token: '', hostId: 0, hostName: '', siteName: '', pairedAt: '',
  servers: {}, active: '',
}

function emptyState(): State {
  return { ...EMPTY, servers: {} }
}

/**
 * 平台 / 远程控件的应答：字段都按 unknown 读，用 stringOf / isRecord 收口。
 * 外部 HTTP JSON 与可选的 Remote 服务都在这个记录类型后，不让 any 进入业务分支。
 */
type JsonRecord = Record<string, unknown>

function recordOf(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

/** 服务器档案的字段校验：档案文件是外部输入，逐字段收口为 ServerProfile。 */
function profileOf(value: unknown): ServerProfile {
  const row = recordOf(value)
  return {
    baseUrl: stringOf(row.baseUrl),
    username: stringOf(row.username),
    avatar: stringOf(row.avatar),
    userToken: stringOf(row.userToken),
    token: stringOf(row.token),
    hostId: Number(row.hostId) || 0,
    hostName: stringOf(row.hostName),
    siteName: stringOf(row.siteName),
    pairedAt: stringOf(row.pairedAt),
  }
}

function modelDefaultsOf(value: unknown): PlatformModelDefaults {
  const raw = isRecord(value) ? value : {}
  const out: PlatformModelDefaults = {}
  for (const key of ['text', 'vision', 'image', 'video', 'asr', 'audio'] as const) {
    const model = stringOf(raw[key]).trim()
    if (model) out[key] = model
  }
  return out
}

function assetKindOf(filename: string): 'image' | 'video' | 'audio' | 'file' {
  const ext = extname(filename).toLowerCase()
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext)) return 'image'
  if (['.mp4', '.mov', '.webm', '.mkv', '.avi'].includes(ext)) return 'video'
  if (['.mp3', '.wav', '.m4a', '.aac', '.flac', '.opus', '.ogg'].includes(ext)) return 'audio'
  return 'file'
}

/**
 * JSON 对象判定：外部响应与档案文件都先按 unknown 收口，再经此守卫进入字段读取，
 * 不让 any 流进业务分支。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 把外部值写成文本。字符串原样返回，数字/布尔沿用 String 语义，
 * 对象等其它类型回退为默认值，避免 "[object Object]" 落进地址或文案。
 */
function stringOf(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return fallback
}

/**
 * 取记录里一个可调用成员。
 * `typeof row.x === 'function'` 只把成员收窄成无签名的 `Function`，调用它仍然没有类型；
 * 这里把收窄换成显式签名，入参与返回继续按 unknown 传递。
 * 服务方法依赖 `this`（如 agents.create 读 this.ctx），脱开原对象调用会丢失接收者，
 * 因此返回绑定到原对象的副本。
 * @param record - 已收口的记录。
 * @param name - 成员名。
 * @returns 可调用形式；成员不是函数时为 undefined。
 */
function methodOf(record: JsonRecord, name: string): ((...args: unknown[]) => unknown) | undefined {
  const value = record[name]
  return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(record) : undefined
}

let rootCtx: Context | null = null


/**
 * Remote 插件挂在根上下文上的控件面。实现来自外部包，这里只声明本文件用到的成员；
 * 成员全部可选，因为插件未就绪或版本较旧时可能缺项。
 */
interface RemoteControl {
  readonly claimBinding?: (input: { serverUrl: string; code: string }) => Promise<JsonRecord>
  readonly configure?: (input: { role: string; serverUrl: string; email: string; password: string }) => Promise<void>
  readonly activateServer?: (serverUrl: string) => Promise<void>
  /** 本机 Remote 的退出/清理：解绑时一并调用，否则换账号再绑定会被旧凭据拦成账号冲突。 */
  readonly logout?: () => Promise<unknown>
  /**
   * 主机侧 Remote 扫码配对（`start` / `status` / `confirm` / `cancel`）：
   * 手机直连配对时用它把中继配对并到同一次扫码里。
   */
  readonly hostPairing?: (action: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>
  /**
   * 主机扩展 RPC 注册：手机消息等 `awbot.*` 方法挂在 Remote 连接上，
   * 与远程会话同一条安全通道。远端版本较旧时缺这一项。
   */
  readonly registerHostRpc?: (name: string, handler: (params: unknown) => Promise<unknown>) => () => void
  /** 广播 `awbot.*` 事件给已连接的客户端，返回触达的客户端数。 */
  readonly emitHostEvent?: (topic: string, payload: unknown) => number
}

/** 读根上下文上的 Remote 控件；未提供时返回 undefined。 */
function remoteControl(): RemoteControl | undefined {
  const value: unknown = rootCtx?.get('dshRemoteControl')
  return isRecord(value) ? value : undefined
}

/**
 * 从 Remote 主机配对视图里取手机要扫的配对文本。
 * 视图就是 `HostPairingView`（aipdd-ds-harness-remote/src/pairing-contract.ts）：
 * 只有 `created` 状态带 `qrPayload`，内容是 `${serverUrl}/pair#v1.<scanSecret>`
 * 或 `{type:'dsh.remote.pairing', ...会话, serverUrl}` 的 JSON——与 Remote 面板二维码同一份文本。
 * 其余状态（已认领、已完成等）没有该字段，也就没有可扫的码。
 * @param view - `hostPairing('start')` 的返回。
 * @returns 去掉首尾空白的配对文本；没有时为空串。
 */
function pairingTextOf(view: JsonRecord | undefined): string {
  return stringOf(view?.qrPayload).trim()
}

function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function cleanBase(raw: unknown): string {
  const value = stringOf(raw).trim().replace(/\/+$/, '')
  if (!value) throw new Error('请填写平台地址')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('平台地址格式不正确')
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('平台地址只支持 http/https')
  return value
}

async function browserCaps(): Promise<{ windows: Array<Record<string, unknown>>; defaultId: string }> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(dshHome(), 'awbotdsh-browser', 'profiles.json'), 'utf8'))
    const record = recordOf(raw)
    const rows: unknown[] = Array.isArray(record.profiles) ? record.profiles : []
    const list = rows.slice(0, 200).map((p) => {
      const row = recordOf(p)
      return {
        id: stringOf(row.id),
        name: stringOf(row.name),
        groupName: stringOf(row.groupName),
        kernelVersion: '',
        lastOpenAt: row.lastOpenAt || null,
      }
    }).filter(p => p.id)
    return { windows: list, defaultId: stringOf(record.agentProfileId) }
  } catch {
    return { windows: [], defaultId: '' }
  }
}

let pluginCtx: Context | null = null

/**
 * 需要 settings/credentials 的写入上下文：优先用注入完成后的 pluginCtx；
 * 注入尚未完成（冷启动时序）时按调用惰性从根上下文取，仍不可用才返回 null。
 * @returns 同时具备 settings 与 credentials 的上下文，或 null。
 */
function servicesCtx(): Context | null {
  if (pluginCtx) return pluginCtx
  if (rootCtx && rootCtx.get('settings') !== undefined && rootCtx.get('credentials') !== undefined) return rootCtx
  return null
}

/**
 * 企业接口的基址：平台部署在 /api/backend 下。
 * 已带该后缀的地址原样使用；旧的 /api/v1 写法换算过来；其余补上后缀。
 * @param raw - 站点地址，例如 https://ae.example.cn
 * @returns 可直接拼 `/enterprise/...` 的基址。
 */
function apiRoot(raw: string): string {
  const base = raw.replace(/\/+$/, '')
  if (/\/api\/backend$/i.test(base)) return base
  if (/\/api\/v1$/i.test(base)) return base.replace(/\/api\/v1$/i, '/api/backend')
  return base + '/api/backend'
}

/**
 * Fill the built-in AIPDD credential from a platform-supplied AIPDD key.
 * First fill wins: an existing key is never overwritten, whichever source
 * (manual entry, the platform AIPDD channel, or the workbench grant) arrives first.
 */
async function fillAipddKey(host: Context, apiKey: string): Promise<void> {
  const value = apiKey.trim()
  if (!value) return
  const described = await host.credentials.describe(credentialRef(AIPDD_KEY_REF)).catch(() => null)
  if (described === null || described.configured) return
  await host.credentials.set(credentialRef(AIPDD_KEY_REF), value).catch(() => undefined)
}

async function ensurePlatformProvider(store: LinkStore, grant?: Record<string, unknown>): Promise<void> {
  const host = pluginCtx
  if (!host) return
  const status = store.status()
  const baseURL = stringOf(grant?.baseUrl) || apiRoot(status.baseUrl)
  if (!baseURL) return
  const model = stringOf(grant?.model) || 'deepseek-chat'
  const displayName = status.siteName || status.username || '平台'
  // 平台授权里没有上下文长度；deepseek-v4.1-flash 这类模型至少 128k。
  // 旧值 65536 会把常规工具集的上下文误判为溢出，可用环境变量覆盖。
  const contextWindow = Number(process.env.AWBOTDSH_PLATFORM_CONTEXT_WINDOW) || 128_000
  try {
    await host.settings.mutate('llm-pi-ai', [{
      op: 'set',
      path: ['providers', 'awbotdsh-platform'],
      value: {
        displayName,
        apiKeyEnv: 'AWBOTDSH_PLATFORM_KEY',
        api: 'openai-completions',
        baseURL,
        models: [{ id: model, name: model, contextWindow, maxTokens: 8192 }],
      },
    }])
  } catch {
    /* 设置尚未就绪时下一次心跳再试 */
  }
  const apiKey = stringOf(grant?.apiKey)
  if (apiKey) {
    try {
      await host.credentials.set(credentialRef('AWBOTDSH_PLATFORM_KEY'), apiKey)
    } catch {
      /* 凭据服务不可用时由用户在模型页手填 */
    }
    // 工作台授权的内置 AIPDD 渠道带的是同一个 AIPDD Key：空时并入内置 AIPDD，已有值不动。
    if (Number(grant?.channelId) === 0) await fillAipddKey(host, apiKey)
  }
}

/** 平台「模型设置」渠道注册到 DSH 后的供应商前缀；营销插件也按它识别平台模型。 */
const PLATFORM_MODEL_PROVIDER_PREFIX = 'awbotdsh-platform'
const MODEL_SYNC_MIN_INTERVAL_MS = 5 * 60_000

function modelProvidersFile(): string {
  return join(dshHome(), 'awbotdsh-link', 'model-providers.json')
}

function platformProviderId(channelKey: string): string {
  return `${PLATFORM_MODEL_PROVIDER_PREFIX}-${channelKey}`
}

function platformCredentialRef(channelKey: string): string {
  return `AWBOTDSH_PLATFORM_${channelKey.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}_KEY`
}

/** The single provider row shared with the AIPDD key in the API settings. */
const AIPDD_PROVIDER_ID = 'aipdd'
const AIPDD_DISPLAY_NAME = 'AIPDD'

function originOf(raw: string): string {
  try {
    return new URL(raw).origin.toLowerCase()
  } catch {
    return ''
  }
}

/** A platform channel whose upstream is AIPDD: its key is an AIPDD key, not a separate credential. */
function isAipddChannel(channelKey: string, baseUrl: string): boolean {
  if (channelKey.toLowerCase() === AIPDD_PROVIDER_ID) return true
  const origin = originOf(baseUrl)
  return origin !== '' && origin === originOf(aipddBaseUrl())
}

function isAipddDisplayName(displayName: string): boolean {
  return displayName.trim().replace(/^平台\s*·\s*/, '').toLowerCase() === AIPDD_DISPLAY_NAME.toLowerCase()
}

/** Provider routes and display names already configured in the effective pi-ai layer. */
function readPiAiProviders(host: Context): Map<string, string> {
  const descriptor = host.settings.describe().find(row => row.ns === 'llm-pi-ai')
  const providers = recordOf(recordOf(descriptor?.value).providers)
  return new Map(Object.entries(providers).map(([id, raw]) => [id, stringOf(recordOf(raw).displayName) || id]))
}

async function readModelProviderManifest(): Promise<PlatformModelSyncStatus> {
  try {
    const parsed: unknown = JSON.parse(await readFile(modelProvidersFile(), 'utf8'))
    const raw = isRecord(parsed) ? parsed : {}
    const providers = Array.isArray(raw.providers) ? raw.providers : []
    return {
      paired: false,
      syncedAt: stringOf(raw.syncedAt),
      providers: providers.flatMap((item) => {
        const row = isRecord(item) ? item : {}
        const id = stringOf(row.id).trim()
        const key = stringOf(row.key).trim()
        if (!id || !key) return []
        return [{
          id,
          key,
          name: stringOf(row.name) || key,
          models: Array.isArray(row.models) ? row.models.map(model => stringOf(model)) : [],
        }]
      }),
      defaults: modelDefaultsOf(raw.defaults),
      error: '',
    }
  } catch {
    return { paired: false, syncedAt: '', providers: [], defaults: {}, error: '' }
  }
}

async function writeModelProviderManifest(payload: {
  syncedAt: string
  providers: PlatformModelSyncStatus['providers']
  defaults?: PlatformModelDefaults
}): Promise<void> {
  const file = modelProvidersFile()
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(payload, null, 2), { mode: 0o600 })
  await chmod(file, 0o600).catch(() => undefined)
}

type PlatformCommand = {
  commandCode: string
  kind?: string
  title?: string
  instruction?: string
  cwd?: string
  mode?: string
  timeoutSec?: number
}

type RunningCommand = {
  controller: AbortController
  canceled: boolean
  timedOut: boolean
  agent?: AgentInstance | undefined
}

type AgentInstance = {
  model?: { select?: (options: { provider: string; model: string }) => void }
  session?: {
    id?: unknown
    seq?: number
    meta?: { cwd?: unknown }
    header?: { cwd?: unknown }
    append?: (type: string, data: unknown) => void
  }
  status?: string
  cancel?: (reason: { kind: string }) => void
  whenIdle?: () => Promise<void>
  followup?: (message: {
    id: string
    role: string
    content: Array<{ type: string; text: string }>
    source: { kind: string }
  }) => void
}

/** 平台指令回执里的 turn/end 原因；只认本项目用到的字段。 */
interface TurnReason {
  kind?: string
  error?: { message?: unknown; code?: unknown }
}

/**
 * 把 turn/end 事件的原因收口成 TurnReason。
 * @param value - 事件里的原始 reason 成员。
 * @returns 带 kind 与 error 成员的原因；非对象应答为 null。
 */
function turnReasonOf (value: unknown): TurnReason | null {
  if (!isRecord(value)) return null
  const kind = strOf(value.kind)
  const error = recordOf(value.error)
  return {
    ...(kind ? { kind } : {}),
    error: { message: error.message, code: error.code },
  }
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is Record<string, unknown> => isRecord(block) && block.type === 'text')
    .map(block => stringOf(block.text))
    .join('')
}

/** 平台账号与手机下发的状态机：登录/配对、心跳、指令队列与手机任务。 */
export class LinkStore {
  constructor(private readonly board: TaskBoard) {}
  private state: State = { ...EMPTY }
  private queue: PlatformCommand[] = []
  private draining = false
  private active = new Map<string, RunningCommand>()
  private get file(): string {
    return join(dshHome(), 'awbotdsh-link', 'link.json')
  }

  async init(): Promise<void> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (isRecord(raw)) {
        const servers: Record<string, ServerProfile> = {}
        for (const [key, value] of Object.entries(recordOf(raw.servers))) servers[key] = profileOf(value)
        this.state = { ...EMPTY, ...profileOf(raw), servers, active: stringOf(raw.active) }
      }
    } catch {
      this.state = emptyState()
    }
    this.state.hostId = this.state.hostId || 0
    this.state.avatar = strOf(this.state.avatar)
    if (!Object.keys(this.state.servers).length && this.state.baseUrl) this.persistProfile()
    if (!this.state.active) this.state.active = this.state.baseUrl || ''
    if (this.state.userToken) void this.refreshProfile()
  }

  /** 把顶层字段写回 servers[active]，顶层字段始终是 active 档案的投影。 */
  private persistProfile(): void {
    if (!this.state.baseUrl) return
    const profile: ServerProfile = {
      baseUrl: this.state.baseUrl,
      username: this.state.username,
      avatar: this.state.avatar,
      userToken: this.state.userToken,
      token: this.state.token,
      hostId: this.state.hostId,
      hostName: this.state.hostName,
      siteName: this.state.siteName,
      pairedAt: this.state.pairedAt,
    }
    this.state.servers = { ...this.state.servers, [profile.baseUrl]: profile }
    this.state.active = profile.baseUrl
  }

  private activateProfile(baseUrl: string): void {
    const profile = this.state.servers[baseUrl]
    if (!profile) throw new Error('服务器档案不存在')
    this.state.baseUrl = profile.baseUrl
    this.state.username = profile.username
    this.state.avatar = profile.avatar || ''
    this.state.userToken = profile.userToken
    this.state.token = profile.token
    this.state.hostId = profile.hostId
    this.state.hostName = profile.hostName
    this.state.siteName = profile.siteName
    this.state.pairedAt = profile.pairedAt
    this.state.active = profile.baseUrl
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(this.file, JSON.stringify(this.state, null, 2), { mode: 0o600 })
    await chmod(this.file, 0o600).catch(() => undefined)
  }

  status() {
    return {
      baseUrl: this.state.baseUrl,
      username: this.state.username,
      avatar: this.state.avatar,
      loggedIn: Boolean(this.state.userToken),
      paired: Boolean(this.state.token),
      hostId: this.state.hostId,
      hostName: this.state.hostName,
      siteName: this.state.siteName,
      pairedAt: this.state.pairedAt,
      active: this.state.active,
      servers: Object.values(this.state.servers).map(profile => ({
        baseUrl: profile.baseUrl,
        username: profile.username,
        siteName: profile.siteName,
        paired: Boolean(profile.token),
        active: profile.baseUrl === this.state.active,
      })),
    }
  }

  /** 平台 JSON 应答：只保证是对象，字段由调用方按需收口。 */
  private async call(pathname: string, init: RequestInit = {}, bearer = true): Promise<JsonRecord> {
    if (!this.state.baseUrl) throw new Error('还没有填写平台地址')
    // 企业接口挂在 /api/backend 下；/api/public/* 等其它面直接用站点根地址。
    const base = pathname.startsWith('/enterprise/') ? apiRoot(this.state.baseUrl) : this.state.baseUrl.replace(/\/+$/, '')
    const headers = new Headers()
    headers.set('accept', 'application/json')
    if (init.body) headers.set('content-type', 'application/json')
    if (bearer && this.state.userToken) headers.set('authorization', `Bearer ${this.state.userToken}`)
    // 调用方自带的头最后生效，与原先的对象展开顺序一致。
    for (const [key, value] of new Headers(init.headers)) headers.set(key, value)
    const res = await fetch(`${base}${pathname}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(20000),
    })
    const data: unknown = await res.json().catch((): null => null)
    if (res.status === 401) {
      await this.invalidateProfile()
      throw new Error('平台配对已失效，身份已清除：请到「设置 → 账号与余额」重新完成设备绑定')
    }
    const payload = recordOf(data)
    // 平台两套信封：public 面 `{ok:true,…}`，enterprise 面 `{code:0,message:'ok',data}`。
    if (!res.ok || !(payload.ok === true || payload.code === 0)) {
      throw new Error(stringOf(payload.message) || `平台返回 HTTP ${res.status}`)
    }
    return payload
  }

  /**
   * /AWBot：把后面的指令发到同一账号下已配对的手机，等它执行完再把结果带回 PC。
   * 手机上仍是原有的心跳领取与本地 Agent 执行，平台通道不需要新增方向。
   */
  async sendPhoneTask(
    instruction: unknown,
    signal?: AbortSignal,
  ): Promise<{ hostName: string; text: string }> {
    if (!this.state.userToken) throw new Error('请先在「设置 → 账号与余额」完成设备绑定')
    const text = stringOf(instruction).trim()
    if (!text) throw new Error('用法：/AWBot <要手机做的事>')

    const listed = await this.call('/enterprise/bot-hosts?kind=AWBOT', { method: 'GET' })
    const listedData = recordOf(listed.data)
    const hosts: unknown[] = Array.isArray(listedData.list) ? listedData.list : []
    if (!hosts.length) {
      throw new Error('还没有配对的 AWBot 手机，请先在「设置 → 账号与余额」里用手机扫码配对')
    }
    const rows = hosts.map(host => recordOf(host))
    const isOnline = (row: JsonRecord): boolean => row.online === true || row.status === 'ONLINE'
    const host = rows.find(isOnline) ?? rows[0] ?? {}
    const hostName = stringOf(host.name) || 'AWBot 手机'
    const online = isOnline(host)

    const hostId = Number(host.id)
    if (!Number.isInteger(hostId) || hostId <= 0) throw new Error('平台返回的手机设备缺少有效编号，请在平台「Agent-Bot」页刷新后重试')
    const sent = await this.call(
      `/enterprise/bot-hosts/${String(hostId)}/messages`,
      { method: 'POST', body: JSON.stringify({ text }) },
    )
    const commandCode = stringOf(recordOf(recordOf(sent.data).command).commandCode)
    if (!commandCode) return { hostName, text: `已下发到「${hostName}」` }
    if (!online) {
      return { hostName, text: `已排队：手机「${hostName}」上线后会执行这条指令。` }
    }

    const deadline = Date.now() + 10 * 60_000
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error('已取消等待手机执行')
      await new Promise(resolve => setTimeout(resolve, 2000))
      const conversation = await this.call(
        `/enterprise/bot-hosts/${Number(host.id)}/conversation`,
        { method: 'GET' },
      )
      const conversationData = recordOf(conversation.data)
      const commands: unknown[] = Array.isArray(conversationData.commands) ? conversationData.commands : []
      const row = commands.map(item => recordOf(item)).find(item => item.commandCode === commandCode)
      if (!row) continue
      const status = stringOf(row.status)
      if (status === 'DONE') {
        return {
          hostName,
          text: stringOf(row.resultText) || stringOf(row.text) || '手机已执行完成',
        }
      }
      if (status === 'FAILED' || status === 'CANCELED' || status === 'TIMEOUT') {
        throw new Error(
          `手机「${hostName}」${status === 'FAILED' ? '执行失败' : status === 'CANCELED' ? '已取消' : '执行超时'}：${stringOf(row.error) || stringOf(row.resultText) || status}`,
        )
      }
    }
    throw new Error(`等待手机「${hostName}」执行超时（10 分钟）`)
  }

  /**
   * 一次绑定：URL + 平台配对码。Remote 插件在同一 Server 上注册 host/client，
   * 平台内部解析顺带登记 Bot 主机并返回令牌；配对码由平台生成，客户端只负责输入。
   */
  async claim(baseUrl: unknown, code: unknown) {
    const url = cleanBase(baseUrl)
    const value = stringOf(code).trim().toUpperCase()
    if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(value)) throw new Error('请输入 XXXX-XXXX 格式的绑定码')
    const control = remoteControl()
    if (typeof control?.claimBinding !== 'function') {
      throw new Error('Remote 插件未就绪，请重启客户端后重试')
    }
    const result = await control.claimBinding({ serverUrl: url, code: value }).catch((reason: unknown) => {
      if (String(reason).includes('PAIRING_ACCOUNT_CONFLICT')) {
        throw new Error('本机已绑定该服务器上的其他账号，不能直接覆盖：请先解绑或退出登录，再重新生成配对码绑定')
      }
      throw reason
    })
    const bot = recordOf(result.bot)
    this.state.baseUrl = url
    this.state.username = stringOf(result.displayName) || stringOf(result.account)
    // 换账号重绑必须清掉旧账号头像，否则新档案顶着旧账号的脸；refreshProfile 会补新头像。
    this.state.avatar = ''
    this.state.siteName = stringOf(result.siteName)
    this.state.userToken = stringOf(result.platformToken)
    this.state.token = stringOf(bot.token)
    this.state.hostId = Number(bot.hostId) || 0
    this.state.hostName = stringOf(bot.hostName)
    this.state.pairedAt = new Date().toISOString()
    this.persistProfile()
    await this.persist()
    await ensurePlatformProvider(this)
    void this.refreshProfile()
    void this.syncModelChannels(true)
    if (this.state.token) this.startHeartbeat()
    return this.status()
  }

  /**
   * 平台账号密码登录：平台会话令牌 + 桌面 Bot 主机令牌一次拿到。
   * Remote 主机授权属于附加能力，失败不阻断平台绑定。
   */
  async login(baseUrl: unknown, username: unknown, password: unknown) {
    const url = cleanBase(baseUrl)
    const account = stringOf(username).trim()
    const secret = typeof password === 'string' ? password : ''
    if (!account) throw new Error('请填写平台账号')
    if (!secret) throw new Error('请填写平台密码')
    const response = await fetch(`${url}/api/public/awbotdsh/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ username: account, password: secret }),
      signal: AbortSignal.timeout(20000),
    })
    const payload = recordOf(await response.json().catch((): null => null))
    const platformToken = stringOf(payload.token)
    if (!response.ok || payload.ok !== true || !platformToken) {
      throw new Error(stringOf(payload.message) || '平台账号或密码不正确')
    }
    const control = remoteControl()
    if (typeof control?.configure === 'function') {
      try {
        await control.configure({ role: 'host', serverUrl: url, email: account, password: secret })
      } catch {
        /* 平台登录已成功：远程主机通道未授权时仍可用平台功能 */
      }
    }
    let host: { host: JsonRecord; token: string }
    try {
      host = await this.attachLoginHost(apiRoot(url), platformToken)
    } catch (reason: unknown) {
      // 平台登录已成功：主机登记失败也先把会话落盘，再报可重试的原因，不让整次绑定凭空消失。
      this.state.baseUrl = url
      this.state.username = stringOf(recordOf(payload.user).username) || account
      this.state.avatar = stringOf(recordOf(payload.user).avatar)
      this.state.userToken = platformToken
      this.state.token = ''
      this.state.hostId = 0
      this.state.hostName = ''
      this.state.siteName = stringOf(recordOf(payload.site).name)
      this.state.pairedAt = new Date().toISOString()
      this.persistProfile()
      await this.persist().catch(() => undefined)
      throw new Error(`平台账号已登录，桌面主机登记失败：${stringOf(reason instanceof Error ? reason.message : reason) || '未知错误'}。再点一次「登录」只重试主机登记`)
    }
    const hostRow = recordOf(host.host)
    this.state.baseUrl = url
    this.state.username = stringOf(recordOf(payload.user).username) || account
    this.state.avatar = stringOf(recordOf(payload.user).avatar)
    this.state.userToken = platformToken
    this.state.token = host.token
    this.state.hostId = Number(hostRow.id) || 0
    this.state.hostName = stringOf(hostRow.name)
    this.state.siteName = stringOf(recordOf(payload.site).name)
    this.state.pairedAt = new Date().toISOString()
    this.persistProfile()
    await this.persist()
    await ensurePlatformProvider(this)
    void this.syncModelChannels(true)
    if (this.state.token) this.startHeartbeat()
    return this.status()
  }

  /** 同名桌面主机复用并轮换令牌，避免重复登录触发唯一键冲突。 */
  private async attachLoginHost(baseUrl: string, platformToken: string): Promise<{ host: JsonRecord; token: string }> {
    const name = `${osHostname()} · AWBotDSH`
    const auth = { authorization: `Bearer ${platformToken}` }
    const paired = await fetch(`${baseUrl}/enterprise/bot-hosts/pair`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        name,
        platform: process.platform,
        clientKind: 'DESKTOP',
        deviceInfo: { hostname: osHostname(), platform: process.platform },
      }),
      signal: AbortSignal.timeout(20000),
    })
    const payload = recordOf(await paired.json().catch((): null => null))
    const pairedData = recordOf(payload.data)
    if (paired.ok && payload.code === 0 && pairedData.token) {
      return { host: recordOf(pairedData.host), token: stringOf(pairedData.token) }
    }
    const listed = await fetch(`${baseUrl}/enterprise/bot-hosts?kind=DESKTOP`, {
      headers: { ...auth, accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    })
    const listPayload = recordOf(await listed.json().catch((): null => null))
    const listData = recordOf(listPayload.data)
    const rows: unknown[] = Array.isArray(listData.list) ? listData.list : []
    const existing = rows.map(row => recordOf(row)).find(row => stringOf(row.name) === name)
    if (!existing) throw new Error(stringOf(payload.message) || '平台主机创建失败')
    const rotated = await fetch(`${baseUrl}/enterprise/bot-hosts/${Number(existing.id)}/rotate-token`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', accept: 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(20000),
    })
    const rotatedPayload = recordOf(await rotated.json().catch((): null => null))
    const rotatedData = recordOf(rotatedPayload.data)
    if (!rotated.ok || rotatedPayload.code !== 0 || !stringOf(rotatedData.token)) {
      throw new Error(stringOf(rotatedPayload.message) || '平台主机令牌获取失败')
    }
    return { host: existing, token: stringOf(rotatedData.token) }
  }

  /** 用平台会话读取数字资产台账一页。 */
  async listAssets(query: { page: number; pageSize: number; type?: string; keyword?: string }): Promise<{ list: Array<Record<string, unknown>>; total: number }> {
    const search = new URLSearchParams({ page: String(query.page), pageSize: String(query.pageSize) })
    if (query.type) search.set('type', query.type)
    if (query.keyword) search.set('keyword', query.keyword)
    const payload = await this.call(`/enterprise/content/digital-assets?${search.toString()}`, { method: 'GET' })
    const data = recordOf(payload.data)
    const rows: unknown[] = Array.isArray(data.list) ? data.list : []
    return { list: rows.map(row => recordOf(row)), total: Number(data.total) || rows.length }
  }

  /** 删除一个平台数字资产（台账即删，OSS 对象由平台尽力清理）。 */
  async removeAsset(id: number): Promise<void> {
    await this.call(`/enterprise/content/digital-assets/${String(id)}`, { method: 'DELETE' })
  }

  /**
   * 云数字资产管理是否就绪（只读探测，不上传、不写台账）。
   * 未绑定平台或登录失效时如实报未就绪并带原因，让调用方先引导配置而不是等到上传失败。
   */
  async assetStatus(): Promise<{ storageReady: boolean; detail: string }> {
    const base = this.state.baseUrl
    if (!base) return { storageReady: false, detail: '还没有绑定平台：请先在「设置 → 账号与余额」完成设备绑定' }
    if (!this.state.userToken) return { storageReady: false, detail: '平台登录已失效：请重新登录或完成设备绑定' }
    // 部分平台部署未提供存储状态接口；404 时按可用处理，由后续真实上传暴露存储问题。
    const payload = await this.call('/enterprise/content/digital-assets/status').catch((error: unknown): JsonRecord | never => {
      const message = error instanceof Error ? error.message : String(error)
      if (/404|不存在/u.test(message)) return { data: { storageReady: true, detail: '该平台部署未提供存储状态接口，按可用处理' } }
      throw error
    })
    const data = recordOf(payload.data)
    return { storageReady: data.storageReady === true, detail: stringOf(data.detail) }
  }

  /** 上传本机文件到平台数字资产，返回模型可直接读取的公网地址。 */
  async uploadAsset(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{ id: number; url: string }> {
    const base = this.state.baseUrl
    if (!base) throw new Error('还没有绑定平台：请先在「设置 → 账号与余额」完成设备绑定')
    if (!this.state.userToken) throw new Error('平台登录已失效：请重新登录或完成设备绑定后再上传素材')
    const filePath = stringOf(input.path).trim()
    if (!filePath) throw new Error('缺少要上传的本机文件')
    const filename = stringOf(input.filename) || basename(filePath)
    const bytes = await readFile(filePath)
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(bytes)]), filename)
    form.append('type', input.type || assetKindOf(filename))
    if (input.name) form.append('name', input.name)
    const response = await fetch(`${apiRoot(base)}/enterprise/content/digital-assets/upload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.state.userToken}`, accept: 'application/json' },
      body: form,
      signal: AbortSignal.timeout(120_000),
    })
    const payload = recordOf(await response.json().catch((): null => null))
    const assetData = recordOf(payload.data)
    const assetUrl = stringOf(assetData.url)
    if (response.status === 401) {
      // 会话失效与 call() 同一处理：清掉本机令牌，给出可行动的重新配对提示。
      this.state.userToken = ''
      await this.persist().catch(() => undefined)
      throw new Error('平台配对已失效：请在「设置 → 账号与余额」重新完成设备绑定后再上传')
    }
    if (!response.ok || payload.code !== 0 || !assetUrl) {
      throw new Error(stringOf(payload.message) || `数字资产上传失败（HTTP ${response.status}）：请确认平台数字资产存储已启用，或在「设置 → 账号与余额」重新配对`)
    }
    return { id: Number(assetData.id) || 0, url: assetUrl }
  }

  /** 用平台会话读取昵称、头像与站点名，补充旧档案缺失的资料。 */
  async refreshProfile(): Promise<void> {
    if (!this.state.baseUrl || !this.state.userToken) return
    const token = this.state.userToken
    try {
      const response = await fetch(`${this.state.baseUrl}/api/public/awbotdsh/session`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.state.userToken}`, accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      })
      const payload = recordOf(await response.json().catch((): null => null))
      if (!response.ok || payload.ok !== true) return
      // 迟到的会话应答不能复活已退出或已换绑的身份：令牌变了就整次作废。
      if (this.state.userToken !== token) return
      const username = stringOf(recordOf(payload.user).username)
      const avatar = stringOf(recordOf(payload.user).avatar)
      const siteName = stringOf(recordOf(payload.site).name)
      if (username === this.state.username && avatar === this.state.avatar && siteName === this.state.siteName) return
      if (username) this.state.username = username
      this.state.avatar = avatar
      if (siteName) this.state.siteName = siteName
      this.persistProfile()
      await this.persist()
    } catch {
      /* 平台离线时保留旧资料 */
    }
  }

  /**
   * 提交 AWBotDSH 建议：平台保存后投递到管理员 AI 客服，本机只转发。
   * @param module - 建议功能模块。
   * @param content - 建议内容。
   * @param clientRequestId - 同一次提交的重试键，避免重复建会话消息。
   */
  async suggest(module: unknown, content: unknown, clientRequestId: unknown): Promise<unknown> {
    const moduleValue = stringOf(module).trim().slice(0, 80)
    const contentValue = stringOf(content).trim().slice(0, 4000)
    if (!this.state.baseUrl || !this.state.userToken) {
      throw new Error('请先在「设置 → 账号与余额」完成设备绑定后再提建议')
    }
    if (!moduleValue) throw new Error('请填写建议功能模块')
    if (!contentValue) throw new Error('请填写建议内容')
    const requestId = typeof clientRequestId === 'string' ? clientRequestId.trim().slice(0, 64) : ''
    const response = await fetch(`${apiRoot(this.state.baseUrl)}/enterprise/feedback/suggestions`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${this.state.userToken}`,
      },
      body: JSON.stringify({
        module: moduleValue,
        content: contentValue,
        ...(requestId ? { clientRequestId: requestId } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const payload = recordOf(await response.json().catch((): null => null))
    if (response.status === 401) {
      await this.invalidateProfile()
      throw new Error('平台配对已失效，身份已清除：请到「设置 → 账号与余额」重新完成设备绑定')
    }
    if (!response.ok || payload.code !== 0) {
      throw new Error(stringOf(payload.message) || `平台返回 HTTP ${response.status}`)
    }
    return payload.data
  }

  /** 切换已绑定服务器：恢复该档案并让 Remote 插件切到同一 origin。 */
  async switchServer(baseUrl: unknown) {
    const base = cleanBase(baseUrl)
    this.activateProfile(base)
    await this.persist()
    const control = remoteControl()
    if (typeof control?.activateServer === 'function') await control.activateServer(base)
    this.stopHeartbeat()
    if (this.state.token) {
      void this.syncModelChannels(true)
      this.startHeartbeat()
    }
    return this.status()
  }

  /** 解绑当前服务器档案；还有其它档案时自动切到第一台。 */
  async unbind() {
    const base = this.state.baseUrl
    if (base) {
      // 解绑即作废该服务器的在途与排队指令：解绑后回执只会拿旧上下文撞 401，连累其它档案被清。
      this.cancel([...this.active.keys(), ...this.queue.map(row => row.commandCode)])
      const next = { ...this.state.servers }
      // 键是运行时拿到的服务器地址，只能动态删除。
      // oxlint-disable-next-line typescript/no-dynamic-delete -- 档案键来自用户输入的服务器地址。
      delete next[base]
      this.state.servers = next
    }
    const first = Object.values(this.state.servers)[0]
    await this.clearModelChannels()
    // 只删平台档案不够：本机 Remote 还留着该服务器的设备凭据，换账号再绑会报账号冲突。
    const control = remoteControl()
    if (typeof control?.logout === 'function') await control.logout().catch(() => undefined)
    if (first) {
      this.activateProfile(first.baseUrl)
      const control = remoteControl()
      if (typeof control?.activateServer === 'function') await control.activateServer(first.baseUrl)
      void this.syncModelChannels(true)
    } else {
      this.state = emptyState()
      this.stopHeartbeat()
    }
    await this.persist()
    return this.status()
  }

  private modelSync: PlatformModelSyncStatus = { paired: false, syncedAt: '', providers: [], defaults: {}, error: '' }
  private lastModelSyncAt = 0

  private async botCall(pathname: string): Promise<JsonRecord> {
    const base = this.state.baseUrl
    if (!base) throw new Error('还没有填写平台地址')
    const res = await fetch(`${base}${pathname}`, {
      headers: { accept: 'application/json', 'x-bot-token': this.state.token },
      redirect: 'manual',
      signal: AbortSignal.timeout(45_000),
    })
    const data = recordOf(await res.json().catch((): null => null))
    if (res.status === 401) {
      throw new Error('主机令牌已失效，请重新配对')
    }
    if (!res.ok || data.ok !== true) {
      throw new Error(stringOf(data.message) || `平台返回 HTTP ${res.status}`)
    }
    return data
  }

  /**
   * 把平台「模型设置」里的可用渠道注册成本机 DSH 模型供应商：
   * Key 只写本机凭据库，DSH 模型配置里只留凭据引用；渠道被删除 / 停用后
   * 同时撤掉对应的供应商与凭据。营销插件 GEO 从这个模型目录里选模型。
   */
  async syncModelChannels(force = false): Promise<PlatformModelSyncStatus> {
    if (!this.state.token) {
      this.modelSync = { paired: false, syncedAt: '', providers: [], defaults: {}, error: '' }
      return this.modelSync
    }
    if (!force && Date.now() - this.lastModelSyncAt < MODEL_SYNC_MIN_INTERVAL_MS) {
      return this.modelSync
    }
    // 冷启动时自动同步可能早于 settings/credentials 注入完成：此时不记录错误、允许下次重试，
    // 避免把一次时序问题固化成设置页上永久显示的失败。
    const opsCtx = servicesCtx()
    if (!opsCtx) {
      this.lastModelSyncAt = 0
      return this.modelSync
    }
    this.lastModelSyncAt = Date.now()
    try {
      const data = await this.botCall('/api/public/awbotdsh/model-config')
      const raw: unknown[] = Array.isArray(data.channels) ? data.channels : []
      const previous = await readModelProviderManifest()
      const previousIds = new Set(previous.providers.map(row => row.id))
      let localProviders: Map<string, string>
      try {
        localProviders = readPiAiProviders(opsCtx)
      } catch {
        localProviders = new Map()
      }
      const next: PlatformModelSyncStatus['providers'] = []
      const ops: SettingsPathOp[] = []
      for (const item of raw) {
        const channel = recordOf(item)
        const key = stringOf(channel.key).trim()
        const baseUrl = stringOf(channel.baseUrl).trim()
        const apiKey = stringOf(channel.apiKey).trim()
        const models: string[] = Array.isArray(channel.models)
          ? channel.models.map(model => stringOf(model).trim()).filter(Boolean).slice(0, 200)
          : []
        if (!key || !baseUrl || !apiKey) continue
        if (isAipddChannel(key, baseUrl)) {
          // 平台下发的 AIPDD Key 并入内置 AIPDD；先填的为准，已有值绝不覆盖。
          await fillAipddKey(opsCtx, apiKey)
          if (!models.length) continue
          // 用户已经填过自己的 AIPDD 路由时不再写入第二条；旧的「平台 · AIPDD」由清单差集撤掉。
          const owns = previousIds.has(AIPDD_PROVIDER_ID) || previousIds.has(platformProviderId(key))
          const userRoute = (localProviders.has(AIPDD_PROVIDER_ID) && !owns)
            || [...localProviders].some(([id, displayName]) =>
              id !== AIPDD_PROVIDER_ID
              && !id.startsWith(PLATFORM_MODEL_PROVIDER_PREFIX)
              && isAipddDisplayName(displayName))
          if (userRoute || next.some(row => row.id === AIPDD_PROVIDER_ID)) continue
          ops.push({
            op: 'set',
            path: ['providers', AIPDD_PROVIDER_ID],
            value: {
              displayName: AIPDD_DISPLAY_NAME,
              apiKeyEnv: AIPDD_KEY_REF,
              api: channel.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
              baseURL: baseUrl,
              models: models.map(model => ({ id: model, name: model })),
            },
          })
          next.push({ id: AIPDD_PROVIDER_ID, key, name: AIPDD_DISPLAY_NAME, models })
          continue
        }
        if (!models.length) continue
        const ref = platformCredentialRef(key)
        try {
          await opsCtx.credentials.set(credentialRef(ref), apiKey)
        } catch {
          continue
        }
        const id = platformProviderId(key)
        ops.push({
          op: 'set',
          path: ['providers', id],
          value: {
            displayName: `平台 · ${stringOf(channel.name) || key}`,
            apiKeyEnv: ref,
            api: channel.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
            baseURL: baseUrl,
            models: models.map(model => ({ id: model, name: model })),
          },
        })
        next.push({ id, key, name: stringOf(channel.name) || key, models })
      }
      const nextIds = new Set(next.map(row => row.id))
      for (const old of previous.providers) {
        if (!nextIds.has(old.id)) ops.push({ op: 'unset', path: ['providers', old.id] })
      }
      if (ops.length) await opsCtx.settings.mutate('llm-pi-ai', ops)
      const staleRefs = previous.providers
        .filter(row => !nextIds.has(row.id))
        .map(row => platformCredentialRef(row.key))
      for (const ref of staleRefs) {
        await opsCtx.credentials.unset(credentialRef(ref)).catch(() => undefined)
      }
      const syncedAt = new Date().toISOString()
      const defaults = modelDefaultsOf(data.defaults)
      await writeModelProviderManifest({ syncedAt, providers: next, defaults })
      this.modelSync = { paired: true, syncedAt, providers: next, defaults, error: '' }
    } catch (error: unknown) {
      this.modelSync = {
        ...this.modelSync,
        paired: true,
        error: stringOf(error instanceof Error ? error.message : error) || '同步失败',
      }
      opsCtx?.logger?.warn?.(`平台模型配置同步失败：${this.modelSync.error}`)
    }
    return this.modelSync
  }

  modelSyncStatus(): PlatformModelSyncStatus {
    // 旧版本曾在冷启动时把「服务未就绪」缓存成持久错误；服务就绪后不再展示这条过时信息。
    if (this.modelSync.error === '本地模型配置服务未就绪' && servicesCtx()) {
      this.modelSync = { ...this.modelSync, error: '' }
    }
    return structuredClone(this.modelSync)
  }

  /** 解绑 / 退出：撤掉本机已注册的平台模型供应商与凭据。 */
  async clearModelChannels(): Promise<void> {
    const previous = await readModelProviderManifest()
    const opsCtx = servicesCtx()
    if (opsCtx && previous.providers.length) {
      const ops = previous.providers.map(row => ({ op: 'unset' as const, path: ['providers', row.id] }))
      await opsCtx.settings.mutate('llm-pi-ai', ops).catch(() => undefined)
      for (const row of previous.providers) {
        await opsCtx.credentials.unset(credentialRef(platformCredentialRef(row.key))).catch(() => undefined)
      }
    }
    await writeModelProviderManifest({ syncedAt: '', providers: [], defaults: {} }).catch(() => undefined)
    this.modelSync = { paired: false, syncedAt: '', providers: [], defaults: {}, error: '' }
    this.lastModelSyncAt = 0
  }

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  startHeartbeat(): void {
    if (this.heartbeatTimer) return
    this.heartbeatTimer = setInterval(() => void this.heartbeat(), 5000)
    void this.heartbeat()
  }
  async heartbeat(): Promise<void> {
    if (!this.state.token) return
    void this.syncModelChannels(false)
    try {
      const data = await this.call('/api/public/awbotdsh/heartbeat', {
        method: 'POST',
        headers: { 'x-bot-token': this.state.token },
        body: JSON.stringify({
          clientVersion: '0.3.0',
          platform: process.platform,
          caps: { client: { channel: 'awbotdsh', version: '0.3.0' }, agent: { fingerprint: await browserCaps() } },
        }),
      }, false)
      if (data.modelGrant || data.grantUnchanged === false) {
        const grant = recordOf(data.modelGrant)
        if (grant.baseUrl && grant.model) {
          await mkdir(dirname(join(dshHome(), 'awbotdsh-link', 'model.json')), { recursive: true })
          await writeFile(join(dshHome(), 'awbotdsh-link', 'model.json'), JSON.stringify(grant, null, 2), { mode: 0o600 })
          await ensurePlatformProvider(this, grant)
        }
        // 平台模型设置变化时（授权指纹变了）立即重同步全部渠道
        if (data.grantUnchanged === false) void this.syncModelChannels(true)
      }
      const commands: unknown[] = Array.isArray(data.commands) ? data.commands : []
      if (commands.length) this.enqueue(commands.map(command => recordOf(command) as PlatformCommand))
      if (Array.isArray(data.stop)) this.cancel(data.stop.map(code => stringOf(code)))
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : ''
      if (message.includes('配对已失效')) this.stopHeartbeat()
    }
  }

  private enqueue(commands: PlatformCommand[]): void {
    for (const command of commands) {
      if (!command.commandCode) continue
      if (this.active.has(command.commandCode) || this.queue.some(row => row.commandCode === command.commandCode)) continue
      this.queue.push(command)
      this.board.syncPlatform({
        commandCode: command.commandCode,
        title: stringOf(command.title) || stringOf(command.instruction).slice(0, 60) || '平台任务',
        hostName: this.state.hostName,
        status: 'queued',
      })
    }
    void this.drain()
  }

  private cancel(codes: string[]): void {
    for (const code of codes) {
      const index = this.queue.findIndex(row => row.commandCode === code)
      if (index >= 0) {
        const [command] = this.queue.splice(index, 1)
        if (command) void this.finish(command, { ok: false, canceled: true, errorMessage: '已取消' })
        continue
      }
      const entry = this.active.get(code)
      if (!entry || entry.canceled) continue
      entry.canceled = true
      try {
        entry.agent?.cancel?.({ kind: 'user' })
      } catch {
        /* 已结束的 Agent 不需要再取消 */
      }
      entry.controller.abort()
    }
  }

  /** 用户从任务表关掉一条平台任务：撤销执行，回执收口时任务表同步为已取消。 */
  cancelPlatform(commandCode: string): void {
    this.cancel([commandCode])
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.queue.length) {
        const command = this.queue.shift()
        if (!command) continue
        await this.execute(command)
      }
    } finally {
      this.draining = false
      if (this.queue.length) void this.drain()
    }
  }

  private async readGrant(): Promise<JsonRecord | null> {
    try {
      const parsed: unknown = JSON.parse(await readFile(join(dshHome(), 'awbotdsh-link', 'model.json'), 'utf8'))
      return isRecord(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  /**
   * 心跳写入的平台模型授权（`$DSH_HOME/awbotdsh-link/model.json`）：手机拉设置时整份下发。
   * 缺 baseUrl 或 model 视为无效授权返回 null；apiKey 按存储原样返回，可能为空。
   * @returns 授权字段，或 null。
   */
  async currentModelGrant(): Promise<{ baseUrl: string; protocol: string; apiKey: string; model: string } | null> {
    const grant = await this.readGrant()
    const baseUrl = stringOf(grant?.baseUrl).trim()
    const model = stringOf(grant?.model).trim()
    if (!baseUrl || !model) return null
    return { baseUrl, protocol: stringOf(grant?.protocol), apiKey: stringOf(grant?.apiKey), model }
  }

  private async sendProgress(commandCode: string, text: string, sessionId: string): Promise<boolean> {
    if (!text) return false
    try {
      const data = await this.call('/api/public/awbotdsh/progress', {
        method: 'POST',
        headers: { 'x-bot-token': this.state.token },
        body: JSON.stringify({ commandCode, text: text.slice(0, 4000), acpSessionId: sessionId }),
      }, false)
      return data.cancelRequested === true
    } catch {
      return false
    }
  }

  private async finish(command: PlatformCommand, outcome: {
    ok: boolean
    canceled?: boolean
    text?: string
    errorMessage?: string
    failReason?: string
    workspace?: string
    sessionId?: string
  }): Promise<void> {
    await this.call('/api/public/awbotdsh/result', {
      method: 'POST',
      headers: { 'x-bot-token': this.state.token },
      body: JSON.stringify({
        commandCode: command.commandCode,
        ok: outcome.ok,
        canceled: outcome.canceled === true,
        text: stringOf(outcome.text).slice(0, 20000),
        errorMessage: stringOf(outcome.errorMessage).slice(0, 500),
        failReason: stringOf(outcome.failReason).slice(0, 64),
        acpSessionId: stringOf(outcome.sessionId).slice(0, 80),
        effectiveWorkspace: stringOf(outcome.workspace).slice(0, 300),
      }),
    }, false).catch(() => undefined)
    // 任务表跟随回执收口：用户先关掉的任务不会被迟到的回执改回来。
    this.board.syncPlatform({
      commandCode: command.commandCode,
      title: stringOf(command.title) || '平台任务',
      hostName: this.state.hostName,
      status: outcome.canceled ? 'canceled' : outcome.ok ? 'done' : 'failed',
      detail: outcome.canceled ? '已取消' : outcome.ok ? '' : stringOf(outcome.errorMessage),
    })
  }

  /**
   * 用 DSH 原生 Agent 执行一条平台指令：新会话、平台模型授权、无人工审批，
   * 文本增量转成 /progress，回合结束把最终回复写回 /result。
   */
  private async execute(command: PlatformCommand): Promise<void> {
    const ctx = pluginCtx
    const entry: RunningCommand = { controller: new AbortController(), canceled: false, timedOut: false }
    this.active.set(command.commandCode, entry)
    this.board.syncPlatform({
      commandCode: command.commandCode,
      title: stringOf(command.title) || '平台任务',
      hostName: this.state.hostName,
      status: 'running',
    })
    const cleanups: Array<() => void> = []
    let timer: ReturnType<typeof setTimeout> | null = null
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    let sessionId = ''
    let workspace = stringOf(command.cwd)
    let progress = ''
    let finalText = ''
    let turnReason: TurnReason | null = null
    // 只在事件回调里赋值：用函数读取，避免 TypeScript 把变量在回调外收窄成 null。
    const reason = (): TurnReason | null => turnReason
    // flushTimer 只在 schedule 的回调里赋值：同样用函数读取，避免收窄成 null。
    const pendingFlush = (): ReturnType<typeof setTimeout> | null => flushTimer
    try {
      if (!ctx) throw new Error('DSH 宿主上下文不可用')
      const agents: unknown = ctx.get('agents')
      if (!isRecord(agents) || typeof agents.create !== 'function') throw new Error('当前 DSH 没有可用的 Agent 服务')
      // 平台只下发任务，不指定模型：执行用客户端自己当前的模型选择。
      let selection: { provider?: string; model?: string } | undefined
      try {
        const defaults: unknown = ctx.get('agentDefaultModel')
        const currentSelection = isRecord(defaults) ? methodOf(defaults, 'currentSelection') : undefined
        if (currentSelection) {
          const raw = recordOf(currentSelection())
          const provider = strOf(raw.provider)
          const model = strOf(raw.model)
          selection = { ...(provider ? { provider } : {}), ...(model ? { model } : {}) }
        }
      } catch {
        selection = undefined
      }
      const agentOptions = selection?.provider && selection.model
        ? { provider: selection.provider, model: selection.model }
        : undefined
      // agents.create 读 this.ctx：必须保留服务作为接收者。
      const createAgent = (agents.create as (options: Record<string, unknown>) => Promise<unknown>).bind(agents)
      const create = (cwd: string | undefined, withModel: boolean): Promise<unknown> => createAgent({
        sessionId: `session-${randomUUID()}`,
        ...(cwd ? { meta: { cwd } } : {}),
        ...(withModel && agentOptions ? { agentOptions } : {}),
        signal: entry.controller.signal,
        setup: (_agentCtx: unknown, raw: unknown) => {
          try {
            const agent = recordOf(raw)
            const model = recordOf(agent.model)
            const select = methodOf(model, 'select')
            if (withModel && agentOptions && select) select(agentOptions)
          } catch {
            /* 平台 provider 尚未写入时沿用默认模型 */
          }
        },
      })
      sessionId = `session-${randomUUID()}`
      let handle: unknown
      const attempts: Array<{ cwd?: string; withModel: boolean }> = [
        ...(workspace ? [{ cwd: workspace, withModel: Boolean(agentOptions) }] : []),
        { withModel: Boolean(agentOptions) },
        ...(agentOptions ? [{ withModel: false }] : []),
      ]
      let lastError: unknown
      for (const attempt of attempts) {
        try {
          handle = await create(attempt.cwd, attempt.withModel)
          break
        } catch (error: unknown) {
          lastError = error
        }
      }
      if (!handle) throw lastError instanceof Error ? lastError : new Error(stringOf(lastError) || '无法创建 Agent 会话')
      const handleRow = recordOf(handle)
      const agent = recordOf(handleRow.agent)
      const agentSession = recordOf(agent.session)
      sessionId = stringOf(agentSession.id) || stringOf(handleRow.sessionId) || sessionId
      entry.agent = agent
      workspace = workspace || stringOf(recordOf(agentSession.meta).cwd) || stringOf(recordOf(agentSession.header).cwd)
      try {
        const presets: unknown = ctx.get('permissionPresets')
        const preset = command.mode === 'allow-all' ? 'danger-full-access'
          : command.mode === 'deny' ? 'read-only' : 'workspace-write'
        if (isRecord(presets)) methodOf(presets, 'set')?.(agent.session, preset)
        // 平台指令无人值守，审批开着会永远等不到人：一律 never，靠沙箱边界兜底。
        methodOf(agentSession, 'append')?.('approval/policy', { policy: 'never' })
      } catch {
        /* 权限服务不可用时沿用会话默认 */
      }
      const cancelAgent = (): void => {
        try {
          methodOf(agent, 'cancel')?.({ kind: 'user' })
        } catch {
          /* 已结束 */
        }
      }
      const timeoutSec = Math.max(10, Number(command.timeoutSec) || 600)
      timer = setTimeout(() => {
        entry.timedOut = true
        cancelAgent()
      }, timeoutSec * 1000)
      const flush = async (force = false): Promise<void> => {
        const chunk = progress
        if (!chunk) return
        progress = ''
        const cancelRequested = await this.sendProgress(command.commandCode, chunk, sessionId)
        if (cancelRequested && !entry.canceled) {
          entry.canceled = true
          cancelAgent()
        }
        if (force) await Promise.resolve()
      }
      const schedule = (): void => {
        if (flushTimer) return
        flushTimer = setTimeout(() => {
          flushTimer = null
          void flush()
        }, 700)
      }
      const offStream = ctx.on('agent/assistant-stream', (payload: unknown) => {
        const row = recordOf(payload)
        if (row.agent !== agent.session || recordOf(row.frame).type !== 'chunk') return
        const chunk = recordOf(recordOf(row.frame).chunk)
        if (chunk.type === 'text-delta' && chunk.text) {
          progress += stringOf(chunk.text)
          schedule()
        }
      })
      if (typeof offStream === 'function') cleanups.push(() => { (offStream as () => void)() })
      const offSession = ctx.on('session/event', (session: unknown, event: unknown) => {
        if (session !== agent.session) return
        const row = recordOf(event)
        const data = recordOf(row.data)
        if (row.type === 'assistant/message') {
          finalText = textOf(recordOf(data.message).content) || finalText
        } else if (row.type === 'tool/call') {
          progress += `\n• ${stringOf(data.name) || '工具'}\n`
          schedule()
        } else if (row.type === 'turn/end') {
          turnReason = turnReasonOf(data.reason)
        }
      })
      if (typeof offSession === 'function') cleanups.push(() => { (offSession as () => void)() })
      if (await this.sendProgress(command.commandCode, `${stringOf(command.title) || '平台指令'}：开始执行\n`, sessionId)) {
        entry.canceled = true
        cancelAgent()
      }
      const followup = methodOf(agent, 'followup')
      if (!followup) throw new Error('当前 DSH 的 Agent 不支持追加消息')
      followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: stringOf(command.instruction) }],
        source: { kind: 'user' },
      })
      const subagents: unknown = ctx.get('subagents')
      const waitForTreeWork = isRecord(subagents) ? methodOf(subagents, 'waitForTreeWork') : undefined
      for (;;) {
        const whenIdle = methodOf(agent, 'whenIdle')
        if (!whenIdle) break
        await whenIdle()
        const idleSeq = agentSession.seq
        const treeBusy = waitForTreeWork ? Boolean(await waitForTreeWork(agent)) : false
        if (!treeBusy && agent.status === 'idle' && agentSession.seq === idleSeq) break
      }
      const pending = pendingFlush()
      if (pending) {
        clearTimeout(pending)
        flushTimer = null
      }
      await flush()
      try {
        const sessions: unknown = ctx.get('sessions')
        if (isRecord(sessions) && typeof sessions.flush === 'function') await (sessions.flush as (target: unknown) => Promise<void>)(agent.session)
      } catch {
        /* 落盘失败不影响本次回执 */
      }
      const canceled = !entry.timedOut && (entry.canceled || reason()?.kind === 'aborted')
      const ok = !canceled && reason()?.kind === 'completed'
      let errorMessage = ''
      if (!ok && !canceled) {
        errorMessage = entry.timedOut
          ? `执行超时（${timeoutSec} 秒）`
          : reason()?.kind === 'error'
            ? [stringOf(reason()?.error?.code), stringOf(reason()?.error?.message)].filter(Boolean).join('：') || '执行失败'
            : reason()?.kind
              ? `执行未完成：${reason()?.kind}`
              : '执行未返回结果'
      }
      await this.finish(command, {
        ok,
        canceled,
        text: finalText || progress,
        errorMessage,
        failReason: entry.timedOut
          ? 'TIMEOUT'
          : canceled
            ? 'CANCELED'
            : reason()?.kind === 'error' ? stringOf(reason()?.error?.code) : '',
        workspace,
        sessionId,
      })
    } catch (error: unknown) {
      await this.finish(command, {
        ok: false,
        canceled: entry.canceled,
        text: finalText,
        errorMessage: failureDetail(error) || '执行失败',
        failReason: entry.timedOut ? 'TIMEOUT' : entry.canceled ? 'CANCELED' : '',
        workspace,
        sessionId,
      })
    } finally {
      if (timer) clearTimeout(timer)
      const tailFlush = pendingFlush()
      if (tailFlush) clearTimeout(tailFlush)
      for (const off of cleanups) {
        try {
          off()
        } catch {
          /* 订阅已释放 */
        }
      }
      entry.agent = undefined
      this.active.delete(command.commandCode)
    }
  }

  stopAll(): void {
    this.stopHeartbeat()
    this.cancel([...this.active.keys(), ...this.queue.map(row => row.commandCode)])
  }

  async createQr(): Promise<JsonRecord> {
    if (!this.state.token) throw new Error('请先完成设备绑定')
    return this.call('/api/public/awbotdsh/pair/qr/create', {
      method: 'POST',
      headers: { 'x-bot-token': this.state.token },
      body: JSON.stringify({ siteUrl: this.state.baseUrl }),
    }, false)
  }

  async phones(): Promise<JsonRecord> {
    // 优先用登录会话的 AWBOT 列表：与 /AWBot 下发同一条数据源，刷新能立刻看到新连上的手机。
    if (this.state.userToken) {
      try {
        const listed = await this.call('/enterprise/bot-hosts?kind=AWBOT', { method: 'GET' })
        const data = recordOf(listed.data)
        if (Array.isArray(data.list)) return { ok: true, ...data }
      } catch {
        // 会话列表不可用时回落主机令牌通道，不让面板整个失败。
      }
    }
    if (!this.state.token) throw new Error('请先完成设备绑定')
    return this.call('/api/public/awbotdsh/peers/phones', {
      method: 'GET',
      headers: { 'x-bot-token': this.state.token },
    }, false)
  }

  async sendPhone(hostId: unknown, text: unknown): Promise<JsonRecord> {
    if (!this.state.token) throw new Error('请先完成设备绑定')
    return this.call('/api/public/awbotdsh/peers/phones/send', {
      method: 'POST',
      headers: { 'x-bot-token': this.state.token },
      body: JSON.stringify({ hostId: Number(hostId) || 0, text: strOf(text) }),
    }, false)
  }

  /** 从平台台账删除一台手机设备（走用户会话；只删平台行，手机端仍保留自己的配对）。 */
  async deletePhone(hostId: unknown): Promise<JsonRecord> {
    const id = Number(hostId)
    if (!Number.isInteger(id) || id <= 0) throw new Error('手机设备编号无效')
    return this.call(`/enterprise/bot-hosts/${String(id)}`, { method: 'DELETE' })
  }

  /**
   * D1：替刚与本机直连配对的手机向平台申领一次性「挂账号」票据（bot-token 鉴权）。
   * 这条路径绝不能干扰直连配对：未绑平台、平台报错或应答不合约都返回 null，由调用方跳过。
   * @param hostPeerId - 直连侧手机 peerId。
   * @param peerName - 手机自报名称。
   * @param platform - 手机平台。
   * @returns 平台站点、票据码与过期时间，或 null。
   */
  async proxyPhoneClaim(hostPeerId: string, peerName: string, platform: string): Promise<DirectPlatformOffer | null> {
    if (!this.state.baseUrl || !this.state.token) return null
    try {
      const payload = await this.call('/api/public/awbotdsh/peers/phones/proxy-claim', {
        method: 'POST',
        headers: { 'x-bot-token': this.state.token },
        body: JSON.stringify({ hostPeerId, peerName, platform }),
      }, false)
      const claimCode = strOf(payload.claimCode)
      if (payload.ok !== true || !claimCode) return null
      return { site: this.state.baseUrl, claimCode, expiresAt: strOf(payload.expiresAt) }
    } catch (reason: unknown) {
      // D1 是增益能力：平台不可达或拒绝代注时静默跳过，直连配对不受影响。
      void reason
      return null
    }
  }

  /** 停止心跳；与 startHeartbeat 成对，插件光纤卸载时也必须调用。 */
  stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  /**
   * 平台确认会话失效：连同档案一起整份清掉并停心跳。
   * 只清令牌会留下地址与昵称，界面继续显示一个登录不上的身份，正是「重绑后身份没变」的错觉来源。
   */
  private async invalidateProfile(): Promise<void> {
    this.cancel([...this.active.keys(), ...this.queue.map(row => row.commandCode)])
    this.stopHeartbeat()
    this.state = emptyState()
    await this.persist().catch(() => undefined)
  }

  async logout() {
    this.cancel([...this.active.keys(), ...this.queue.map(row => row.commandCode)])
    this.stopHeartbeat()
    await this.goPlatformOffline()
    await this.clearModelChannels()
    // 与解绑同理：不清 Remote 的设备凭据，退出后换账号再绑定会被旧凭据拦成账号冲突。
    const control = remoteControl()
    if (typeof control?.logout === 'function') await control.logout().catch(() => undefined)
    this.state = emptyState()
    await this.persist()
    return this.status()
  }

  /** 退出前把本机主机置为离线，免得平台台账停在在线；平台不可达不阻断本机退出。 */
  private async goPlatformOffline(): Promise<void> {
    if (!this.state.baseUrl || !this.state.token) return
    await this.call('/api/public/awbotdsh/logout', {
      method: 'POST',
      headers: { 'x-bot-token': this.state.token },
      body: '{}',
    }).catch(() => undefined)
  }
}

/**
 * D2 接受：把手机递交的绑定票据按既有绑定码链路兑换成设备绑定。
 * 只有兑换成功才移除待确认票据；失败保留原票据并抛出原因，用户处理后可重试。
 * @param direct - 持有待确认票据的直连服务。
 * @param store - 提供绑定码兑换的链路状态机。
 * @param id - 手机 peerId（待确认票据的编号）。
 * @returns 兑换后的链路状态。
 */
export async function acceptHostClaim(
  direct: DirectLink,
  store: { claim(baseUrl: unknown, code: unknown): Promise<unknown> },
  id: string,
): Promise<JsonRecord> {
  const claim = direct.claimOf(id)
  if (!claim) throw new Error('该绑定请求已过期或不存在，请在手机上重新发起')
  try {
    const status = await store.claim(claim.site, claim.bindCode)
    direct.dropClaim(id)
    return recordOf(status)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    // 绑定码一次性：已使用/已失效/账号冲突之后再重试同一张票只会一直 409。
    // 这类终态直接撤掉待确认票据，让界面改为「重新生成绑定码」，不再反复请求。
    if (/BIND_CODE_USED|BIND_CODE_EXPIRED|BIND_CODE_NOT_FOUND|BIND_CODE_INVALID|PAIRING_ACCOUNT_CONFLICT|绑定码已使用|绑定码.{0,6}(失效|过期)/.test(reason)) {
      direct.dropClaim(id)
      if (/PAIRING_ACCOUNT_CONFLICT|其他账号/.test(reason)) {
        throw new Error('这台电脑已绑定该平台的其他账号，绑定码已失效：请先在电脑上解绑或退出旧账号，再到手机上重新生成绑定码')
      }
      throw new Error('绑定码已使用或已失效，请在手机上重新生成绑定码后再试')
    }
    throw error
  }
}

async function readBody(req: IncomingMessage): Promise<JsonRecord> {
  return new Promise((resolveBody) => {
    let raw = ''
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
      if (raw.length > 1024 * 1024) req.destroy()
    })
    req.on('end', () => {
      try {
        const value: unknown = JSON.parse(raw || '{}')
        resolveBody(isRecord(value) ? value : {})
      } catch {
        resolveBody({})
      }
    })
    req.on('error', () => { resolveBody({}) })
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

/**
 * 把一次长操作登记为后台作业并在作业上下文里执行：任务表会镜像它的进度与终态，
 * 用户可在「我的任务」里看到并关闭（关闭即取消）。
 * 宿主未加载作业服务时退化为直接执行。
 * @param ctx - Host context。
 * @param spec - 作业标题与要执行的函数；函数收到作业句柄与取消信号。
 * @returns 函数的返回值。
 */
async function runAsJob<T>(
  ctx: Context,
  spec: { kind: string; label: string; run: (job: { signal: AbortSignal; progress: (line: string) => void }) => Promise<T> },
): Promise<T> {
  const jobs = ctx.get('jobs')
  // 作业控制器未挂载或当前上下文没有归属控制器时退化为直接执行：
  // 一键安装不能因为任务表不可用而整体失败。
  if (!jobs) return await spec.run({ signal: new AbortController().signal, progress: () => undefined })
  const controller = new AbortController()
  let resolveResult: (value: T) => void = () => undefined
  let rejectResult: (error: unknown) => void = () => undefined
  const result = new Promise<T>((resolvePromise, rejectPromise) => { resolveResult = resolvePromise; rejectResult = rejectPromise })
  try {
    jobs.start({
      kind: spec.kind,
      label: spec.label,
      run: (job: { updateProgress(line: string): void }) => {
        const done = (async () => {
          try {
            const value = await spec.run({ signal: controller.signal, progress: line => { job.updateProgress(line) } })
            resolveResult(value)
            return { status: 'completed' as const }
          } catch (error) {
            if (controller.signal.aborted) { rejectResult(new Error('任务已取消')); return { status: 'killed' as const, detail: '任务已取消' } }
            rejectResult(error)
            return { status: 'failed' as const, detail: error instanceof Error ? error.message : String(error) }
          }
        })()
        return { done, cancel: (reason?: string) => { controller.abort(new Error(reason ?? '用户取消')) } }
      },
    })
  } catch (error) {
    ctx.logger.warn(`后台作业不可用，改为直接执行「${spec.label}」：${error instanceof Error ? error.message : String(error)}`)
    return await spec.run({ signal: new AbortController().signal, progress: () => undefined })
  }
  return await result
}

export async function apply(ctx: Context, digitalAssets?: Volatile<DigitalAssetsConfig>): Promise<void> {
  rootCtx = ctx
  // 我的任务：只属于用户——本机创建（用户/Agent 代用户建）与平台经 Agent 主机绑定
  // 发给这个人的任务。系统后台作业不进这张表：那是机器干的活，不是用户的任务。
  const board = new TaskBoard()
  await board.load()
  ctx.effect(() => ctx.provide('taskBoard', board))
  const store = new LinkStore(board)
  await store.init()
  prependInstalledTools()
  const envMonitor = new EnvironmentMonitor(ctx)
  // 手机拉设置：只下发本机 AIPDD Key；模型由手机自己选择，不从电脑同步。
  const readHostSettings = async (): Promise<{ aipddApiKey?: string }> => {
    const aipddApiKey = await readAipddKeyRaw(ctx)
    return { ...(aipddApiKey ? { aipddApiKey } : {}) }
  }
  // 电脑 → 手机：面板下发时在任务板留一条来源「发给手机」的记录（编号用消息 id），
  // 手机回报进度或终态时按它更新；已结束的记录不会被改写。
  // 20 分钟没有任何终态就按失败收口，手机丢线或进程被杀时不永远停在等待。
  const phoneTaskTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const settlePhoneTask = (messageId: string): void => {
    const timer = phoneTaskTimers.get(messageId)
    if (timer) clearTimeout(timer)
    phoneTaskTimers.delete(messageId)
  }
  const watchPhoneTask = (messageId: string, taskId: string): void => {
    settlePhoneTask(messageId)
    phoneTaskTimers.set(messageId, setTimeout(() => {
      phoneTaskTimers.delete(messageId)
      const task = board.get(taskId)
      if (!task || ['done', 'failed', 'canceled'].includes(task.status)) return
      board.update(taskId, { status: 'failed', detail: '手机长时间未回报，任务已收口' })
      ctx.logger.warn(`手机任务 ${messageId.slice(0, 40)} 超时未回报，已按失败收口`)
    }, 20 * 60_000))
  }
  ctx.effect(() => () => {
    for (const timer of phoneTaskTimers.values()) clearTimeout(timer)
    phoneTaskTimers.clear()
  }, 'awbotdsh-api-link: phone task timers')
  const reportPhoneTask = (report: PhoneTaskReport): void => {
    if (['done', 'failed', 'canceled'].includes(report.status)) settlePhoneTask(report.taskId)
    const task = board.list().find(row => row.commandCode !== '' && row.commandCode === report.taskId)
    if (!task) {
      ctx.logger.warn(`手机回报找不到对应任务：${report.taskId.slice(0, 40)}（${report.status}）`)
      return
    }
    const detail = report.status === 'blocked'
      ? '等待手机确认'
      : [strOf(report.text).trim(), strOf(report.progress).trim()].filter(Boolean).join('\n').slice(0, 500)
    board.update(task.id, { status: boardStatusOf(report.status), ...(detail ? { detail } : {}) })
  }
  // 手机只读浏览（P3）：工作区、最近会话与会话文本记录都由它读；只按编号查登记表与会话日志，
  // 不接受任意路径或任意文件，也不写会话与设备台账。直连路由与中继 RPC 共用这一份口径。
  const workspaceBrowser = new WorkspaceBrowser({ ctx })
  // 手机直连：不依赖平台；对外地址取环境监测里配置的 P2P 通告地址（有端口映射/反代时公网也可达）。
  // 指令执行器在直连通道之后创建：直连回调转发到它，它反过来用直连台账补手机名。
  // 先声明类型，避免 TypeScript 因两个对象互相引用而推断成 any。
  let commandRunner: CommandRunner
  // 直连隧道：装配晚于直连服务本身（回帧要经它的 DataChannel），所以先留一个取值入口。
  let directTunnel: DirectTunnel | undefined
  const directLink = new DirectLink({
    publicEndpoint: () => ctx.get('p2pEnv')?.get().advertiseEndpoint ?? '',
    rtc: () => loadWeriftFactory(),
    iceServers: iceServersFromEnv(),
    // D1：主机已绑平台时替新配对的手机向平台申领挂账号票据；未绑或失败返回 null，应答不带该字段。
    platformOffer: peer => store.proxyPhoneClaim(peer.peerId, peer.name, peer.platform),
    // 一次扫码两条通道：手机配对直连后，再经 /direct/relay-start 取本机 Remote 配对文本，
    // 用同一张码把中继配对也建起来；Remote 不可用时手机只得到直连，配对本身不受影响。
    relayPairing: {
      available: () => typeof remoteControl()?.hostPairing === 'function' && store.status().paired,
      start: async () => {
        const pairingText = pairingTextOf(await remoteControl()?.hostPairing?.('start', {}))
        return pairingText ? { pairingText } : null
      },
      confirm: async ({ sessionId, verificationCode }) => {
        const control = remoteControl()
        if (typeof control?.hostPairing !== 'function') throw new Error('Remote 插件未就绪，请重启客户端后重试')
        await control.hostPairing('confirm', { ...(sessionId ? { sessionId } : {}), verificationCode })
      },
    },
    // 一个码两种网络：生成配对码时顺带开启远程配对会话，把它写进二维码。
    relayPairingText: async () => {
      if (typeof remoteControl()?.hostPairing !== 'function' || !store.status().paired) return null
      const view = await remoteControl()?.hostPairing?.('start', {})
      const text = pairingTextOf(view)
      if (!text) return null
      const expiresAt = stringOf(view?.expiresAt)
      return { text, ...(expiresAt ? { expiresAt } : {}) }
    },
    // 直连也能下发本机配置：不要求手机登录平台或走中继。
    readSettings: readHostSettings,
    // 手机 → 电脑：指令在电脑工作区执行，状态由 /direct/command-status 拉取；执行器在下面创建。
    runCommand: request => commandRunner.submit(request),
    commandStatus: request => commandRunner.status(request.peerId, request.commandId),
    // 手机回报电脑下发任务（直连兜底通道）：与中继 RPC 走同一份任务板更新。
    reportTask: reportPhoneTask,
    // 手机选择下发目标：只读电脑工作区列表（不提供会话浏览）。
    readWorkspaces: () => workspaceBrowser.listWorkspaces(),
    // 直连隧道：手机把本机 dsh web 的 HTTP/WebSocket 代理过来，靠这台手机的 DataChannel 回帧。
    tunnel: () => directTunnel,
    logger: { info: (message: string) => { ctx.logger.info(message) }, warn: (message: string) => { ctx.logger.warn(message) } },
  })
  ctx.effect(() => {
    void directLink.start().catch((error: unknown) => { ctx.logger?.warn?.(`手机直连未启动：${error instanceof Error ? error.message : String(error)}`) })
    return () => { void directLink.stop() }
  })
  // 隧道要本机连接服务铸造 Peer、调 `/api` 共享处理器，并连本机 `/api/remote.mux`。
  // 连接服务不在（载入顺序或裁剪过的 profile）时隧道路由回「本机未接入」，其余直连能力不受影响。
  ctx.inject(['connection'], (child: Context) => {
    const connection = child.connection
    const handler = connection.createSharedFetchHandler('/api')
    const tunnel = new DirectTunnel({
      fetch: (request, peer) => handler.fetch(request, peer),
      // 手机是这台电脑的远程界面：`interactions: 'answer'` 才能开 Gateway 的转发事件流（聊天、审批）。
      createPeer: () => connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' }),
      authentication: connection.authentication,
      origin: () => ctx.webServer.getOrigin(),
      send: (peerId, text) => directLink.rtcSend(peerId, text),
      logger: { info: (message: string) => { ctx.logger.info(message) }, warn: (message: string) => { ctx.logger.warn(message) } },
    })
    directTunnel = tunnel
    child.effect(() => () => {
      tunnel.dispose()
      directTunnel = undefined
    }, 'awbotdsh-api-link: direct tunnel')
  })
  // 手机消息落在同一条 Remote 连接上：入站 RPC 等 Remote 服务就绪再注册，
  // 服务换实例（HMR/重载）时旧注册随本 effect 撤掉。Remote 不在时消息只走 HTTP 帧。
  const phoneBridge = new PhoneMessageBridge({
    link: directLink,
    control: remoteControl,
    warn: (message) => { ctx.logger.warn(message) },
    info: (message) => { ctx.logger.info(message) },
    // 手机经中继连接拉设置：与直连共用同一份读取口径，空值不带。
    readSettings: readHostSettings,
    // 手机 → 电脑：受理与取消都交给同一个执行器（幂等键按来源 + commandId）。
    command: {
      submit: request => commandRunner.submit(request),
      cancel: (peerId, commandId) => commandRunner.cancel(peerId, commandId),
      status: (peerId, commandId) => commandRunner.status(peerId, commandId),
    },
    // outbox 兜底：事件推送失败时手机拉取，确认后才清。
    outbox: {
      pull: (peerId, limit) => directLink.pullOutbox(peerId, limit),
      ack: (peerId, ids) => directLink.ackOutbox(peerId, ids),
    },
    reportTask: reportPhoneTask,
    // 手机选择下发目标：中继连接上的工作区列表与直连路由同一份读取口径。
    browse: {
      workspaces: () => workspaceBrowser.listWorkspaces(),
    },
  })
  // 指令执行器：任务板与进度/终态回传都经上面两个通道收口，插件停用时随光纤一起结束。
  commandRunner = new CommandRunner({
    ctx,
    board,
    // 手机指令也只按客户端自己的模型选择执行；平台授权不参与指定模型。
    agentOptions: async () => {
      try {
        const defaults: unknown = ctx.get('agentDefaultModel')
        const current = isRecord(defaults) ? methodOf(defaults, 'currentSelection')?.() : undefined
        const row = recordOf(current)
        const provider = strOf(row.provider)
        const model = strOf(row.model)
        if (provider && model) return { provider, model }
      } catch {
        /* 默认模型服务不可用时按未选择处理 */
      }
      return undefined
    },
    // 任务板来源写明哪台手机：「手机 · 小米手机」。
    peerName: (peerId: string) => directLink.list().find(peer => peer.id === peerId)?.name ?? '',
    logger: { info: (message) => { ctx.logger.info(message) }, warn: (message) => { ctx.logger.warn(message) } },
    onProgress: (commandId, text) => { phoneBridge.publishCommandProgress(commandId, text) },
    onResult: (commandId, status, text, sessionId) => { phoneBridge.publishCommandResult(commandId, status, text, sessionId) },
  })
  ctx.effect(() => () => { commandRunner.dispose() }, 'awbotdsh-api-link: phone command lifecycle')
  ctx.inject(['dshRemoteControl'], (child: Context) => {
    child.effect(() => {
      phoneBridge.start()
      return () => { phoneBridge.stop() }
    }, 'awbotdsh-api-link: phone message bridge')
  })
  ctx.effect(() => ctx.provide('awbotdshEnv', {
    scan: (force = false) => envMonitor.scan(force),
    ipv6: (force = false) => envMonitor.ipv6(force),
    ipv6Gate: (force = false) => envMonitor.ipv6Gate(force),
    ports: () => envMonitor.ports(),
  }))
  // 本机其它插件（营销工具 GEO 等）按需催同步平台「模型设置」渠道。
  ctx.effect(() => ctx.provide('awbotdshPlatformModel', {
    sync: (force = true) => store.syncModelChannels(force),
    status: () => store.modelSyncStatus(),
    defaults: () => store.modelSyncStatus().defaults,
  }))
  // 音视频创作需要给模型一个公网地址时，直接放平台数字资产，不再要求用户配置 TOS。
  ctx.effect(() => ctx.provide('awbotdshPlatformAssets', {
    upload: (input: { path: string; filename?: string; name?: string; type?: string }) => store.uploadAsset(input),
    status: () => store.assetStatus(),
  }))
  ctx.inject(['settings', 'credentials'], (child: Context) => {
    pluginCtx = child
    // 冷启动的自动同步可能早于注入完成而被跳过；服务就绪后补一次，保证平台渠道能及时出现。
    void store.syncModelChannels(true)
  })
  // 数字资产：本地根文件夹 + 云端（平台或一家 OSS）+ P2P 网络搜索与下载。配置引用来自入口 volatile Config。
  const assetsSource: Volatile<DigitalAssetsConfig> | undefined = digitalAssets
  const assetsService = assetsSource === undefined
    ? undefined
    : new AssetsService(ctx, {
      read: () => {
        const raw = assetsSource.get()
        return { ...raw, localRoot: raw.localRoot || raw.localRoots?.[0] || '', localRoots: [...(raw.localRoots ?? [])], p2pEnabled: raw.p2pEnabled === true }
      },
      write: async (path, value) => {
        const settings = ctx.get('settings')
        if (settings === undefined) throw new Error('设置服务不可用，无法保存数字资产配置')
        await settings.mutate('awbotdsh-api-link', [{ op: 'set', path: ['digitalAssets', ...path], value }])
      },
    }, {
      ready: () => Boolean(store.status().paired),
      upload: input => store.uploadAsset(input),
      list: query => store.listAssets(query),
      remove: id => store.removeAsset(id),
    }, createP2PAssetOps(ctx), () => {
      const server = ctx.get('webServer')
      const port = server?.port
      return port ? `${server.protocol}//${server.host}:${String(port)}` : ''
    }, () => ctx.get('p2pEnv')?.get())
  if (assetsService) {
    assetsService.init()
    ctx.effect(() => () => { assetsService.dispose() })
  }
  // 环境级 P2P 配置：一份共享配置，供其它插件与技能发现和调用。
  void loadP2PEnvSettings().then((initial) => {
    ctx.plugin(P2PEnvService, initial)
  }).catch(() => undefined)
  // 关闭用户任务的统一动作：面板、路由与模型工具共用，平台任务同时向平台取消指令。
  const closeUserTask = (id: string): void => {
    const task = board.get(id)
    if (!task) throw new Error('任务不存在或已被删除')
    if (task.source === 'platform' && task.commandCode && task.status !== 'done' && task.status !== 'failed' && task.status !== 'canceled') {
      store.cancelPlatform(task.commandCode)
    }
    board.close(task.id)
  }
  ctx.inject(['tools'], (child: Context) => {
    for (const definition of envCheckTools(envMonitor)) {
      child.effect(() => child.tools.register(definition))
    }
    for (const definition of taskBoardTools(board, closeUserTask)) {
      child.effect(() => child.tools.register(definition))
    }
  })
  if (store.status().paired) store.startHeartbeat()
  // 光纤重启（HMR/禁用）必须带走心跳：孤儿定时器会拿旧令牌继续打平台。
  ctx.effect(() => () => { store.stopHeartbeat() }, 'awbotdsh-api-link: heartbeat lifecycle')

  ctx.inject(['webServer'], (child: Context) => {
    // 统一前缀为主，旧路径保留兼容。
    for (const routePath of ['/api/platform/link', '/api/link']) child.webServer.register({
      kind: 'prefix',
      path: routePath,
      auth: 'required',
      handler: async (req: IncomingMessage, res: ServerResponse, peer?: Peer) => {
        try {
          const url = new URL(req.url || '/', 'http://local')
          const action = url.pathname.slice(routePath.length + 1)
          if ((action.startsWith('env/') || action.startsWith('key-') || action === 'awcoin-balance' || action === 'feedback-send'
              || action === 'messages' || action.startsWith('messages/') || action.startsWith('assets/') || action.startsWith('direct-')
              || action === 'tasks' || action.startsWith('tasks/') || action === 'phone-delete')
            && peer?.principal.kind !== 'owner') {
            sendJson(res, 403, { error: '仅宿主所有者可访问该接口' }); return
          }
          const data: JsonRecord = req.method === 'POST' ? await readBody(req) : {}
          let result: unknown
          if (action === 'status') result = store.status()
          else if (action === 'login') result = await store.login(data.baseUrl, data.username, data.password)
          else if (action === 'claim') result = await store.claim(data.baseUrl, data.code)
          else if (action === 'switch') result = await store.switchServer(data.baseUrl)
          else if (action === 'unbind') result = await store.unbind()
          else if (action === 'logout') result = await store.logout()
          else if (action === 'qr') result = await store.createQr()
          else if (action === 'phones') result = await store.phones()
          else if (action === 'phone-send') result = await store.sendPhone(data.hostId, data.text)
          else if (action === 'phone-delete') result = await store.deletePhone(data.hostId)
          else if (action === 'direct-code') result = await directLink.code()
          else if (action === 'direct-peers') result = { list: directLink.list() }
          else if (action === 'direct-revoke') result = { revoked: await directLink.revoke(strOf(data.id)) }
          else if (action === 'direct-send') {
            const message = directLink.enqueue(strOf(data.id), strOf(data.text))
            // 面板下发同样进任务板：来源「发给手机」，编号用消息 id，手机回报时按它更新。
            const task = board.create({ title: message.text.slice(0, 60), detail: message.text, sourceLabel: '发给手机', commandCode: message.id })
            watchPhoneTask(message.id, task.id)
            ctx.logger.info(`电脑下发手机消息：${message.id}（${String(message.text.length)} 字）`)
            // 事件推送没有按端定向：多台手机同时在线时只走 outbox 轮询，避免把内容广播给其他手机。
            if (directLink.list().length === 1) phoneBridge.publish(message)
            else ctx.logger.info('多台手机在线：本条消息只进目标手机的 outbox，等它轮询取走')
            result = message
          }
          else if (action === 'direct-messages') result = { list: directLink.messages(strOf(data.id)) }
          else if (action === 'direct-signal-send') result = directLink.enqueueSignal(strOf(data.id), data.kind, data.body)
          else if (action === 'direct-signal-take') result = { list: directLink.takeSignals(strOf(data.id)) }
          else if (action === 'direct-rtc') result = directLink.statusRtc(strOf(data.id))
          else if (action === 'direct-claims') result = { list: directLink.listClaims() }
          else if (action === 'direct-claim-accept') result = await acceptHostClaim(directLink, store, strOf(data.id))
          else if (action === 'direct-claim-reject') result = { dropped: directLink.dropClaim(strOf(data.id)) }
          else if (action === 'tasks') result = { list: board.list() }
          else if (action === 'tasks/create') {
            result = board.create({ title: strOf(data.title), detail: strOf(data.detail), sourceLabel: strOf(data.sourceLabel) })
          }
          else if (action === 'tasks/update') {
            const patchStatus = statusOf(data.status)
            result = board.update(strOf(data.id), {
              title: strOf(data.title), detail: strOf(data.detail),
              ...(patchStatus !== undefined ? { status: patchStatus } : {}),
            })
          }
          else if (action === 'tasks/cancel') {
            closeUserTask(strOf(data.id))
            result = { closed: true }
          }
          else if (action === 'env/state') result = await envMonitor.scan(false)
          else if (action === 'env/scan') result = await envMonitor.scan(true)
          else if (action === 'env/ports') result = await envMonitor.ports()
          else if (action === 'env/ipv6') result = await envMonitor.ipv6(url.searchParams.get('fresh') === '1')
          else if (action === 'env/ipv6-gate') result = await envMonitor.ipv6Gate(url.searchParams.get('fresh') === '1')
          else if (action === 'env/ipv6-enable') result = await envMonitor.enableIpv6()
          else if (action === 'key-status') result = await describeKey(ctx)
          else if (action === 'key-save') result = await saveKey(ctx, data.key)
          else if (action === 'key-test') result = await testKey(ctx)
          else if (action === 'key-clear') result = await clearKey(ctx)
          else if (action === 'feedback-send') result = await store.suggest(data.module, data.content, data.clientRequestId)
          else if (action === 'messages') result = await readMessageCenter(ctx)
          else if (action === 'messages/read') result = await markMessageRead(ctx, stringOf(data.id)).then(() => ({ read: true }))
          else if (action === 'messages/read-all') result = await markAllMessagesRead(ctx)
          else if (action === 'awcoin-balance') result = await awcoinBalance(ctx)
          else if (action === 'env/install') {
            const id = stringOf(data.id).trim()
            if (!id) throw new Error('缺少安装项 id')
            result = { ok: true, ...(await runAsJob(ctx, {
              kind: 'env', label: `安装环境组件 ${id}`,
              run: async ({ signal }) => await envMonitor.install(id, AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)])),
            })) }
          }
          else if (action === 'env/ollama') result = await envMonitor.ollama()
          else if (action.startsWith('assets/')) {
            if (!assetsService) throw new Error('数字资产配置未就绪')
            const sub = action.slice('assets/'.length)
            if (sub === 'status') result = await assetsService.status()
            else if (sub === 'local') result = { items: await assetsService.listLocal() }
            else if (sub === 'root') result = await assetsService.saveRoot(data.root)
            else if (sub === 'cloud') {
              const cloudQuery: { source?: unknown; type?: string; keyword?: string } = { source: data.source }
              if (stringOf(data.type)) cloudQuery.type = stringOf(data.type)
              if (stringOf(data.keyword)) cloudQuery.keyword = stringOf(data.keyword)
              result = await assetsService.listCloud(cloudQuery)
            }
            else if (sub === 'source') result = await assetsService.setCloudSource(data.source)
            else if (sub === 'oss') result = await assetsService.saveOss(data.provider, data)
            else if (sub === 'test') result = await assetsService.testCloud(data.provider)
            else if (sub === 'upload') result = await assetsService.upload(data, data.target)
            else if (sub === 'delete') result = await assetsService.deleteCloud(data)
            else if (sub === 'read') result = await assetsService.readLocal(data)
            else if (sub === 'p2p') result = await assetsService.setP2PEnabled(data.enabled)
            else if (sub === 'p2p-search') result = await assetsService.searchP2P(data.keyword)
            else if (sub === 'p2p-download') result = await runAsJob(ctx, {
              kind: 'assets', label: `P2P 下载 ${strOf(data.fileSha256).slice(0, 12)}`,
              run: async ({ progress }) => { progress('连接做种节点…'); return await assetsService.downloadP2P(data) },
            })
            else { sendJson(res, 404, { error: '接口不存在' }); return }
          }
          else if (action === 'env/ollama/start') result = await envMonitor.startOllama()
          else if (action === 'env/ollama/pull') {
            const model = stringOf(data.model).trim()
            if (!model) throw new Error('请填写要拉取的模型名，例如 qwen2.5:7b')
            result = await envMonitor.pullOllama(model)
          }
          else if (action === 'env/ollama/connect') {
            const opsCtx = servicesCtx()
            if (!opsCtx) throw new Error('本地模型配置服务未就绪')
            const models = normalizeOllamaModels(data.models ?? data.model)
            if (!models.length) throw new Error('至少选择一个已下载的本地模型')
            await opsCtx.settings.mutate('llm-pi-ai', [{
              op: 'set',
              path: ['providers', OLLAMA_PROVIDER_ID],
              value: ollamaProviderProfile(models),
            }])
            await writeOllamaManifest(models)
            result = { ok: true, state: await envMonitor.ollama() }
          }
          else if (action === 'env/ollama/disconnect') {
            const opsCtx = servicesCtx()
            if (opsCtx) {
              await opsCtx.settings.mutate('llm-pi-ai', [{
                op: 'unset',
                path: ['providers', OLLAMA_PROVIDER_ID],
              }]).catch(() => undefined)
            }
            await writeOllamaManifest([])
            result = { ok: true, state: await envMonitor.ollama() }
          }
          else { sendJson(res, 404, { error: '接口不存在' }); return }
          sendJson(res, 200, result); return
        } catch (error: unknown) {
          const message = stringOf(error instanceof Error ? error.message : error) || '请求失败'
          // 面板只看到一行错误；这里把请求与原因记进宿主日志，便于逐层排查。
          ctx.logger.warn(`平台接口 ${(req.url || '').split('?')[0]} 失败：${message}`)
          sendJson(res, 400, { error: message }); return
        }
      },
    })
    // P2P 做种分片：匿名、只读，仅能取本地根目录内的文件（不越界、不列目录）。
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: '/api/platform/link/assets/serve',
      auth: 'anonymous',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        try {
          if (!assetsService) throw new Error('数字资产配置未就绪')
          if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(res, 405, { error: '不支持的方法' }); return }
          const url = new URL(req.url || '/', 'http://local')
          const open = await assetsService.openFileStream({ rel: url.searchParams.get('rel') ?? '' })
          res.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-length': String(open.size),
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          })
          if (req.method === 'HEAD') { res.end(); return }
          open.stream.pipe(res)
        } catch (error: unknown) {
          sendJson(res, 403, { error: stringOf(error instanceof Error ? error.message : error) || '无法读取' })
        }
      },
    }))
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: '/api/awbotdsh/welcome',
      auth: 'required',
      handler: async (_req: IncomingMessage, res: ServerResponse, peer?: Peer) => {
        if (peer?.principal.kind !== 'owner') { sendJson(res, 403, { ok: false }); return }
        let keyConfigured = false
        try {
          keyConfigured = await anyKeyConfigured(ctx)
        } catch {
          /* 查询失败按未配置返回，前端会继续重试 */
        }
        sendJson(res, 200, { ok: true, keyConfigured })
      },
    }))
  })
  ctx.effect(() => () => { store.stopAll() })
}
