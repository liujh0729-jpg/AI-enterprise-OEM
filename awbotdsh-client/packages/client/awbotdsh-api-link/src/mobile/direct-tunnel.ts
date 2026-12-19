/**
 * AWBot 直连隧道（电脑端）：手机把本机 dsh web 的 HTTP 与 WebSocket 经已配对的直连通道代理过来。
 *
 * 传输只用直连通道上的文本帧，所有隧道帧带 `{"awbotTunnel":1,...}` 标记，因此与既有的消息、
 * 指令、设置与 RTC 信令共用同一条 DataChannel 而互不干扰；`/direct/tunnel/*` 的加密帧只承载
 * 一元请求回退，事件推送仍走 RTC。
 *
 * 鉴权：`/direct/tunnel/ticket` 用设备令牌换一张 32B 一次性票据（30 秒、单次使用、绑定 peerId、
 * 只存内存）。手机在 DataChannel 上回 `auth {ticket}` 兑现后，本机内存里换一张租约；租约只用于
 * 本机连自己的 mux 套接字，不外发手机，也不落盘。
 *
 * 权限边界：隧道等于把本机 owner 权限借给手机，所以一元请求剥掉 cookie / authorization /
 * forwarded 一类头，只接受 `/api` 之下的路径，拒绝 `/connect` 与带 token 的 URL；流只按 mux
 * 端点名开流，不接受任意上游地址；请求体、流分片与并发数都有上限。
 */
