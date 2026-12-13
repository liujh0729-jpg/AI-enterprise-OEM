/**
 * 第三方应用桥接（设计 §14.1–§14.5、§15.2）：应用只能通过这份白名单调用生态能力。
 *
 * 每次调用依次经过：全局开关 → 应用撤销表 → 方法白名单 → 限速 → 参数校验
 * （大小 / 命名空间 / 作用域）→ 配额 → 能力判定（互惠准入、应用只读）→ 审计。
 * 应用命名空间强制为 `app:<appId>`；密钥、节点私钥、裸 DHT 等能力不在白名单内，
 * 未知方法一律拒绝，包括任何看起来像「读密钥」的调用。
 *
 * kill switch 只停第三方 P2P 能力，本地世界与自研功能不受影响；`revokeApp` 立即
 * 关停该应用的房间会话并调用注入钩子（宿主据此作废票据、断开连接）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/bridge
 */
import { ReciprocityRequiredError } from '../reciprocity/service.ts'

/** 允许的方法白名单：新增能力必须同时改这里与 {@link EcosystemBridge.call} 的分派。 */
export const BRIDGE_METHODS = [
  'readAssets',
  'searchAssets',
  'publishAsset',
  'download',
  'rooms.create',
  'rooms.join',
] as const

/** 白名单方法名。 */
export type BridgeMethod = (typeof BRIDGE_METHODS)[number]

/** 桥接拒绝原因码；调用方按码分支，不解析文案。 */
export type BridgeErrorCode =
  | 'BRIDGE_INVALID_ARGUMENT'
  | 'BRIDGE_METHOD_FORBIDDEN'
  | 'BRIDGE_KILL_SWITCH'
  | 'BRIDGE_APP_REVOKED'
  | 'BRIDGE_APP_READ_ONLY'
  | 'BRIDGE_NAMESPACE'
  | 'BRIDGE_TOO_LARGE'
  | 'BRIDGE_ASSET_NOT_FOUND'
  | 'BRIDGE_SCOPE'
  | 'BRIDGE_RATE_LIMITED'
  | 'BRIDGE_QUOTA_EXCEEDED'
  | 'BRIDGE_UPSTREAM'

/** 桥接层唯一的拒绝类型；上游异常统一转成 `BRIDGE_UPSTREAM`。 */
export class BridgeError extends Error {
  constructor(readonly code: BridgeErrorCode, message: string) {
    super(`${code}: ${message}`)
    this.name = 'BridgeError'
  }
}

/** 一条审计行：哪个应用、何时、做了什么、多少字节、结果如何。 */
export interface BridgeAuditEntry {
  at: number
  appId: string
  method: string
  bytes: number
  result: 'ok' | 'denied' | 'error'
  /** 失败码；成功为 null。 */
  code: string | null
}

/** 审计落点：宿主写入应用权限页与持久日志。 */
export interface BridgeAuditSink {
  record(entry: BridgeAuditEntry): void | Promise<void>
}

/** 资产摘要（只含展示与校验元数据，不含内容）。 */
export interface BridgeAssetSummary {
  sha256: string
  size: number
  name?: string
}

/** 资产端口：本地资产库与 content-addressed 存储的受限视图。 */
export interface BridgeAssetsPort {
  /** 按 sha256 查元数据；不存在返回 null。 */
  stat(sha256: string): Promise<BridgeAssetSummary | null>
  /** 下载到本地；返回落盘字节数。 */
  download(sha256: string): Promise<{ size: number }>
  /** 发布应用资产；`dataset` 已在 `app:<appId>` 命名空间内。 */
  publish(input: { dataset: string; sha256: string; size: number; name: string }): Promise<{ recordKey: string }>
}

/** P2P 端口：只暴露搜索与房间 rendezvous，不含裸 DHT 或任意发布。 */
export interface BridgeP2PPort {
  searchAssets(keyword: string, limit: number): Promise<BridgeAssetSummary[]>
  createRoom(input: { namespace: string; roomId: string; maxSeats: number }): Promise<{ sessionId: string }>
  joinRoom(input: { namespace: string; roomId: string; ticket: string }): Promise<{ sessionId: string }>
  closeRoom(sessionId: string): Promise<void> | void
}

/** 票据端口：作用域与目标由桥接层强制，应用不能自行签发。 */
export interface BridgeTicketPort {
  issue(scope: 'room' | 'download', target: string, ttlSec: number): string
  verify(token: string, scope: 'room' | 'download', target: string): Promise<{ ok: boolean; code?: string }> | { ok: boolean; code?: string }
}

/** 互惠准入端口：消费类方法前调用，未就绪时抛 `P2P_RECIPROCITY_REQUIRED`。 */
export interface BridgeReciprocityPort {
  require(scope: 'download' | 'room'): Promise<unknown>
}

/** 应用账本端口：只读应用只能浏览，不能下载与入房。 */
export interface BridgeLedgerPort {
  appState(appId: string): { readOnly: boolean }
}

/** 撤销钩子：宿主在此作废该应用票据、断开其房间连接（桥接层已先关停自己的会话）。 */
export interface BridgeRevokeHooks {
  onRevokeApp?(appId: string, context: { sessions: readonly string[] }): void | Promise<void>
}

/** 注入依赖。 */
export interface EcosystemBridgeDeps {
  assets: BridgeAssetsPort
  p2p: BridgeP2PPort
  tickets: BridgeTicketPort
  reciprocity: BridgeReciprocityPort
  audit: BridgeAuditSink
  ledger?: BridgeLedgerPort
  hooks?: BridgeRevokeHooks
}

/** 配额与限速；全部可调，但发布记录大小受设计 §14.3 的 32KB 上限约束。 */
export interface BridgeLimits {
  /** 单条记录正文上限，默认 32KB。 */
  maxRecordBytes: number
  /** 单个应用资产大小上限，默认 128MB。 */
  maxAssetBytes: number
  /** 下载单个资产大小上限，默认 512MB。 */
  maxDownloadBytes: number
  /** 搜索结果上限，默认 20。 */
  maxSearchResults: number
  /** 关键词字符上限，默认 64。 */
  maxKeywordChars: number
  /** 房间座位上限，默认 8。 */
  maxRoomSeats: number
  /** 每应用每分钟调用上限，默认 120。 */
  callsPerMinute: number
  /** 每应用每日发布记录数上限，默认 20。 */
  publishRecordsPerDay: number
  /** 每应用每日发布字节上限，默认 100MB。 */
  publishBytesPerDay: number
  /** 每应用每日下载字节上限，默认 4GiB。 */
  downloadBytesPerDay: number
  /** 房间票据 TTL（秒），默认 300。 */
  roomTicketTtlSec: number
}

/** 默认配额。 */
export const DEFAULT_BRIDGE_LIMITS: BridgeLimits = {
  maxRecordBytes: 32 * 1024,
  maxAssetBytes: 128 * 1024 * 1024,
  maxDownloadBytes: 512 * 1024 * 1024,
  maxSearchResults: 20,
  maxKeywordChars: 64,
  maxRoomSeats: 8,
  callsPerMinute: 120,
  publishRecordsPerDay: 20,
  publishBytesPerDay: 100 * 1024 * 1024,
  downloadBytesPerDay: 4 * 1024 * 1024 * 1024,
  roomTicketTtlSec: 300,
}

/** `readAssets` 参数。 */
export interface ReadAssetsInput {
  sha256: string
}

/** `searchAssets` 参数。 */
export interface SearchAssetsInput {
  keyword: string
  limit?: number
}

/** `publishAsset` 参数；`namespace` 只用于校验，不能改变归属。 */
export interface PublishAssetInput {
  name: string
  sha256: string
  size: number
  namespace?: string
}

/** `download` 参数。 */
export interface DownloadInput {
  sha256: string
}

/** `rooms.create` 参数。 */
export interface CreateRoomInput {
  roomId: string
  maxSeats?: number
}

/** `rooms.join` 参数。 */
export interface JoinRoomInput {
  roomId: string
  ticket: string
}

/** `readAssets` 结果。 */
export interface ReadAssetsResult {
  asset: BridgeAssetSummary | null
}

/** `searchAssets` 结果。 */
export interface SearchAssetsResult {
  hits: BridgeAssetSummary[]
}

/** `publishAsset` 结果。 */
export interface PublishAssetResult {
  recordKey: string
  dataset: string
}

/** `download` 结果。 */
export interface DownloadResult {
  sha256: string
  size: number
}

/** `rooms.create` 结果：票据绑定 `app:<appId>/room:<roomId>`。 */
export interface CreateRoomResult {
  roomId: string
  namespace: string
  sessionId: string
  ticket: string
  expiresAt: number
}

/** `rooms.join` 结果。 */
export interface JoinRoomResult {
  roomId: string
  namespace: string
  sessionId: string
}