import { randomBytes } from 'node:crypto'
import type { ConnectionTrustRequest, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'

/** 隧道 Peer：每次认证换一个，与本机浏览器、其它手机互不共享作用域。 */
type TunnelPeer = ReturnType<HostConnectionHandle['createPeer']>

/** 一次性隧道票据的有效期。 */
export const TUNNEL_TICKET_TTL_MS = 30_000
/** 票据原始字节数。 */
const TICKET_BYTES = 32
/** 一元请求体上限，超出按 413 拒绝。 */
export const TUNNEL_MAX_BODY_BYTES = 1024 * 1024
/** 单个流分片（一个 mux item）上限，RTC 传输层已在 8 KiB 上分片。 */
export const TUNNEL_MAX_ITEM_BYTES = 1024 * 1024
/** 一元响应上限，超出按 502 拒绝：大响应不能塞进 DataChannel。 */
export const TUNNEL_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
/** 每台手机同时进行的一元请求数。 */
export const TUNNEL_MAX_UNARY = 4
/** 每台手机同时打开的流数。 */
export const TUNNEL_MAX_STREAMS = 8
/** 租约查询参数：本机 mux 套接字升级时用它换回隧道 Peer。 */
export const TUNNEL_LEASE_PARAM = 'awbotTunnelLease'
/** 打开 mux 套接字的超时。 */
const TUNNEL_OPEN_TIMEOUT_MS = 5_000
/** 同时保留的一次性票据上限：已过期项在读票时清掉，这是兜底封顶。 */
const TICKET_LIMIT = 128

/** 隧道帧与普通消息的分流标记。 */
const TUNNEL_MARKER = 'awbotTunnel'

/**
 * 剥掉的请求头：身份、代理链与传输层自有头都不能借给手机。
 * 其余 `x-forwarded-*`、`sec-*` 前缀另行按前缀剥。
 */
const DROPPED_HEADERS = new Set([
  'cookie',
  'authorization',
  'proxy-authorization',
  'forwarded',
  'host',
  'connection',
  'upgrade',
  'keep-alive',
  'content-length',
  'transfer-encoding',
  'te',
  'trailer',
])

/** 一元请求允许的方法：与 Connection 的 Fetch 路由集合一致。 */
const UNARY_METHODS = new Set(['GET', 'HEAD', 'POST'])

/** 最小套接字面：默认实现是进程内 WebSocket，测试注入假实现。 */
export interface TunnelSocket {
  onmessage: ((event: { readonly data: unknown }) => void) | null
  onopen: (() => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  send(data: string): void
  close(): void
}

/** 手机发来的隧道帧；`awbotTunnel` 标记已在解析时校验。 */
export type TunnelInboundFrame =
  | { readonly t: 'auth'; readonly ticket: string }
  | {
    readonly t: 'req'
    readonly id: string
    readonly method: string
    readonly path: string
    readonly headers: Readonly<Record<string, string>>
    readonly body: string
  }
  | { readonly t: 'open'; readonly id: string; readonly path: string; readonly payload: unknown }
  | { readonly t: 'op'; readonly id: string; readonly data: string }
  | { readonly t: 'end'; readonly id: string }
  | { readonly t: 'cancel'; readonly id: string }
  | { readonly t: 'ping' }
  | { readonly t: 'pong' }

/** 一元请求（帧与加密帧回退共用）。 */
export interface TunnelUnaryRequest {
  readonly method: string
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  /** base64 编码的请求体。 */
  readonly body: string
}

/** 一元结果：成功带状态与正文，失败只带状态与稳定错误码。 */
export interface TunnelUnaryOutcome {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  /** base64 编码的响应体；失败时为空串。 */
  readonly body: string
  /** 失败时的稳定错误码，成功时不出现。 */
  readonly code?: string
}

/** 直连服务看到的隧道端口：铸造票据、交接帧、处理回退请求、释放一台手机。 */
export interface DirectTunnelPort {
  /**
   * 为这台手机铸造一次性隧道票据。
   * @param peerId - 已配对手机。
   * @returns 票据与过期时间（ISO 字符串）。
   */
  mint(peerId: string): { ticket: string; expiresAt: string }
  /**
   * 处理一条隧道帧；未认证、帧不合法都只回错误帧或记日志，不抛给调用方。
   * @param peerId - 收到该帧的已配对手机。
   * @param text - DataChannel 上的完整文本帧。
   */
  accept(peerId: string, text: string): void
  /**
   * 加密帧回退的一元请求：推送仍走 RTC，这条只答一次。
   * @param peerId - 已配对手机（设备令牌已校验）。
   * @param input - 解密后的请求记录 `{method, path, headers?, body?}`。
   * @returns 状态、响应头与 base64 正文。
   */
  request(peerId: string, input: unknown): Promise<TunnelUnaryOutcome>
  /**
   * 释放这台手机的隧道状态（撤销配对、RTC 断开、插件停用）。
   * @param peerId - 已配对手机。
   */
  drop(peerId: string): void
}

/** 凭据注册表的最小面：隧道只登记一个 mux 租约校验器。 */
export interface TunnelCredentialRegistry {
  /**
   * 登记一个凭据校验器。
   * @param provider - 认领 mux 租约查询参数的校验器；其它请求一律交还给后续提供方。
   * @returns 撤销登记的收尾函数。
   */
  register(provider: { authenticate(request: ConnectionTrustRequest): TunnelPeer | undefined }): () => Promise<void>
}

export interface DirectTunnelOptions {
  /** 以隧道 Peer 身份调本机 `/api` 共享处理器（一元请求与 Fetch 路由）。 */
  fetch: (request: Request, peer: TunnelPeer) => Promise<Response>
  /** 每次认证换一个独立 Peer，通道关闭时释放。 */
  createPeer: () => TunnelPeer
  /** 本机凭据注册表：mux 套接字升级只认隧道租约查询参数。 */
  authentication: TunnelCredentialRegistry
  /** 本机 web 服务来源，例如 `http://127.0.0.1:3080`。 */
  origin: () => string
  /** 经这台手机的直连通道回帧。 */
  send: (peerId: string, text: string) => Promise<void>
  /** 打开 mux 套接字；默认连本机 `/api/remote.mux`。 */
  openSocket?: (url: string) => TunnelSocket
  logger?: { info: (message: string) => void; warn: (message: string) => void }
}

/** 一台手机已认证的隧道通道。 */
interface TunnelChannel {
  readonly peerId: string
  readonly peer: TunnelPeer
  /** 只用于本机 mux 套接字的租约参数。 */
  readonly lease: string
  socket: TunnelSocket | null
  /** 正在打开、还没交给 `socket` 的套接字：释放通道时要一并关掉。 */
  pending: TunnelSocket | null
  opening: Promise<TunnelSocket> | null
  /** 已开流编号：超出上限或未知编号都按错误帧答。 */
  readonly streams: Set<string>
  /** 进行中的一元请求数。 */
  unary: number
}

/**
 * 判断一条文本帧是不是隧道帧。
 * @param text - DataChannel 上的完整文本帧。
 * @returns 带 `awbotTunnel: 1` 标记的 JSON 对象为真；其它文本（含普通 JSON 消息）为假。
 */
export function isTunnelFrameText(text: string): boolean {
  if (!text.includes(TUNNEL_MARKER)) return false
  try {
    const value: unknown = JSON.parse(text)
    return recordOf(value)?.awbotTunnel === 1
  } catch (error) {
    // 不是 JSON 的普通消息照旧进收件箱，这里只决定分流。
    void error
    return false
  }
}

/**
 * 解析一条隧道帧。
 * @param text - DataChannel 上的完整文本帧。
 * @returns 归一化后的帧；标记、类型或必填字段不合法时返回 undefined。
 */
export function parseTunnelFrame(text: string): TunnelInboundFrame | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    void error
    return undefined
  }
  const row = recordOf(value)
  if (row === null || row.awbotTunnel !== 1) return undefined
  const id = textOf(row.id)
  switch (row.t) {
    case 'auth': {
      const ticket = textOf(row.ticket)
      return ticket === '' ? undefined : { t: 'auth', ticket }
    }
    case 'req': {
      if (id === '') return undefined
      return {
        t: 'req',
        id,
        method: textOf(row.method).toUpperCase(),
        path: textOf(row.path),
        headers: safeHeaders(row.headers),
        body: typeof row.body === 'string' ? row.body : '',
      }
    }
    case 'open': {
      if (id === '') return undefined
      return { t: 'open', id, path: textOf(row.path), payload: row.payload }
    }
    case 'op': {
      if (id === '') return undefined
      return { t: 'op', id, data: typeof row.data === 'string' ? row.data : '' }
    }
    case 'end':
    case 'cancel':
      return id === '' ? undefined : { t: row.t, id }
    case 'ping':
      return { t: 'ping' }
    case 'pong':
      return { t: 'pong' }
    default:
      return undefined
  }
}