/** 桥接层记录的房间会话，撤销应用时按此关停。 */
export interface BridgeRoomSession {
  appId: string
  roomId: string
  namespace: string
  sessionId: string
  at: number
}

/** 构造参数。 */
export interface EcosystemBridgeOptions {
  limits?: Partial<BridgeLimits>
  now?: () => number
}

/** 分派结果：`bytes` 用于审计计量，不对外暴露。 */
interface BridgeOutcome {
  value: unknown
  bytes: number
}

interface AppUsage {
  /** 限速窗口内的调用时间戳（毫秒）。 */
  calls: number[]
  /** 配额所属 UTC 日。 */
  day: number
  publishRecords: number
  publishBytes: number
  downloadBytes: number
}

const APP_ID = /^app_[A-Za-z0-9_-]{1,64}$/
const SHA256 = /^(?:sha256:)?[0-9a-fA-F]{64}$/
const ROOM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const ASSET_NAME = /^[^\u0000-\u001f/\\]{1,128}$/
const DAY_MS = 24 * 60 * 60 * 1000
const RATE_WINDOW_MS = 60 * 1000
/** 票据只装声明：超过该长度按异常输入处理。 */
const MAX_TICKET_CHARS = 4096

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isBridgeMethod(value: unknown): value is BridgeMethod {
  return typeof value === 'string' && (BRIDGE_METHODS as readonly string[]).includes(value)
}

/** 归一化 sha256：接受 `sha256:` 前缀与大小写，输出 64 位小写 hex；非法返回 null。 */
function normalizeSha256(value: unknown): string | null {
  if (typeof value !== 'string' || !SHA256.test(value.trim())) return null
  return value.trim().toLowerCase().replace(/^sha256:/, '')
}

function textBytes(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

/**
 * 桥接入口。一个实例对应一个节点的能力视图；应用身份由宿主在 RPC 层认证后传入，
 * 桥接层只做授权与计量，不做身份认证。
 */
export class EcosystemBridge {
  private readonly deps: EcosystemBridgeDeps
  private readonly limits: BridgeLimits
  private readonly clock: () => number
  private readonly usage = new Map<string, AppUsage>()
  private readonly revoked = new Set<string>()
  private readonly roomSessions = new Map<string, BridgeRoomSession[]>()
  private killed = false

  constructor(deps: EcosystemBridgeDeps, options: EcosystemBridgeOptions = {}) {
    this.deps = deps
    this.limits = { ...DEFAULT_BRIDGE_LIMITS, ...options.limits }
    this.clock = options.now ?? Date.now
  }

  /** 全局 kill switch 是否开启。 */
  get killSwitch(): boolean {
    return this.killed
  }

  /**
   * 全局停用/恢复第三方 P2P 能力。只影响桥接调用；本地世界与自研功能不经过桥接。
   * @param enabled 是否停用
   */
  setKillSwitch(enabled: boolean): void {
    this.killed = enabled
  }

  /**
   * 撤销一个应用：加入撤销表、关停其房间会话并调用宿主钩子（作废票据、断开连接）。
   * 只影响该应用。
   * @param appId 应用标识
   */
  async revokeApp(appId: string): Promise<void> {
    if (!APP_ID.test(appId)) throw new BridgeError('BRIDGE_INVALID_ARGUMENT', `应用标识非法：${appId}`)
    this.revoked.add(appId)
    const sessions = this.roomSessions.get(appId) ?? []
    const sessionIds = sessions.map(session => session.sessionId)
    for (const session of sessions) {
      try {
        await this.deps.p2p.closeRoom(session.sessionId)
      } catch (error) {
        // 房间已离线或对端已断开：会话记录仍要清掉，由钩子继续收尾
        void error
      }
    }
    this.roomSessions.delete(appId)
    await this.deps.hooks?.onRevokeApp?.(appId, { sessions: sessionIds })
    await this.audit({ at: this.clock(), appId, method: 'system.revokeApp', bytes: 0, result: 'ok', code: null })
  }

  /**
   * 该应用是否已被撤销。
   * @param appId 应用标识
   * @returns 是否撤销
   */
  isRevoked(appId: string): boolean {
    return this.revoked.has(appId)
  }

  /**
   * 当前房间会话；给出 `appId` 时只返回该应用的。
   * @param appId 可选应用标识
   * @returns 会话快照
   */
  sessions(appId?: string): BridgeRoomSession[] {
    if (appId !== undefined) return [...(this.roomSessions.get(appId) ?? [])]
    return [...this.roomSessions.values()].flat()
  }

  /**
   * 统一入口：白名单、限速、参数校验、配额、互惠准入与审计都在这里收口。
   * @param appId 宿主角色的应用标识
   * @param method 白名单方法名
   * @param args 不可信参数
   * @returns 方法结果；失败抛 {@link BridgeError} 或互惠错误
   */
  async call(appId: string, method: string, args: unknown): Promise<unknown> {
    const at = this.clock()
    const subject = typeof appId === 'string' ? appId : ''
    try {
      if (!APP_ID.test(subject)) throw new BridgeError('BRIDGE_INVALID_ARGUMENT', `应用标识非法：${subject}`)
      if (this.killed) throw new BridgeError('BRIDGE_KILL_SWITCH', '第三方 P2P 能力已全局停用')
      if (this.revoked.has(subject)) throw new BridgeError('BRIDGE_APP_REVOKED', `应用已撤销：${subject}`)
      if (!isBridgeMethod(method)) throw new BridgeError('BRIDGE_METHOD_FORBIDDEN', `方法不允许：${method}`)
      this.enforceRate(subject)
      const outcome = await this.dispatch(subject, method, args)
      await this.audit({ at, appId: subject, method, bytes: outcome.bytes, result: 'ok', code: null })
      return outcome.value
    } catch (error) {
      const denied = error instanceof BridgeError || error instanceof ReciprocityRequiredError
      const failure = denied
        ? error
        : new BridgeError('BRIDGE_UPSTREAM', error instanceof Error ? error.message : String(error))
      const methodName = typeof method === 'string' ? method : ''
      await this.audit({ at, appId: subject, method: methodName, bytes: 0, result: denied ? 'denied' : 'error', code: failure.code })
      throw failure
    }
  }

  /** `readAssets`：只读元数据，任意应用可浏览公开资产。 */
  async readAssets(appId: string, input: ReadAssetsInput): Promise<ReadAssetsResult> {
    return (await this.call(appId, 'readAssets', input)) as ReadAssetsResult
  }

  /** `searchAssets`：只读检索，结果条数受配额限制。 */
  async searchAssets(appId: string, input: SearchAssetsInput): Promise<SearchAssetsResult> {
    return (await this.call(appId, 'searchAssets', input)) as SearchAssetsResult
  }

  /** `publishAsset`：发布到 `app:<appId>` 命名空间，受记录数与字节配额约束。 */
  async publishAsset(appId: string, input: PublishAssetInput): Promise<PublishAssetResult> {
    return (await this.call(appId, 'publishAsset', input)) as PublishAssetResult
  }

  /** `download`：互惠消费入口，未开通或被降为只读时拒绝。 */
  async download(appId: string, input: DownloadInput): Promise<DownloadResult> {
    return (await this.call(appId, 'download', input)) as DownloadResult
  }

  /** `rooms.create`：创建房间并拿到绑定本应用命名空间的票据。 */
  async createRoom(appId: string, input: CreateRoomInput): Promise<CreateRoomResult> {
    return (await this.call(appId, 'rooms.create', input)) as CreateRoomResult
  }

  /** `rooms.join`：凭票据入房，票据作用域与目标由核心校验。 */
  async joinRoom(appId: string, input: JoinRoomInput): Promise<JoinRoomResult> {
    return (await this.call(appId, 'rooms.join', input)) as JoinRoomResult
  }

  private async dispatch(appId: string, method: BridgeMethod, args: unknown): Promise<BridgeOutcome> {
    switch (method) {
      case 'readAssets': return this.handleReadAssets(args)
      case 'searchAssets': return this.handleSearchAssets(args)
      case 'publishAsset': return this.handlePublishAsset(appId, args)
      case 'download': return this.handleDownload(appId, args)
      case 'rooms.create': return this.handleCreateRoom(appId, args)
      case 'rooms.join': return this.handleJoinRoom(appId, args)
    }
  }

  private args(args: unknown): Record<string, unknown> {
    if (!isRecord(args)) throw new BridgeError('BRIDGE_INVALID_ARGUMENT', '参数必须是对象')
    return args
  }

  private sha256Arg(value: unknown): string {
    const sha = normalizeSha256(value)
    if (sha === null) throw new BridgeError('BRIDGE_INVALID_ARGUMENT', 'sha256 非法')
    return sha
  }

  private async handleReadAssets(args: unknown): Promise<BridgeOutcome> {
    const input = this.args(args)
    const sha256 = this.sha256Arg(input.sha256)
    return { value: { asset: await this.deps.assets.stat(sha256) }, bytes: 0 }
  }

  private async handleSearchAssets(args: unknown): Promise<BridgeOutcome> {
    const input = this.args(args)
    const keyword = input.keyword
    if (typeof keyword !== 'string' || !keyword.trim() || keyword.length > this.limits.maxKeywordChars) {
      throw new BridgeError('BRIDGE_INVALID_ARGUMENT', `关键词长度必须在 1..${this.limits.maxKeywordChars}`)
    }
    const requested = input.limit === undefined ? 10 : input.limit
    if (typeof requested !== 'number' || !Number.isInteger(requested) || requested < 1 || requested > this.limits.maxSearchResults) {
      throw new BridgeError('BRIDGE_INVALID_ARGUMENT', `limit 必须在 1..${this.limits.maxSearchResults}`)
    }
    const hits = await this.deps.p2p.searchAssets(keyword.trim(), requested)
    if (!Array.isArray(hits)) throw new BridgeError('BRIDGE_UPSTREAM', '搜索结果格式非法')
    return { value: { hits: hits.slice(0, requested) }, bytes: 0 }
  }

  private async handlePublishAsset(appId: string, args: unknown): Promise<BridgeOutcome> {
    const input = this.args(args)
    const namespace = `app:${appId}`
    if (input.namespace !== undefined && input.namespace !== namespace) {
      throw new BridgeError('BRIDGE_NAMESPACE', `命名空间越权：只允许 ${namespace}`)
    }
    const name = input.name
    if (typeof name !== 'string' || !ASSET_NAME.test(name)) throw new BridgeError('BRIDGE_INVALID_ARGUMENT', '资产名非法')
    const sha256 = this.sha256Arg(input.sha256)
    const size = input.size
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > this.limits.maxAssetBytes) {
      throw new BridgeError('BRIDGE_TOO_LARGE', `资产大小必须在 1..${this.limits.maxAssetBytes}`)
    }
    const dataset = `${namespace}/asset/${sha256}`
    const recordBytes = textBytes(JSON.stringify({ dataset, sha256, size, name }))
    if (recordBytes > this.limits.maxRecordBytes) {
      throw new BridgeError('BRIDGE_TOO_LARGE', `记录超过 ${this.limits.maxRecordBytes} 字节`)
    }
    const usage = this.usageOf(appId)
    if (usage.publishRecords + 1 > this.limits.publishRecordsPerDay) {
      throw new BridgeError('BRIDGE_QUOTA_EXCEEDED', '今日发布记录数已达上限')
    }
    if (usage.publishBytes + recordBytes > this.limits.publishBytesPerDay) {
      throw new BridgeError('BRIDGE_QUOTA_EXCEEDED', '今日发布字节已达上限')
    }
    const published = await this.deps.assets.publish({ dataset, sha256, size, name })
    usage.publishRecords += 1
    usage.publishBytes += recordBytes
    return { value: { recordKey: published.recordKey, dataset }, bytes: recordBytes }
  }

  private async handleDownload(appId: string, args: unknown): Promise<BridgeOutcome> {
    const input = this.args(args)
    const sha256 = this.sha256Arg(input.sha256)
    await this.deps.reciprocity.require('download')
    this.requireContributing(appId)
    const asset = await this.deps.assets.stat(sha256)
    if (!asset) throw new BridgeError('BRIDGE_ASSET_NOT_FOUND', `资产不存在：${sha256}`)
    if (asset.size > this.limits.maxDownloadBytes) {
      throw new BridgeError('BRIDGE_TOO_LARGE', `资产超过单次下载上限 ${this.limits.maxDownloadBytes}`)
    }
    const usage = this.usageOf(appId)
    if (usage.downloadBytes + asset.size > this.limits.downloadBytesPerDay) {
      throw new BridgeError('BRIDGE_QUOTA_EXCEEDED', '今日下载字节已达上限')
    }
    const result = await this.deps.assets.download(sha256)
    if (typeof result.size !== 'number' || !Number.isFinite(result.size) || result.size < 0) {
      throw new BridgeError('BRIDGE_UPSTREAM', '下载结果缺少字节数')
    }
    usage.downloadBytes += result.size
    return { value: { sha256, size: result.size }, bytes: result.size }
  }

  private async handleCreateRoom(appId: string, args: unknown): Promise<BridgeOutcome> {
    const input = this.args(args)
    const roomId = this.roomIdArg(input.roomId)
    const maxSeats = input.maxSeats === undefined ? this.limits.maxRoomSeats : input.maxSeats
    if (typeof maxSeats !== 'number' || !Number.isInteger(maxSeats) || maxSeats < 1 || maxSeats > this.limits.maxRoomSeats) {
      throw new BridgeError('BRIDGE_INVALID_ARGUMENT', `maxSeats 必须在 1..${this.limits.maxRoomSeats}`)
    }
    await this.deps.reciprocity.require('room')
    this.requireContributing(appId)
    const namespace = roomNamespace(appId, roomId)
    const ticket = this.deps.tickets.issue('room', namespace, this.limits.roomTicketTtlSec)
    const room = await this.deps.p2p.createRoom({ namespace, roomId, maxSeats })
    this.trackSession(appId, roomId, namespace, room.sessionId)
    return {
      value: {
        roomId,
        namespace,
        sessionId: room.sessionId,
        ticket,
        expiresAt: this.clock() + this.limits.roomTicketTtlSec * 1000,
      },
      bytes: 0,
    }
  }

  private async handleJoinRoom(appId: string, args: unknown): Promise<BridgeOutcome> {
    const input = this.args(args)
    const roomId = this.roomIdArg(input.roomId)
    if (typeof input.ticket !== 'string' || !input.ticket.trim() || input.ticket.length > MAX_TICKET_CHARS) {
      throw new BridgeError('BRIDGE_INVALID_ARGUMENT', '入房票据非法')
    }
    await this.deps.reciprocity.require('room')
    this.requireContributing(appId)
    const namespace = roomNamespace(appId, roomId)
    const verdict = await this.deps.tickets.verify(input.ticket, 'room', namespace)
    if (!verdict.ok) throw new BridgeError('BRIDGE_SCOPE', `票据不可用：${verdict.code ?? 'unknown'}`)
    const room = await this.deps.p2p.joinRoom({ namespace, roomId, ticket: input.ticket })
    this.trackSession(appId, roomId, namespace, room.sessionId)
    return { value: { roomId, namespace, sessionId: room.sessionId }, bytes: 0 }
  }

  private roomIdArg(value: unknown): string {
    if (typeof value !== 'string' || !ROOM_ID.test(value)) throw new BridgeError('BRIDGE_INVALID_ARGUMENT', '房间 ID 非法')
    return value
  }

  /** 应用账本判定：只读应用只能浏览，不能下载与入房。 */
  private requireContributing(appId: string): void {
    if (this.deps.ledger?.appState(appId).readOnly === true) {
      throw new BridgeError('BRIDGE_APP_READ_ONLY', `${appId} 连续 30 天只消费未贡献，已降为只读`)
    }
  }

  /** 限速：每应用每分钟调用数；被拒调用同样计数，避免用异常刷接口。 */
  private enforceRate(appId: string): void {
    const usage = this.usageOf(appId)
    const now = this.clock()
    usage.calls = usage.calls.filter(at => now - at < RATE_WINDOW_MS)
    if (usage.calls.length >= this.limits.callsPerMinute) {
      throw new BridgeError('BRIDGE_RATE_LIMITED', `每分钟调用超过 ${this.limits.callsPerMinute} 次`)
    }
    usage.calls.push(now)
  }

  private usageOf(appId: string): AppUsage {
    const day = Math.floor(this.clock() / DAY_MS)
    const current = this.usage.get(appId)
    if (current && current.day === day) return current
    const next: AppUsage = { calls: current?.calls ?? [], day, publishRecords: 0, publishBytes: 0, downloadBytes: 0 }
    this.usage.set(appId, next)
    return next
  }

  private trackSession(appId: string, roomId: string, namespace: string, sessionId: string): void {
    const sessions = this.roomSessions.get(appId) ?? []
    sessions.push({ appId, roomId, namespace, sessionId, at: this.clock() })
    this.roomSessions.set(appId, sessions)
  }

  /** 审计失败不能反过来阻断已放行的调用：宿主落盘异常只丢这一行。 */
  private async audit(entry: BridgeAuditEntry): Promise<void> {
    try {
      await this.deps.audit.record(entry)
    } catch (error) {
      void error
    }
  }
}

/** 房间命名空间：`app:<appId>/room:<roomId>`。 */
export function roomNamespace(appId: string, roomId: string): string {
  return `app:${appId}/room:${roomId}`
}

/** 便捷构造：与 `new EcosystemBridge(deps, options)` 等价。 */
export function createEcosystemBridge(deps: EcosystemBridgeDeps, options: EcosystemBridgeOptions = {}): EcosystemBridge {
  return new EcosystemBridge(deps, options)
}