/**
 * 直连隧道：一次性票据、隧道通道与 mux 套接字。
 * 生命周期跟着装配它的插件走；`dispose()` 释放全部通道与凭据注册。
 */
export class DirectTunnel implements DirectTunnelPort {
  /** 一次性票据：`ticket → peerId`，兑现即删，过期即失效。 */
  private readonly tickets = new Map<string, { readonly peerId: string; readonly expiresAt: number }>()
  private readonly channels = new Map<string, TunnelChannel>()
  private readonly unregister: () => Promise<void>
  private disposed = false

  /** @param options - 本机 `/api` 处理器、Peer 铸造、凭据注册表、回帧通道与套接字工厂。 */
  constructor(private readonly options: DirectTunnelOptions) {
    this.unregister = options.authentication.register({
      authenticate: (request: ConnectionTrustRequest) => this.leasePeer(request),
    })
  }

  /**
   * 铸造一次性票据：32B 随机、30 秒有效、绑定 peerId、只在内存。
   * @param peerId - 已配对手机。
   * @returns 票据与过期时间。
   */
  mint(peerId: string): { ticket: string; expiresAt: string } {
    this.pruneTickets()
    const ticket = randomBytes(TICKET_BYTES).toString('base64url')
    const expiresAt = Date.now() + TUNNEL_TICKET_TTL_MS
    this.tickets.set(ticket, { peerId, expiresAt })
    return { ticket, expiresAt: new Date(expiresAt).toISOString() }
  }

  accept(peerId: string, text: string): void {
    if (this.disposed) return
    const frame = parseTunnelFrame(text)
    if (frame === undefined) {
      this.options.logger?.warn(`直连隧道帧无法解析（peer=${peerId}）`)
      return
    }
    switch (frame.t) {
      case 'auth':
        this.authenticate(peerId, frame.ticket)
        return
      case 'ping':
        this.post(peerId, { t: 'pong' })
        return
      case 'req':
        void this.serve(peerId, frame.id, frame).catch((error: unknown) => {
          this.options.logger?.warn(`直连隧道一元请求处理失败（peer=${peerId}）：${reasonOf(error)}`)
        })
        return
      case 'open':
        void this.openStream(peerId, frame.id, frame.path, frame.payload).catch((error: unknown) => {
          this.options.logger?.warn(`直连隧道开流失败（peer=${peerId}, stream=${frame.id}）：${reasonOf(error)}`)
        })
        return
      case 'op':
        this.uplink(peerId, frame.id, frame.data)
        return
      case 'end':
      case 'cancel':
        this.finishStream(peerId, frame.id, frame.t)
        return
      case 'pong':
        return
      default:
        assertNever(frame)
    }
  }

  async request(peerId: string, input: unknown): Promise<TunnelUnaryOutcome> {
    const channel = this.channels.get(peerId)
    if (channel !== undefined) return await this.forward(channel.peer, unaryOfRecord(input))
    // 回退路径只凭设备令牌：没有隧道通道时借一个一次性 Peer，答完即释放。
    const peer = this.options.createPeer()
    try {
      return await this.forward(peer, unaryOfRecord(input))
    } finally {
      void peer.dispose().catch((error: unknown) => {
        this.options.logger?.warn(`直连隧道临时 Peer 释放失败：${reasonOf(error)}`)
      })
    }
  }

  drop(peerId: string): void {
    for (const [ticket, entry] of this.tickets) if (entry.peerId === peerId) this.tickets.delete(ticket)
    const channel = this.channels.get(peerId)
    if (channel === undefined) return
    this.channels.delete(peerId)
    this.closeChannel(channel)
  }

  /** 释放全部通道与凭据注册。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const peerId of [...this.channels.keys()]) this.drop(peerId)
    this.tickets.clear()
    void this.unregister().catch((error: unknown) => {
      this.options.logger?.warn(`直连隧道凭据注册撤销失败：${reasonOf(error)}`)
    })
  }

  /** 兑现票据：单次使用，过期与重复使用都失效，且必须属于这条通道的手机。 */
  private authenticate(peerId: string, ticket: string): void {
    if (this.redeem(ticket) !== peerId) {
      this.options.logger?.warn(`直连隧道认证被拒（peer=${peerId}）：票据无效、已用过或不属于这台手机`)
      this.post(peerId, { t: 'err', code: 'unauthorized' })
      return
    }
    // 重新认证替换旧通道：旧租约、旧 Peer 与旧流一并作废。
    this.drop(peerId)
    this.channels.set(peerId, {
      peerId,
      peer: this.options.createPeer(),
      lease: randomBytes(32).toString('base64url'),
      socket: null,
      pending: null,
      opening: null,
      streams: new Set<string>(),
      unary: 0,
    })
    this.options.logger?.info(`直连隧道已就绪（peer=${peerId}）`)
  }

  private redeem(ticket: string): string | undefined {
    const entry = this.tickets.get(ticket)
    if (entry === undefined) return undefined
    // 单次使用：无论是否过期，兑现过就不再有第二张。
    this.tickets.delete(ticket)
    return entry.expiresAt > Date.now() ? entry.peerId : undefined
  }

  private pruneTickets(): void {
    const now = Date.now()
    for (const [ticket, entry] of this.tickets) if (entry.expiresAt <= now) this.tickets.delete(ticket)
    while (this.tickets.size >= TICKET_LIMIT) {
      const oldest = this.tickets.keys().next()
      if (oldest.done === true) return
      this.tickets.delete(oldest.value)
    }
  }

  /** mux 套接字升级的凭据：只认隧道租约查询参数，找不到就交给下一个凭据提供方。 */
  private leasePeer(request: ConnectionTrustRequest): TunnelPeer | undefined {
    const url = typeof request.url === 'string' ? request.url : ''
    if (!url.includes(TUNNEL_LEASE_PARAM)) return undefined
    let lease: string | null
    try {
      lease = new URL(url, 'http://awbot.invalid').searchParams.get(TUNNEL_LEASE_PARAM)
    } catch (error) {
      void error
      return undefined
    }
    for (const channel of this.channels.values()) if (channel.lease === lease) return channel.peer
    return undefined
  }

  private channel(peerId: string, id: string): TunnelChannel | undefined {
    const channel = this.channels.get(peerId)
    if (channel === undefined) {
      this.post(peerId, { t: 'err', id, status: 401, code: 'unauthorized' })
      return undefined
    }
    return channel
  }

  /** 一元请求：先剥头、再校验路径与体积，最后以隧道 Peer 调本机 `/api`。 */
  private async serve(peerId: string, id: string, request: TunnelUnaryRequest): Promise<void> {
    const channel = this.channel(peerId, id)
    if (channel === undefined) return
    if (channel.unary >= TUNNEL_MAX_UNARY) {
      this.post(peerId, { t: 'err', id, status: 429, code: 'busy' })
      return
    }
    channel.unary += 1
    try {
      const outcome = await this.forward(channel.peer, request)
      if (outcome.code === undefined) {
        this.post(peerId, { t: 'res', id, status: outcome.status, headers: outcome.headers, body: outcome.body })
        return
      }
      this.post(peerId, { t: 'err', id, status: outcome.status, code: outcome.code })
    } finally {
      channel.unary -= 1
    }
  }

  private async forward(peer: TunnelPeer, request: TunnelUnaryRequest): Promise<TunnelUnaryOutcome> {
    const failure = (status: number, code: string): TunnelUnaryOutcome => ({ status, headers: {}, body: '', code })
    if (!UNARY_METHODS.has(request.method)) return failure(405, 'method_not_allowed')
    const path = apiPathOf(request.path)
    if (path === undefined) return failure(403, 'path_refused')
    const body = decodeText(request.body, TUNNEL_MAX_BODY_BYTES)
    if (body === undefined) return failure(413, 'body_too_large')
    let origin: string
    try {
      origin = this.options.origin().trim()
    } catch (error) {
      // 监听还没绑定时没有可用的本机来源：明确失败，不让拒绝变成未处理异常。
      this.options.logger?.warn(`直连隧道读本机来源失败：${reasonOf(error)}`)
      return failure(502, 'origin_unavailable')
    }
    if (origin === '') return failure(502, 'origin_unavailable')
    const headers = new Headers(safeHeaders(request.headers))
    const init: RequestInit = { method: request.method, headers }
    if (request.method !== 'GET' && request.method !== 'HEAD' && body.length > 0) init.body = new Uint8Array(body)
    let response: Response
    try {
      response = await this.options.fetch(new Request(new URL(path, origin), init), peer)
    } catch (error) {
      this.options.logger?.warn(`直连隧道一元请求失败（${request.method} ${path}）：${reasonOf(error)}`)
      return failure(502, 'upstream_failed')
    }
    let bytes: Buffer
    try {
      bytes = Buffer.from(await response.arrayBuffer())
    } catch (error) {
      this.options.logger?.warn(`直连隧道读取响应失败（${request.method} ${path}）：${reasonOf(error)}`)
      return failure(502, 'upstream_failed')
    }
    if (bytes.length > TUNNEL_MAX_RESPONSE_BYTES) return failure(502, 'response_too_large')
    return { status: response.status, headers: responseHeaders(response.headers), body: bytes.toString('base64') }
  }

  /** 开流：校验端点与并发上限，把 mux 的 `open` 交给本机 `/api/remote.mux`。 */
  private async openStream(peerId: string, id: string, path: string, payload: unknown): Promise<void> {
    const channel = this.channel(peerId, id)
    if (channel === undefined) return
    if (channel.streams.size >= TUNNEL_MAX_STREAMS) {
      this.post(peerId, { t: 'err', id, code: 'too_many_streams' })
      return
    }
    const endpoint = endpointOf(path)
    if (endpoint === undefined) {
      this.post(peerId, { t: 'err', id, code: 'path_refused' })
      return
    }
    let socket: TunnelSocket
    try {
      socket = await this.mux(channel)
    } catch (error) {
      this.options.logger?.warn(`直连隧道 mux 未就绪：${reasonOf(error)}`)
      this.post(peerId, { t: 'err', id, code: 'mux_unavailable' })
      return
    }
    channel.streams.add(id)
    // 套接字可能已处于 CONNECTING/CLOSED：send 会同步抛错，按已有 err 帧答，不能让流悬着。
    if (!this.sendMux(socket, { type: 'open', streamId: id, endpoint, payload: payloadOf(payload) })) {
      channel.streams.delete(id)
      this.post(peerId, { t: 'err', id, code: 'mux_unavailable' })
      return
    }
    this.post(peerId, { t: 'opened', id })
  }

  private uplink(peerId: string, id: string, data: string): void {
    const channel = this.channel(peerId, id)
    if (channel === undefined) return
    if (!channel.streams.has(id)) {
      this.post(peerId, { t: 'err', id, code: 'no_stream' })
      return
    }
    const socket = channel.socket
    if (socket === null) {
      this.post(peerId, { t: 'err', id, code: 'mux_unavailable' })
      return
    }
    const bytes = decodeText(data, TUNNEL_MAX_ITEM_BYTES)
    if (bytes === undefined) {
      this.post(peerId, { t: 'err', id, code: 'item_too_large' })
      return
    }
    let value: unknown
    try {
      value = JSON.parse(bytes.toString('utf8')) as unknown
    } catch (error) {
      void error
      this.post(peerId, { t: 'err', id, code: 'invalid_item' })
      return
    }
    if (!this.sendMux(socket, { type: 'item', streamId: id, value })) {
      channel.streams.delete(id)
      this.post(peerId, { t: 'err', id, code: 'mux_unavailable' })
    }
  }

  private finishStream(peerId: string, id: string, kind: 'end' | 'cancel'): void {
    const channel = this.channel(peerId, id)
    if (channel === undefined) return
    if (!channel.streams.delete(id)) {
      this.post(peerId, { t: 'err', id, code: 'no_stream' })
      return
    }
    const socket = channel.socket
    if (socket !== null) this.sendMux(socket, { type: kind, streamId: id })
  }

  /**
   * 向本机 mux 套接字发一帧：套接字处于 CONNECTING/CLOSED 时 `send` 同步抛错，
   * 这里收住并返回 false，由调用方按协议回 err 帧。
   * @param socket - 本机 mux 套接字。
   * @param frame - mux 帧（`open / item / end / cancel`）。
   * @returns 已发出为 true；套接字不可写为 false。
   */
  private sendMux(socket: TunnelSocket, frame: Record<string, unknown>): boolean {
    try {
      socket.send(JSON.stringify(frame))
      return true
    } catch (error) {
      this.options.logger?.warn(`直连隧道 mux 发送失败（stream=${textOf(frame.streamId)}）：${reasonOf(error)}`)
      return false
    }
  }

  /** 取（必要时打开）本机 mux 套接字；同一台手机只保持一条。 */
  private mux(channel: TunnelChannel): Promise<TunnelSocket> {
    if (channel.socket !== null) return Promise.resolve(channel.socket)
    if (channel.opening !== null) return channel.opening
    const opening = new Promise<TunnelSocket>((resolve, reject) => {
      let settled = false
      const socket = (this.options.openSocket ?? localSocket)(this.muxUrl(channel))
      channel.pending = socket
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        channel.pending = null
        socket.close()
        reject(new Error('本机 mux 套接字打开超时'))
      }, TUNNEL_OPEN_TIMEOUT_MS)
      socket.onmessage = (event) => { this.muxFrame(channel, event.data) }
      socket.onopen = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        channel.pending = null
        // 通道在打开期间已被替换或释放：这条套接字不再属于任何手机。
        if (this.channels.get(channel.peerId) !== channel) {
          socket.close()
          reject(new Error('直连隧道通道已释放'))
          return
        }
        channel.socket = socket
        resolve(socket)
      }
      socket.onerror = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        channel.pending = null
        reject(new Error('本机 mux 套接字连接失败'))
      }
      socket.onclose = () => {
        clearTimeout(timer)
        channel.pending = null
        if (!settled) {
          settled = true
          reject(new Error('本机 mux 套接字在打开前关闭'))
          return
        }
        if (channel.socket !== socket) return
        channel.socket = null
        // 套接字没了：这条通道上的流全部结束，等手机重新认证。
        this.failStreams(channel, 'mux_closed')
      }
    })
    channel.opening = opening
    return opening.finally(() => { channel.opening = null })
  }

  private muxUrl(channel: TunnelChannel): string {
    const origin = this.options.origin().trim()
    if (origin === '') throw new Error('本机 web 服务未监听')
    const url = new URL('/api/remote.mux', origin)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set(TUNNEL_LEASE_PARAM, channel.lease)
    return url.toString()
  }

  /** mux 下行帧转隧道帧：`item / end / error` 一一对应。 */
  private muxFrame(channel: TunnelChannel, data: unknown): void {
    if (typeof data !== 'string') return
    let value: unknown
    try {
      value = JSON.parse(data)
    } catch (error) {
      void error
      return
    }
    const row = recordOf(value)
    if (row === null) return
    const id = textOf(row.streamId)
    if (id === '') return
    if (row.type === 'item') {
      this.post(channel.peerId, { t: 'item', id, data: encodeItem(row.value) })
      return
    }
    if (row.type === 'end') {
      channel.streams.delete(id)
      this.post(channel.peerId, { t: 'end', id })
      return
    }
    if (row.type === 'error') {
      channel.streams.delete(id)
      const error = recordOf(row.error)
      this.post(channel.peerId, { t: 'err', id, code: textOf(error?.code) || 'stream_failed', message: textOf(error?.message) })
    }
  }

  private failStreams(channel: TunnelChannel, code: string): void {
    for (const id of [...channel.streams]) this.post(channel.peerId, { t: 'err', id, code })
    channel.streams.clear()
  }

  private closeChannel(channel: TunnelChannel): void {
    this.failStreams(channel, 'tunnel_closed')
    const socket = channel.socket
    const pending = channel.pending
    channel.socket = null
    channel.pending = null
    channel.opening = null
    socket?.close()
    pending?.close()
    void channel.peer.dispose().catch((error: unknown) => {
      this.options.logger?.warn(`直连隧道 Peer 释放失败（peer=${channel.peerId}）：${reasonOf(error)}`)
    })
  }

  /** 回一帧给手机：标记恒在最外层，发送失败只记日志。 */
  private post(peerId: string, frame: Record<string, unknown>): void {
    const text = JSON.stringify({ awbotTunnel: 1, ...frame })
    void this.options.send(peerId, text).catch((error: unknown) => {
      this.options.logger?.warn(`直连隧道回帧失败（peer=${peerId}）：${reasonOf(error)}`)
    })
  }
}

/** 把进程内 WebSocket 适配成 {@link TunnelSocket}；DOM 事件只透传 data。 */
function localSocket(url: string): TunnelSocket {
  const socket = new WebSocket(url)
  const handle: TunnelSocket = {
    onmessage: null,
    onopen: null,
    onerror: null,
    onclose: null,
    send: (data) => { socket.send(data) },
    close: () => { socket.close() },
  }
  socket.onmessage = (event) => { handle.onmessage?.({ data: event.data }) }
  socket.onopen = () => { handle.onopen?.() }
  socket.onerror = () => { handle.onerror?.() }
  socket.onclose = () => { handle.onclose?.() }
  return handle
}

/**
 * 手机能借道的一元路径：只接受 `/api` 之下，拒绝 `/connect`、绝对 URL 与带 token 的查询。
 * @param raw - 帧里的 `path`。
 * @returns 保留查询串的相对路径；被拒时返回 undefined。
 */
function apiPathOf(raw: string): string | undefined {
  const text = raw.trim()
  if (text === '' || text.length > 4096) return undefined
  // 绝对 URL 与协议相对地址会把请求引到别的源，一律不受理。
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('//')) return undefined
  let url: URL
  try {
    url = new URL(text, 'http://awbot.invalid')
  } catch (error) {
    void error
    return undefined
  }
  const path = url.pathname
  if (path !== '/api' && !path.startsWith('/api/')) return undefined
  if (path === '/connect' || path === '/api/connect' || path.startsWith('/api/connect/')) return undefined
  if (url.searchParams.has('token')) return undefined
  return `${path}${url.search}`
}

/**
 * 手机能开的 mux 端点：两段式 `namespace/method` 或 Gateway 自有的 `$events`，
 * 不接受绝对地址、路径、查询串与 `/connect`。
 * @param raw - 帧里的 `path`。
 * @returns 端点名；不合法时返回 undefined。
 */
function endpointOf(raw: string): string | undefined {
  const text = raw.trim()
  if (text === '' || text.length > 256) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('/')) return undefined
  if (/[\s?#]/.test(text)) return undefined
  if (/(^|\/)connect(\/|$)/.test(text)) return undefined
  return text
}

/**
 * 归一化手机给的头：小写名字，剥掉身份、代理链与传输层自有头。
 * @param raw - 帧里的 `headers`。
 * @returns 可安全交给本机 `/api` 的头表。
 */
function safeHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  const row = recordOf(raw)
  if (row === null) return out
  for (const [name, value] of Object.entries(row)) {
    const key = name.toLowerCase().trim()
    if (key === '' || DROPPED_HEADERS.has(key) || key.startsWith('x-forwarded-') || key.startsWith('sec-')) continue
    if (typeof value !== 'string' || value.length > 8192) continue
    out[key] = value
  }
  return out
}

/** 回给手机的响应头：剥掉 cookie 与逐跳头。 */
function responseHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, name) => {
    const key = name.toLowerCase()
    if (key === 'set-cookie' || DROPPED_HEADERS.has(key)) return
    out[key] = value
  })
  return out
}

/** 解密后的回退请求记录归一化。 */
function unaryOfRecord(input: unknown): TunnelUnaryRequest {
  const row = recordOf(input)
  if (row === null) return { method: '', path: '', headers: {}, body: '' }
  return {
    method: textOf(row.method).toUpperCase(),
    path: textOf(row.path),
    headers: safeHeaders(row.headers),
    body: typeof row.body === 'string' ? row.body : '',
  }
}

/** mux `open` 的载荷：手机没带就按空参数开，交给 mux 自己校验。 */
function payloadOf(raw: unknown): unknown {
  return recordOf(raw) ?? { args: {} }
}

/** 单个流分片的编码：JSON 正文的 UTF-8 字节做 base64，体积由解码侧再核。 */
function encodeItem(value: unknown): string {
  return Buffer.from(JSON.stringify(value === undefined ? null : value), 'utf8').toString('base64')
}

/**
 * 解出 base64 文本。
 * @param raw - base64 文本。
 * @param limit - 解码后的字节上限。
 * @returns 解码后的字节；格式不合法或超出上限时返回 undefined。
 */
function decodeText(raw: string, limit: number): Buffer | undefined {
  if (raw === '') return Buffer.alloc(0)
  // 长度先估一遍，避免为超大载荷分配缓冲。
  if (raw.length > Math.ceil(limit / 3) * 4 + 4) return undefined
  let bytes: Buffer
  try {
    bytes = Buffer.from(raw, 'base64')
  } catch (error) {
    void error
    return undefined
  }
  if (bytes.length === 0 || bytes.length > limit) return undefined
  return bytes
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function assertNever(value: never): never {
  throw new Error(`awbotdsh-api-link: 未处理的隧道帧 ${JSON.stringify(value)}`)
}
