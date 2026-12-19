/**
 * 手机 AWBot ↔ 主机直连：不依赖平台也能配对和收发消息。
 *
 * 主机自带一个局域网 HTTP 监听与一次性配对码（XXXX-XXXX，10 分钟）：
 * - 手机与主机在同一局域网：二维码/手输码里带内网地址，直连即可；
 * - 不在同一局域网：二维码里带用户在「环境监测 → P2P」配置的对外地址（端口映射/反向代理可达时同样可用）。
 *
 * 配对成功后双方用 X25519 交换密钥，会话密钥由 HKDF 派生，帧用 AES-256-GCM 加解密；
 * 设备令牌只存 sha256，配对记录与消息队列以 0600 落盘。平台在线时由上层另外把手机挂到账号下。
 *
 * 除收发消息与信令外，同一套加密帧也承载手机指令：`/direct/command` 受理执行、`/direct/command-status`
 * 轮询进度、`/direct/report` 回报电脑下发任务的进度；没上中继连接时这就是指令的唯一通道。
 * 同一套帧也承载工作区列表：`/direct/workspaces` 只用于手机选择下发目标，不提供会话浏览。
 *
 * 直连隧道（`/direct/tunnel/ticket` 与 `/direct/tunnel/req`）复用同一套令牌与封帧口径；
 * 隧道帧在 DataChannel 上带 `{"awbotTunnel":1,...}` 标记，交给 `DirectTunnelPort`，
 * 其余文本照旧进收件箱。
 */
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces, hostname } from 'node:os'
import QRCode from 'qrcode'
import { RtcDataChannelTransport, type RtcIceServer, type RtcPeerConnectionFactory, type RtcSignal } from '@dsh-remote/webrtc'
import { readJsonFile, statePath, writeJson0600 } from '../core/fs.js'
import { recordOf } from '../core/json.js'
import { reportStatusOf, type PhoneTaskReport } from './command-runner.js'
import { isTunnelFrameText, type DirectTunnelPort, type TunnelUnaryOutcome } from './direct-tunnel.js'
import type { BrowserWorkspace } from './workspace-browser.js'

/** 配对码字符集：去掉 0/O、1/I 等易混字符，保证手输可用。 */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
/** 配对码有效期。 */
export const DIRECT_CODE_TTL_MS = 10 * 60 * 1000
/** 同一来源连续输错配对码的上限：达到即作废当前待用码。 */
export const DIRECT_PAIR_MAX_FAILURES = 5
/** 配对失败计数保留的时限：与配对码同量级，过期条目在下次写入时清掉。 */
const PAIR_FAILURE_TTL_MS = DIRECT_CODE_TTL_MS
/** 配对失败计数的来源条目上限：来源再多也封顶，先清过期再淘汰最旧。 */
const PAIR_FAILURE_SOURCES_MAX = 1024
/** 配对失败统一文案：不区分无待用码 / 已过期 / 不匹配，避免状态预言机。 */
const PAIR_REJECTED = '配对码无效或已过期，请在电脑上重新生成'
/** 默认监听端口；被占用时退回系统分配的端口。 */
export const DIRECT_DEFAULT_PORT = 47655
/** 单个请求体上限。 */
const MAX_BODY = 256 * 1024
/** 每个设备的消息保留条数。 */
const MESSAGE_LIMIT = 200
/** 手机一次拉取待发消息的默认条数：帧体积可控，剩下的下次再拉。 */
export const DIRECT_OUTBOX_PULL = 50
/** 每台设备保留的信令条数：一次协商通常只有几条 offer/answer/ICE。 */
const SIGNAL_LIMIT = 50
/** D2 主机绑定票据的待确认时限：超时后手机需重新发起。 */
const CLAIM_TTL_MS = 10 * 60 * 1000
/** D1 配对应答等票据的上限：平台慢时直接跳过，不拖住配对。 */
const PLATFORM_OFFER_TIMEOUT_MS = 5000
/** 绑定码格式：平台生成的 XXXX-XXXX。 */
const BIND_CODE_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/
/** 手机回传的 Remote 配对验证码：Remote 主机端只发数字。 */
const VERIFICATION_CODE_PATTERN = /^\d{4,12}$/
/** 中继配对文本上限：真实值是站点地址或一段会话 JSON（数百字节），这里只封住封套体积。 */
const RELAY_PAIRING_TEXT_MAX = 8 * 1024
/** 中继配对不可用时回给手机的固定文案。 */
const RELAY_UNAVAILABLE = '远程服务不可用'
/** 回给手机的失败原因上限：错误行不占满整帧。 */
const RELAY_ERROR_MAX = 200

/** 二维码里的配对内容：主机身份、可尝试的地址列表与一次性码。 */
export interface DirectPairPayload {
  v: 1
  type: 'awbotdsh-direct'
  host: { id: string; name: string; endpoint: string[] }
  code: string
  /** 同一份配对顺带的中继配对文本：直连不可达时手机直接用它走远程配对。 */
  relay?: { text: string; expiresAt?: string }
}

/** 一台已配对手机。 */
export interface DirectPeer {
  id: string
  name: string
  platform: string
  /** 手机自报的稳定机器码（同一台手机不变）；旧版手机为空串。 */
  deviceCode: string
  /** 手机上报的客户端版本与能力，配对时交换，供主机侧展示/兼容判断。 */
  clientVersion: string
  capabilities: string[]
  /** 手机 X25519 公钥（base64 raw 32B）。 */
  publicKey: string
  /** 设备令牌的 sha256（hex）；令牌本身不落盘。 */
  tokenHash: string
  pairedAt: string
  lastSeenAt: string
  /** 主机待发给手机的消息。 */
  outbox: DirectMessage[]
  /** 手机发来的消息（保留最近若干条）。 */
  inbox: DirectMessage[]
  /** 手机投来的 WebRTC 信令（待主机消费）。 */
  signalsIn: DirectSignal[]
  /** 主机待发给手机的 WebRTC 信令。 */
  signalsOut: DirectSignal[]
}

/** 一条直连消息。 */
export interface DirectMessage {
  id: string
  at: string
  text: string
}

/** WebRTC 协商信令：SDP 或 ICE 候选，经已配对的加密通道中转。 */
export interface DirectSignal {
  id: string
  at: string
  kind: 'offer' | 'answer' | 'ice'
  body: string
}

interface Identity {
  publicKey: string
  privateKeyPem: string
}

/** 状态目录：配对身份与设备台账都落在 `$DSH_HOME/awbotdsh-link`。 */
function linkDir(): string {
  return statePath('awbotdsh-link')
}

function identityFile(): string {
  return statePath('awbotdsh-link', 'direct-identity.json')
}

function peersFile(): string {
  return statePath('awbotdsh-link', 'direct-peers.json')
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

/** 生成 XXXX-XXXX 配对码。 */
export function makeDirectCode(random: (bytes: number) => Buffer = randomBytes): string {
  const bytes = random(8)
  let out = ''
  for (let i = 0; i < 8; i += 1) {
    if (i === 4) out += '-'
    out += CODE_ALPHABET[(bytes[i] ?? 0) % CODE_ALPHABET.length] ?? 'A'
  }
  return out
}

/** 规范化手输码：大写、只留字母数字，再按 4-4 分组。 */
export function normalizeDirectCode(raw: unknown): string {
  const compact = textOf(raw).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
  return compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : compact
}

/** 虚拟网卡名：VMware、VirtualBox、Hyper-V/WSL 等地址手机到不了，进二维码只会拖慢配对。 */
const VIRTUAL_INTERFACE = /vmware|virtualbox|hyper-?v|vethernet|\bwsl\b|docker|tailscale|zerotier/i
/** 同上：VPN 与隧道类虚拟网卡。 */
const VIRTUAL_INTERFACE_TUNNEL = /hamachi|npcap|loopback|bluetooth|\bvpn\b|tap-|tun\d/i

/** 该网卡名是否属于手机不可达的虚拟或隧道接口。 */
function isVirtualInterface(name: string): boolean {
  return VIRTUAL_INTERFACE.test(name) || VIRTUAL_INTERFACE_TUNNEL.test(name)
}

/** 私网段排序：192.168 优先，其次 10/8、172.16/12，最后其它。 */
function lanRank(address: string): number {
  if (address.startsWith('192.168.')) return 0
  if (address.startsWith('10.')) return 1
  const [first, second] = address.split('.').map(Number)
  if (first === 172 && second !== undefined && second >= 16 && second <= 31) return 2
  return 3
}

/** 当前设备可被手机访问的 IPv4 内网地址：排除虚拟网卡，真实网卡全被识别为虚拟时退回全部。 */
export function lanAddresses(): string[] {
  const candidates: Array<{ address: string; virtual: boolean }> = []
  for (const [name, rows] of Object.entries(networkInterfaces())) {
    for (const row of rows ?? []) {
      // 169.254/16 是链路本地地址：手机永远连不上，进二维码只会拖慢配对。
      if (row.family !== 'IPv4' || row.internal || row.address.startsWith('169.254.')) continue
      candidates.push({ address: row.address, virtual: isVirtualInterface(name) })
    }
  }
  const real = candidates.filter(candidate => !candidate.virtual)
  const pool = real.length ? real : candidates
  return [...new Set(pool.map(candidate => candidate.address))].sort((left, right) => lanRank(left) - lanRank(right))
}

/** 由配对载荷解析出可直接尝试的地址（同网段在前，对外地址在后）。 */
export function endpointsOf(payload: DirectPairPayload): string[] {
  return payload.host.endpoint
}

function messageOf(raw: unknown): DirectMessage | null {
  const row = recordOf(raw)
  const id = textOf(row.id)
  const text = typeof row.text === 'string' ? row.text : ''
  if (!id || !text) return null
  return { id, at: textOf(row.at) || new Date().toISOString(), text }
}

function signalOf(raw: unknown): DirectSignal | null {
  const row = recordOf(raw)
  const id = textOf(row.id)
  const kind = row.kind
  const body = typeof row.body === 'string' ? row.body : ''
  if (!id || !body || (kind !== 'offer' && kind !== 'answer' && kind !== 'ice')) return null
  return { id, at: textOf(row.at) || new Date().toISOString(), kind, body }
}

function peerOf(raw: unknown): DirectPeer | null {
  const row = recordOf(raw)
  const id = textOf(row.id)
  const publicKey = textOf(row.publicKey)
  const tokenHash = textOf(row.tokenHash)
  if (!id || !publicKey || !tokenHash) return null
  const list = (value: unknown): DirectMessage[] =>
    (Array.isArray(value) ? value.map(messageOf).filter((item): item is DirectMessage => item !== null) : []).slice(-MESSAGE_LIMIT)
  const signals = (value: unknown): DirectSignal[] =>
    (Array.isArray(value) ? value.map(signalOf).filter((item): item is DirectSignal => item !== null) : []).slice(-SIGNAL_LIMIT)
  return {
    id,
    name: textOf(row.name) || 'AWBot 手机',
    platform: textOf(row.platform),
    deviceCode: textOf(row.deviceCode),
    clientVersion: textOf(row.clientVersion),
    capabilities: Array.isArray(row.capabilities) ? row.capabilities.map(textOf).filter(Boolean) : [],
    publicKey,
    tokenHash,
    pairedAt: textOf(row.pairedAt),
    lastSeenAt: textOf(row.lastSeenAt),
    outbox: list(row.outbox),
    inbox: list(row.inbox),
    signalsIn: signals(row.signalsIn),
    signalsOut: signals(row.signalsOut),
  }
}

/** AES-256-GCM 帧：nonce 12B + tag 16B 与密文分开传。 */
interface Frame {
  n: string
  c: string
  t: string
}

function sessionKey(shared: Buffer, hostId: string, peerId: string): Buffer {
  const salt = Buffer.from(`${hostId}|${peerId}`, 'utf8')
  return Buffer.from(hkdfSync('sha256', shared, salt, Buffer.from('awbotdsh-direct-v1', 'utf8'), 32))
}

function seal(key: Buffer, plaintext: string): Frame {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from('awbotdsh-direct-v1', 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return { n: nonce.toString('base64'), c: ciphertext.toString('base64'), t: cipher.getAuthTag().toString('base64') }
}

function open(key: Buffer, frame: Frame): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(frame.n, 'base64'))
  decipher.setAAD(Buffer.from('awbotdsh-direct-v1', 'utf8'))
  decipher.setAuthTag(Buffer.from(frame.t, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(frame.c, 'base64')), decipher.final()]).toString('utf8')
}

function frameOf(raw: unknown): Frame {
  const row = recordOf(raw)
  return { n: textOf(row.n), c: textOf(row.c), t: textOf(row.t) }
}

function isFrame(frame: Frame): boolean {
  return frame.n !== '' && frame.c !== '' && frame.t !== ''
}

/** 配对码只保存哈希并与输入做定时安全比较，避免日志/内存泄漏明文。 */
function codeMatches(expected: string, given: string): boolean {
  const a = Buffer.from(sha256Hex(expected), 'hex')
  const b = Buffer.from(sha256Hex(given), 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

/** 设备台账的一行（脱敏：不含公钥与令牌哈希）。 */
export interface DirectPeerView {
  id: string
  name: string
  platform: string
  deviceCode: string
  clientVersion: string
  capabilities: string[]
  pairedAt: string
  lastSeenAt: string
  online: boolean
  outbox: number
  inbox: number
}

/** D2 待确认的主机绑定票据（只在内存，不落盘；bindCode 仅在接受确认时交给绑定流程）。 */
export interface DirectPendingClaim {
  id: string
  site: string
  bindCode: string
  at: string
}

/** D1 平台代注票据：站点、一次性 claim 码与过期时间，随配对应答带回手机。 */
export interface DirectPlatformOffer {
  site: string
  claimCode: string
  expiresAt: string
}

/** 下发给手机的模型授权：字段与平台心跳写入的 `model.json` 一致。 */
/** 直连下发的本机设置：只同步 AIPDD Key；模型与执行由手机自己决定。 */
export interface DirectSettings {
  aipddApiKey?: string
}

/** 手机经直连下发的一条指令。 */
export interface DirectCommandRequest {
  /** 来源手机 peerId。 */
  peerId: string
  /** 来源端生成的指令编号，同时是幂等键。 */
  commandId: string
  /** 用户原文。 */
  text: string
  /** 目标工作区编号；只能命中本机工作区登记表。 */
  workspaceId?: string
}

/** 指令受理结果：任务板编号与（创建会话后才有）会话编号。 */
export interface DirectCommandAccepted {
  taskId: string
  sessionId?: string
}

/** 手机轮询看到的执行状态。 */
export interface DirectCommandView {
  status: string
  progress: string
  result?: string
  taskId: string
  sessionId?: string
}

export interface DirectLinkOptions {
  /** 主机展示名，默认本机 hostname。 */
  name?: () => string
  /** 对外可达地址（如已配置的 advertiseEndpoint），没有就只用内网地址。 */
  publicEndpoint?: () => string
  /** WebRTC 工厂；没有时只用 HTTP 加密帧通道。 */
  rtc?: () => Promise<RtcPeerConnectionFactory | undefined>
  /** STUN / TURN 服务器；默认公共 STUN，没有 TURN 时跨 NAT 可能连不上。 */
  iceServers?: RtcIceServer[]
  /**
   * 中继配对文本来源（Remote 插件的 host.pairing.start 二维码内容）。
   * 生成一次性配对码时若可用，就把它一并写进二维码：直连不可达的手机仍可凭这一个码完成中继配对。
   * 抛错或返回 null 时二维码只带直连信息。
   */
  relayPairingText?: () => Promise<{ text: string; expiresAt?: string } | null>
  /**
   * D1 回调：主机已绑平台时，替刚配对的手机向平台申领一次性「挂账号」票据，随配对应答带回。
   * 返回 null 表示不提供；抛错或超时按不提供处理，不影响配对成功。
   * @param peer - 新配对手机的身份摘要。
   * @returns 平台站点、票据码与过期时间，或 null。
   */
  platformOffer?: (peer: { peerId: string; name: string; platform: string }) => Promise<DirectPlatformOffer | null>
  /**
   * 本机设置来源（AIPDD Key 与模型授权）：已配对的手机经加密帧拉取，直连可用即可下发，
   * 不要求平台或中继在线。空字段不出现；读取失败按空设置处理并记日志。
   */
  readSettings?: () => Promise<DirectSettings | null>
  /**
   * 一次扫码同时建立 Remote（中继）配对：主机侧 Remote 配对会话的三个回调。
   * 手机先配对直连，再经 /direct/relay-start 取本机 Remote 配对文本、扫到的同一张码直接确认。
   */
  relayPairing?: {
    /** 当前是否可建立中继配对；随配对应答的 `relay.available` 回给手机。 */
    available: () => boolean
    /** 开一个新配对会话，返回手机相机本该扫到的文本；null 表示这次没起来。 */
    start: () => Promise<{ pairingText: string } | null>
    /** 手机把验证码交回来后提交确认；失败抛错，原因回给手机。 */
    confirm: (input: { sessionId?: string; verificationCode: string }) => Promise<void>
  }
  /**
   * 手机经直连下发指令：在本机工作区执行，受理即返回任务板编号。
   * 抛错（指令不合法、工作区未登记、Agent 服务缺失）的原因原样回给手机。
   */
  runCommand?: (request: DirectCommandRequest) => Promise<DirectCommandAccepted> | DirectCommandAccepted
  /**
   * 手机轮询指令状态：未知指令返回 null，路由据此回明确错误。
   */
  commandStatus?: (request: { peerId: string; commandId: string }) => DirectCommandView | null
  /** 手机回报电脑下发任务的进度或终态（直连兜底通道）。 */
  reportTask?: (report: PhoneTaskReport) => void
  /**
   * 手机选择下发目标用：`/direct/workspaces` 的电脑工作区列表。
   * 未提供时该路由回「本机未接入手机只读浏览」。
   */
  readWorkspaces?: () => Promise<BrowserWorkspace[]> | BrowserWorkspace[]
  /**
   * 直连隧道端口：票据铸造、隧道帧交接与一元回退。
   * 用取值函数是因为隧道装配晚于直连服务本身；返回 undefined 时隧道路由回「本机未接入」。
   */
  tunnel?: () => DirectTunnelPort | undefined
  logger?: { info: (message: string) => void; warn: (message: string) => void }
}

/** 默认公共 STUN：够用在内网与多数家用 NAT；对称 NAT 需要 TURN。 */
const DEFAULT_STUN_URL = 'stun:stun.l.google.com:19302'

/** 默认 ICE 配置。 */
export const DEFAULT_ICE_SERVERS: RtcIceServer[] = [{ urls: DEFAULT_STUN_URL }]

/**
 * 从环境变量读 ICE 服务器：`AWBOTDSH_STUN_URLS`（逗号分隔，默认公共 STUN），
 * 以及可选的 `AWBOTDSH_TURN_URLS` / `AWBOTDSH_TURN_USERNAME` / `AWBOTDSH_TURN_CREDENTIAL`。
 * @param env - 环境变量来源，默认 `process.env`。
 * @returns 可直接交给 WebRTC 的服务器列表。
 */
export function iceServersFromEnv(env: NodeJS.ProcessEnv = process.env): RtcIceServer[] {
  const list = (value: string | undefined): string[] => textOf(value).split(',').map(url => url.trim()).filter(Boolean)
  const servers: RtcIceServer[] = []
  const stun = list(env.AWBOTDSH_STUN_URLS)
  servers.push({ urls: stun.length ? stun : DEFAULT_STUN_URL })
  const turn = list(env.AWBOTDSH_TURN_URLS)
  if (turn.length) {
    const username = textOf(env.AWBOTDSH_TURN_USERNAME)
    const credential = textOf(env.AWBOTDSH_TURN_CREDENTIAL)
    servers.push({ urls: turn, ...(username ? { username } : {}), ...(credential ? { credential } : {}) })
  }
  return servers
}

/**
 * 直连服务：配对、加密消息与设备台账。
 * 生命周期由 apply 的 ctx.effect 管理；stop() 关闭监听。
 */
export class DirectLink {
  private identity: Identity | null = null
  private hostId = ''
  private peers = new Map<string, DirectPeer>()
  private server: Server | null = null
  private port = 0
  private pendingCode = ''
  private codeAt = 0
  /** 每来源（IP）的配对失败计数：达到上限即作废当前码；条目有 TTL、总量封顶，成功或换码后删除。 */
  private readonly pairFailures = new Map<string, { count: number; at: number }>()
  /** 每台设备的 WebRTC 会话：DataChannel 打开后消息优先走它。 */
  private readonly rtc = new Map<string, { transport: RtcDataChannelTransport; pump: ReturnType<typeof setInterval>; ready: boolean }>()
  /** 每台设备的 DataChannel 入站监听方。 */
  private readonly rtcListeners = new Map<string, Set<(text: string) => void>>()
  /** D2 待确认的主机绑定票据：每台手机一张，新票据替换旧票据，只存内存。 */
  private readonly claims = new Map<string, DirectPendingClaim>()

  constructor(private readonly options: DirectLinkOptions = {}) {}

  get id(): string {
    return this.hostId
  }

  get listening(): boolean {
    return this.server !== null
  }

  get address(): string {
    return this.port ? `http://${lanAddresses()[0] ?? '127.0.0.1'}:${String(this.port)}` : ''
  }

  /** 读身份与设备台账，启动 HTTP 监听。重复调用无副作用。 */
  async start(): Promise<void> {
    if (this.server) return
    this.identity = await this.loadIdentity()
    this.hostId = createHash('sha256').update(Buffer.from(this.identity.publicKey, 'base64')).digest('hex').slice(0, 20)
    await this.loadPeers()
    const server = createServer((req, res) => { void this.handle(req, res) })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen({ host: '0.0.0.0', port: DIRECT_DEFAULT_PORT }, () => {
        server.off('error', reject)
        resolve()
      })
    }).catch(async () => {
      // 固定端口被占用：退回系统分配的端口，二维码里写实际端口。
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen({ host: '0.0.0.0', port: 0 }, () => {
          server.off('error', reject)
          resolve()
        })
      })
    })
    const address = server.address()
    this.port = typeof address === 'object' && address ? address.port : 0
    this.server = server
    this.options.logger?.info(`手机直连已监听 0.0.0.0:${String(this.port)}`)
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.port = 0
    // 每台手机的会话、监听与待确认票据都只在内存：停用后不再泵信令，也不留残票。
    for (const peerId of [...this.rtc.keys()]) this.stopRtc(peerId)
    for (const peerId of [...this.peers.keys()]) this.options.tunnel?.()?.drop(peerId)
    this.rtcListeners.clear()
    this.claims.clear()
    this.pairFailures.clear()
    if (server) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    // Let a queued ledger write finish before the owner clears the test home.
    await this.saving.catch(() => undefined)
  }

  /** 生成（或复用未过期的）配对码与二维码载荷。 */
  async code(): Promise<{ code: string; expiresAt: string; payload: DirectPairPayload; image: string }> {
    if (!this.identity) await this.start()
    if (!this.pendingCode || Date.now() - this.codeAt > DIRECT_CODE_TTL_MS) {
      this.pendingCode = makeDirectCode()
      this.codeAt = Date.now()
      // 新码即解锁：上一轮的失败计数作废，不再牵连新码。
      this.pairFailures.clear()
    }
    const payload = this.pairPayload(this.pendingCode)
    const relay = await this.relayPayloadText()
    if (relay) payload.relay = relay
    this.options.logger?.info(`手机配对码已生成：地址 ${String(payload.host.endpoint.length)} 个${relay ? '，含中继配对文本' : '，未含中继配对文本（远程服务不可用或未登录平台）'}`)
    const image = await QRCode.toDataURL(JSON.stringify(payload), { width: 320, margin: 1 })
    return { code: this.pendingCode, expiresAt: new Date(this.codeAt + DIRECT_CODE_TTL_MS).toISOString(), payload, image }
  }

  /** 中继配对文本：3 秒超时、失败静默，二维码始终可出。 */
  private async relayPayloadText(): Promise<{ text: string; expiresAt?: string } | null> {
    const provider = this.options.relayPairingText
    if (!provider) return null
    try {
      const value = await Promise.race([
        provider(),
        new Promise<null>((resolve) => { setTimeout(() => { resolve(null) }, 3_000) }),
      ])
      if (!value || !value.text.trim()) return null
      return { text: value.text.slice(0, 8 * 1024), ...(value.expiresAt ? { expiresAt: value.expiresAt } : {}) }
    } catch {
      return null
    }
  }

  /** 二维码/手输码共用的载荷：内网地址在前，对外地址在后。 */
  pairPayload(code: string): DirectPairPayload {
    const endpoints = lanAddresses().map(address => `http://${address}:${String(this.port)}`)
    const publicEndpoint = this.options.publicEndpoint?.().trim().replace(/\/+$/, '')
    if (publicEndpoint) endpoints.push(publicEndpoint)
    if (!endpoints.length) endpoints.push(`http://127.0.0.1:${String(this.port)}`)
    return {
      v: 1,
      type: 'awbotdsh-direct',
      host: { id: this.hostId, name: this.options.name?.() ?? hostname(), endpoint: endpoints },
      code,
    }
  }

  list(): DirectPeerView[] {
    const now = Date.now()
    return [...this.peers.values()].map(peer => ({
      id: peer.id,
      name: peer.name,
      platform: peer.platform,
      deviceCode: peer.deviceCode,
      clientVersion: peer.clientVersion,
      capabilities: [...peer.capabilities],
      pairedAt: peer.pairedAt,
      lastSeenAt: peer.lastSeenAt,
      online: peer.lastSeenAt !== '' && now - Date.parse(peer.lastSeenAt) < 60_000,
      outbox: peer.outbox.length,
      inbox: peer.inbox.length,
    }))
  }

  /** 主机发给手机的消息进入其待发队列。 */
  enqueue(peerId: string, text: string): DirectMessage {
    const peer = this.peers.get(peerId)
    if (!peer) throw new Error('手机未配对或已解除')
    const content = text.trim()
    if (!content) throw new Error('消息不能为空')
    const message: DirectMessage = { id: randomBytes(8).toString('hex'), at: new Date().toISOString(), text: content }
    peer.outbox = [...peer.outbox, message].slice(-MESSAGE_LIMIT)
    void this.savePeers().catch((error: unknown) => {
      this.options.logger?.warn(`手机直连台账写入失败：${error instanceof Error ? error.message : String(error)}`)
    })
    return message
  }

  /** 手机最近发来的消息。 */
  messages(peerId: string): DirectMessage[] {
    return [...(this.peers.get(peerId)?.inbox ?? [])]
  }

  /**
   * 手机拉取待发消息：只读，不清空——事件推送失败时靠它补齐，确认收到才由 `ackOutbox` 清。
   * @param peerId - 已配对设备。
   * @param limit - 最多返回多少条（最近的优先），默认 `DIRECT_OUTBOX_PULL`，上限为队列保留条数。
   * @returns 最近若干条待发消息。
   */
  pullOutbox(peerId: string, limit: number = DIRECT_OUTBOX_PULL): DirectMessage[] {
    const peer = this.peers.get(peerId)
    if (!peer) throw new Error('手机未配对或已解除')
    const size = Math.min(Math.max(1, Math.trunc(limit) || DIRECT_OUTBOX_PULL), MESSAGE_LIMIT)
    peer.lastSeenAt = new Date().toISOString()
    void this.savePeers().catch((error: unknown) => {
      this.options.logger?.warn(`手机直连台账写入失败：${error instanceof Error ? error.message : String(error)}`)
    })
    return peer.outbox.slice(-size).map(message => ({ ...message }))
  }

  /**
   * 手机确认已收到：只有确认过的消息才从 outbox 清掉。
   * @param peerId - 已配对设备。
   * @param ids - 已收到的消息编号；不认识或已清掉的不计入。
   * @returns 实际清掉的条数。
   */
  ackOutbox(peerId: string, ids: string[]): number {
    const peer = this.peers.get(peerId)
    if (!peer) throw new Error('手机未配对或已解除')
    const wanted = new Set(ids.map(id => id.trim()).filter(Boolean))
    if (!wanted.size) return 0
    const before = peer.outbox.length
    peer.outbox = peer.outbox.filter(message => !wanted.has(message.id))
    const acked = before - peer.outbox.length
    if (acked) {
      peer.lastSeenAt = new Date().toISOString()
      void this.savePeers().catch((error: unknown) => {
        this.options.logger?.warn(`手机直连台账写入失败：${error instanceof Error ? error.message : String(error)}`)
      })
    }
    return acked
  }

  /**
   * 手机经 Remote 连接发来的消息：进的就是 `/direct/send` 那条收件箱，
   * 面板看到的仍是同一个 inbox，只是不再要求 HTTP 加密帧。
   * @param peerId - 该手机的 peerId（连接上的一方）。
   * @param text - 消息正文，只保留首尾空白之外的内容。
   * @returns 已入队的消息；手机未配对或正文为空时抛错。
   */
  acceptMessage(peerId: string, text: string): DirectMessage {
    const peer = this.peers.get(peerId)
    if (!peer) throw new Error('手机未配对或已解除')
    const content = text.trim()
    if (!content) throw new Error('消息不能为空')
    const message: DirectMessage = { id: randomBytes(8).toString('hex'), at: new Date().toISOString(), text: content }
    peer.inbox = [...peer.inbox, message].slice(-MESSAGE_LIMIT)
    peer.lastSeenAt = message.at
    void this.savePeers().catch((error: unknown) => {
      this.options.logger?.warn(`手机直连台账写入失败：${error instanceof Error ? error.message : String(error)}`)
    })
    return message
  }

  /**
   * 已配对手机主动要一张平台登录邀请：电脑后绑平台时，配对那一刻的邀请已经错过，
   * 手机按自己的节奏（未登录平台时）来问一次；电脑没绑平台就回 `{ok:true}` 不带票据。
   */
  private async platformOfferForPhone(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const peer = this.peerByToken(textOf(body.token))
    if (!peer) throw new Error('设备令牌无效，请重新配对')
    const offer = await this.offerPlatform({ peerId: peer.id, name: peer.name, platform: peer.platform })
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    return { ok: true, ...(offer ? { platformOffer: offer } : {}) }
  }

  /** 解除一台手机的直连配对，同时结束它的 WebRTC 会话与待确认票据。 */
  async revoke(peerId: string): Promise<boolean> {
    this.stopRtc(peerId)
    this.claims.delete(peerId)
    const removed = this.peers.delete(peerId)
    if (removed) await this.savePeers()
    return removed
  }

  /**
   * 手机主动解除配对：令牌自证身份后删掉自己那行，切换电脑时不让旧主机留一条「已连接」。
   * 令牌无效说明已经解除过，直接按成功回，手机侧可以放心清本地凭据。
   */
  private async unpair(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const peer = this.peerByToken(textOf(body.token))
    if (!peer) return { ok: true }
    await this.revoke(peer.id)
    this.options.logger?.info(`手机「${peer.name}」已主动解除直连`)
    return { ok: true }
  }

  /** 待确认的主机绑定票据列表（脱敏：不回绑码）；过期项在读取时清掉。 */
  listClaims(): Array<{ id: string; site: string; at: string }> {
    this.pruneClaims()
    return [...this.claims.values()].map(claim => ({ id: claim.id, site: claim.site, at: claim.at }))
  }

  /**
   * 取某台手机的完整票据，供用户确认后用绑定码兑换；过期返回 undefined。
   * @param id - 手机 peerId。
   * @returns 待确认票据，或 undefined。
   */
  claimOf(id: string): DirectPendingClaim | undefined {
    const claim = this.claims.get(id)
    if (!claim) return undefined
    if (Date.now() - Date.parse(claim.at) > CLAIM_TTL_MS) {
      this.claims.delete(id)
      return undefined
    }
    return claim
  }

  /** 移除一张待确认票据（接受兑换成功后与忽略都走这里）。 */
  dropClaim(id: string): boolean {
    return this.claims.delete(id)
  }

  private pruneClaims(): void {
    for (const [id, claim] of this.claims) {
      if (Date.now() - Date.parse(claim.at) > CLAIM_TTL_MS) this.claims.delete(id)
    }
  }

  private async loadIdentity(): Promise<Identity> {
    const row = recordOf(await readJsonFile(identityFile()))
    const publicKey = textOf(row.publicKey)
    const privateKeyPem = typeof row.privateKeyPem === 'string' ? row.privateKeyPem : ''
    if (publicKey && privateKeyPem) return { publicKey, privateKeyPem }
    // 首次运行或文件损坏：生成新身份并落盘
    const pair = generateKeyPairSync('x25519')
    const der = pair.publicKey.export({ format: 'der', type: 'spki' })
    // SPKI 末尾 32 字节即 X25519 raw 公钥
    const identity: Identity = {
      publicKey: der.subarray(der.length - 32).toString('base64'),
      privateKeyPem: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    }
    await mkdir(linkDir(), { recursive: true, mode: 0o700 })
    await writeJson0600(identityFile(), identity)
    return identity
  }

  private async loadPeers(): Promise<void> {
    const raw = recordOf(await readJsonFile(peersFile()))
    const rows: unknown[] = Array.isArray(raw.peers) ? raw.peers : []
    this.peers = new Map(rows.map(peerOf).filter((peer): peer is DirectPeer => peer !== null).map(peer => [peer.id, peer]))
  }

  private saving: Promise<void> = Promise.resolve()

  /** 串行写台账：配对、拉取与发消息可能同时触发行改，共用临时文件会互相踩掉。 */
  private savePeers(): Promise<void> {
    // Capture the paths now: a queued write must not follow a later DSH_HOME
    // switch (tests and profile reloads can change it while the write waits).
    const directory = linkDir()
    const file = peersFile()
    const run = async (): Promise<void> => {
      // 目录保持 0700：台账里有设备公钥与令牌哈希。
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await writeJson0600(file, { peers: [...this.peers.values()] })
    }
    this.saving = this.saving.then(run, run)
    return this.saving
  }

  /**
   * 读消息、查状态、回报进度这类路径的台账写入：失败只记日志，不让手机因为一次
   * 写盘失败就收不到消息。配对、撤销仍走 `savePeers()`，失败必须让调用方知道。
   */
  private async persistPeers(): Promise<void> {
    try {
      await this.savePeers()
    } catch (error) {
      this.options.logger?.warn(`手机直连台账写入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private privateKey(): KeyObject {
    if (!this.identity) throw new Error('直连身份未就绪')
    return createPrivateKey(this.identity.privateKeyPem)
  }

  private sharedKey(peerPublicKey: string): Buffer {
    const raw = Buffer.from(peerPublicKey, 'base64')
    if (raw.length !== 32) throw new Error('手机公钥格式不正确')
    const peerKey = createPublicKey({ key: Buffer.concat([SPKI_X25519_PREFIX, raw]), format: 'der', type: 'spki' })
    return diffieHellman({ privateKey: this.privateKey(), publicKey: peerKey })
  }

  private peerByToken(token: string): DirectPeer | undefined {
    const hash = sha256Hex(token)
    for (const peer of this.peers.values()) if (peer.tokenHash === hash) return peer
    return undefined
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    try {
      const url = new URL(req.url || '/', 'http://local')
      if (req.method === 'GET' && url.pathname === '/direct/info') {
        reply(200, { ok: true, host: { id: this.hostId, name: this.options.name?.() ?? hostname() } })
        return
      }
      if (req.method !== 'POST') { reply(405, { ok: false, error: '不支持的方法' }); return }
      const body = recordOf(JSON.parse((await readBody(req)) || '{}'))
      if (url.pathname === '/direct/pair') {
        const startedAt = Date.now()
        try {
          const result = await this.pair(body, req.socket.remoteAddress ?? 'unknown')
          this.options.logger?.info(`手机直连配对成功：${textOf(body.name) || 'AWBot 手机'} peer=${textOf(result.peerId)} ${Date.now() - startedAt}ms`)
          reply(200, result)
        } catch (error) {
          this.options.logger?.warn(`手机直连配对失败：${error instanceof Error ? error.message : String(error)} ${Date.now() - startedAt}ms`)
          throw error
        }
      }
      else if (url.pathname === '/direct/inbox') reply(200, await this.inbox(body))
      else if (url.pathname === '/direct/unpair') reply(200, await this.unpair(body))
      else if (url.pathname === '/direct/platform-offer') reply(200, await this.platformOfferForPhone(body))
      else if (url.pathname === '/direct/settings') reply(200, await this.settings(body))
      else if (url.pathname === '/direct/send') reply(200, await this.receive(body))
      else if (url.pathname === '/direct/host-claim') reply(200, await this.hostClaim(body))
      else if (url.pathname === '/direct/relay-start') reply(200, await this.relayStart(body))
      else if (url.pathname === '/direct/relay-confirm') reply(200, await this.relayConfirm(body))
      else if (url.pathname === '/direct/signal') reply(200, await this.signal(body))
      else if (url.pathname === '/direct/command') reply(200, await this.acceptCommand(body))
      else if (url.pathname === '/direct/command-status') reply(200, await this.commandStatus(body))
      else if (url.pathname === '/direct/report') reply(200, await this.receiveReport(body))
      else if (url.pathname === '/direct/workspaces') reply(200, await this.workspaces(body))
      else if (url.pathname === '/direct/tunnel/ticket') reply(200, await this.tunnelTicket(body))
      else if (url.pathname === '/direct/tunnel/req') reply(200, await this.tunnelRequest(body))

      else reply(404, { ok: false, error: '接口不存在' })
    } catch (error) {
      reply(400, { ok: false, error: error instanceof Error ? error.message : '请求失败' })
    }
  }

  /**
   * 记一次配对失败：按来源累加，达到上限即作废当前待用码并清空计数。
   * 条目带 TTL、总量封顶（先清过期，再淘汰最旧），避免来源无限增长撑爆内存。
   * @returns 本次失败是否触发了作废。
   */
  private notePairFailure(source: string): boolean {
    const now = Date.now()
    for (const [key, entry] of this.pairFailures) {
      if (now - entry.at > PAIR_FAILURE_TTL_MS) this.pairFailures.delete(key)
    }
    const previous = this.pairFailures.get(source)
    const count = (previous?.count ?? 0) + 1
    if (this.pairFailures.size >= PAIR_FAILURE_SOURCES_MAX && !this.pairFailures.has(source)) {
      // 先淘汰最旧的来源：新来源总能被记录，内存有界。
      const oldest = this.pairFailures.keys().next().value
      if (oldest !== undefined) this.pairFailures.delete(oldest)
    }
    // 重新插入让条目按最近一次失败排序（Map 保持插入顺序）。
    this.pairFailures.delete(source)
    this.pairFailures.set(source, { count, at: now })
    if (count < DIRECT_PAIR_MAX_FAILURES) return false
    this.pendingCode = ''
    this.codeAt = 0
    this.pairFailures.clear()
    return true
  }

  /** 配对：一次性码 + 手机公钥 → 设备令牌（明文只返回这一次）。 */
  private async pair(body: Record<string, unknown>, source: string): Promise<Record<string, unknown>> {
    const code = normalizeDirectCode(body.code)
    const expired = this.pendingCode !== '' && Date.now() - this.codeAt > DIRECT_CODE_TTL_MS
    if (!this.pendingCode || expired || !codeMatches(this.pendingCode, code)) {
      // 失败原因不外泄、日志也不区分：同一来源连续失败到上限即作废当前码。
      const voided = this.notePairFailure(source)
      this.options.logger?.warn(`手机直连配对被拒${voided ? '：失败次数过多，当前配对码已作废' : ''}，请重新生成配对码`)
      throw new Error(PAIR_REJECTED)
    }
    // 成功即清空计数：一码一机，码马上作废。
    this.pairFailures.clear()
    const publicKey = textOf(body.publicKey)
    const shared = this.sharedKey(publicKey)
    const peerId = createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 20)
    const token = randomBytes(32).toString('hex')
    const now = new Date().toISOString()
    const peerName = textOf(body.name) || 'AWBot 手机'
    const peerPlatform = textOf(body.platform)
    const deviceCode = textOf(body.deviceCode).slice(0, 32)
    const clientVersion = textOf(body.clientVersion).slice(0, 64)
    const capabilities = Array.isArray(body.capabilities)
      ? body.capabilities.map(textOf).filter(Boolean).slice(0, 32)
      : []
    this.peers.set(peerId, {
      id: peerId,
      name: peerName,
      platform: peerPlatform,
      deviceCode,
      clientVersion,
      capabilities,
      publicKey,
      tokenHash: sha256Hex(token),
      pairedAt: now,
      lastSeenAt: now,
      outbox: [],
      inbox: [],
      signalsIn: [],
      signalsOut: [],
    })
    // 一码一机：配对成功后立即作废
    this.pendingCode = ''
    this.codeAt = 0
    await this.savePeers()
    // 远程主机信息随握手交换：手机据此把本机加进远程主机并准备直连隧道。
    const remoteHost = {
      v: 1,
      id: this.hostId,
      name: this.options.name?.() ?? hostname(),
      platform: process.platform,
      version: process.env.DSH_APP_VERSION || '',
      capabilities: ['command', 'settings', 'workspace', 'tunnel'],
      endpoints: this.pairPayload(code).host.endpoint,
    }
    // 配对成功即建立 WebRTC 会话；失败只记录，不影响配对应答。
    void this.startRtc(peerId).catch((error: unknown) => {
      this.options.logger?.warn(`WebRTC 会话未建立，继续用 HTTP 通道：${error instanceof Error ? error.message : String(error)}`)
    })
    const key = sessionKey(shared, this.hostId, peerId)
    const reply: Record<string, unknown> = {
      ok: true,
      peerId,
      hostId: this.hostId,
      hostName: this.options.name?.() ?? hostname(),
      hostPublicKey: this.identity?.publicKey ?? '',
      token,
      remoteHost,
      sealed: seal(key, JSON.stringify({ token, remoteHost })),
    }
    // 中继配对是否可用：手机据此决定这次扫码要不要顺带建立 Remote 配对。
    reply.relay = { available: this.relayAvailable() }
    // D1：主机已绑平台时替手机申领挂账号票据；拿不到就不带该字段，配对照常成功。
    const offer = await this.offerPlatform({ peerId, name: peerName, platform: peerPlatform })
    if (offer) reply.platformOffer = offer
    return reply
  }

  /** 等平台代注票据最多 PLATFORM_OFFER_TIMEOUT_MS；超时、抛错都按「不提供」。 */
  private async offerPlatform(peer: { peerId: string; name: string; platform: string }): Promise<DirectPlatformOffer | null> {
    const offer = this.options.platformOffer
    if (!offer) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        offer(peer),
        new Promise<null>((resolve) => { timer = setTimeout(() => { resolve(null) }, PLATFORM_OFFER_TIMEOUT_MS) }),
      ])
    } catch (error) {
      this.options.logger?.warn(`平台代注票据获取失败，跳过：${error instanceof Error ? error.message : String(error)}`)
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /** 手机经直连拉取本机设置（AIPDD Key 与模型授权），与中继连接同一条加密口径。 */
  private async settings(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const peer = this.peerByToken(textOf(body.token))
    if (!peer) throw new Error('设备令牌无效，请重新配对')
    const key = sessionKey(this.sharedKey(peer.publicKey), this.hostId, peer.id)
    let values: DirectSettings | null = null
    try {
      values = (await this.options.readSettings?.()) ?? null
    } catch (error) {
      this.options.logger?.warn(`直连下发本机配置失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const aipddApiKey = typeof values?.aipddApiKey === 'string' ? values.aipddApiKey.trim() : ''
    if (aipddApiKey) this.options.logger?.info('直连下发本机配置：AIPDD Key 已配置')
    const settings: DirectSettings = { ...(aipddApiKey ? { aipddApiKey } : {}) }
    return { ok: true, frame: seal(key, JSON.stringify(settings)) }
  }

  /** 手机拉取主机待发消息；返回加密帧。 */
  private async inbox(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const peer = this.peerByToken(textOf(body.token))
    if (!peer) throw new Error('设备令牌无效，请重新配对')
    const key = sessionKey(this.sharedKey(peer.publicKey), this.hostId, peer.id)
    const requested = frameOf(body.frame)
    if (isFrame(requested)) {
      // 手机可随拉取消歧已读：收到确认后清空已读的 outbox
      const ack = recordOf(JSON.parse(open(key, requested)))
      const ids = Array.isArray(ack.ids) ? ack.ids.map(id => textOf(id)).filter(Boolean) : []
      if (ids.length) peer.outbox = peer.outbox.filter(message => !ids.includes(message.id))
    }
    peer.lastSeenAt = new Date().toISOString()
    const items = peer.outbox.map(message => ({ id: message.id, at: message.at, text: message.text }))
    await this.persistPeers()
    return { ok: true, frame: seal(key, JSON.stringify({ messages: items })) }
  }

  /** 手机发来消息：解密后进入该设备的收件箱。 */
  private async receive(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const peer = this.peerByToken(textOf(body.token))
    if (!peer) throw new Error('设备令牌无效，请重新配对')
    const key = sessionKey(this.sharedKey(peer.publicKey), this.hostId, peer.id)
    const frame = frameOf(body.frame)
    if (!isFrame(frame)) throw new Error('消息帧不完整')
    const parsed = recordOf(JSON.parse(open(key, frame)))
    const text = typeof parsed.text === 'string' ? parsed.text : ''
    if (!text.trim()) throw new Error('消息不能为空')
    peer.inbox = [...peer.inbox, { id: randomBytes(8).toString('hex'), at: new Date().toISOString(), text }].slice(-MESSAGE_LIMIT)
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    return { ok: true }
  }

  /**
   * D2：手机递交主机绑定票据。鉴权与封套同 /direct/send：设备令牌 + AES-GCM 帧，
   * 明文 `{kind:'host-claim', body: JSON.stringify({site, bindCode})}`。
   * 票据只挂进内存待确认列表（每台手机一张，替换旧值），不自动兑换。
   */
  private async hostClaim(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const peer = this.peerByToken(textOf(body.token))
    if (!peer) throw new Error('设备令牌无效，请重新配对')
    const key = sessionKey(this.sharedKey(peer.publicKey), this.hostId, peer.id)
    const frame = frameOf(body.frame)
    if (!isFrame(frame)) throw new Error('消息帧不完整')
    const parsed = recordOf(JSON.parse(open(key, frame)))
    if (textOf(parsed.kind) !== 'host-claim') throw new Error('不是主机绑定票据帧')
    const inner = recordOf(JSON.parse(textOf(parsed.body) || '{}'))
    const site = textOf(inner.site)
    if (!/^https?:\/\//i.test(site)) throw new Error('票据里的平台地址无效')
    const bindCode = textOf(inner.bindCode)
    if (!BIND_CODE_PATTERN.test(bindCode)) throw new Error('票据里的绑定码格式不正确')
    this.claims.set(peer.id, { id: peer.id, site, bindCode, at: new Date().toISOString() })
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    return { ok: true }
  }

  /**
   * 已配对设备的加密请求体：令牌 → 会话密钥 → 帧明文。
   * @param body - 请求体，含 `token` 与 `frame`。
   * @returns 该设备、会话密钥与解出的明文记录。
   */
  private sealedRequest(body: Record<string, unknown>): { peer: DirectPeer; key: Buffer; plaintext: Record<string, unknown> } {
    const peer = this.peerByToken(textOf(body.token))
    if (!peer) throw new Error('设备令牌无效，请重新配对')
    const key = sessionKey(this.sharedKey(peer.publicKey), this.hostId, peer.id)
    const frame = frameOf(body.frame)
    if (!isFrame(frame)) throw new Error('消息帧不完整')
    return { peer, key, plaintext: recordOf(JSON.parse(open(key, frame))) }
  }

  /** 中继配对是否可用：回调本身抛错也按不可用处理，不影响直连配对成功。 */
  private relayAvailable(): boolean {
    try {
      return this.options.relayPairing?.available() === true
    } catch (error) {
      this.options.logger?.warn(`中继配对状态读取失败，按不可用处理：${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  /**
   * 手机开始 Remote 中继配对：鉴权与封套同 /direct/send（设备令牌 + AES-GCM 帧），
   * 明文为 `{}`，回包帧是 `{pairingText}`——原本要在手机上另外扫一次的 Remote 配对文本。
   * 未提供回调、会话没起来或抛错时回 `{ok:false, error:'远程服务不可用'}`，直连照常可用。
   */
  private async relayStart(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { peer, key } = this.sealedRequest(body)
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    const relay = this.options.relayPairing
    if (relay === undefined || !this.relayAvailable()) return { ok: false, error: RELAY_UNAVAILABLE }
    let started: { pairingText: string } | null
    try {
      started = await relay.start()
    } catch (error) {
      this.options.logger?.warn(`Remote 配对会话未起来：${error instanceof Error ? error.message : String(error)}`)
      return { ok: false, error: RELAY_UNAVAILABLE }
    }
    const pairingText = textOf(started?.pairingText).slice(0, RELAY_PAIRING_TEXT_MAX)
    if (!pairingText) return { ok: false, error: RELAY_UNAVAILABLE }
    return { ok: true, frame: seal(key, JSON.stringify({ pairingText })) }
  }

  /**
   * 手机回传 Remote 配对验证码：明文 `{verificationCode, sessionId?}`，格式不合就拒。
   * 确认结果回 `{ok}`；失败把抛错的原因截断回给手机，用户照着改。
   */
  private async relayConfirm(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { peer, plaintext } = this.sealedRequest(body)
    const verificationCode = textOf(plaintext.verificationCode)
    if (!VERIFICATION_CODE_PATTERN.test(verificationCode)) throw new Error('验证码格式不正确，请核对手机上显示的数字码')
    const sessionId = textOf(plaintext.sessionId)
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    const relay = this.options.relayPairing
    if (relay === undefined || !this.relayAvailable()) return { ok: false, error: RELAY_UNAVAILABLE }
    try {
      await relay.confirm({ ...(sessionId ? { sessionId } : {}), verificationCode })
      return { ok: true }
    } catch (error) {
      const reason = textOf(error instanceof Error ? error.message : String(error)).slice(0, RELAY_ERROR_MAX)
      return { ok: false, error: reason || RELAY_UNAVAILABLE }
    }
  }

  /**
   * 手机侧信令交换：加密帧 `{kind, body}` 投递进来，回包带主机待发的信令。
   * WebRTC 的 offer/answer/ICE 就是普通负载，这条通道不需要平台。
   */
  private async signal(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const peer = this.peerByToken(textOf(body.token))
    if (!peer) throw new Error('设备令牌无效，请重新配对')
    const key = sessionKey(this.sharedKey(peer.publicKey), this.hostId, peer.id)
    const frame = frameOf(body.frame)
    if (isFrame(frame)) {
      const parsed = recordOf(JSON.parse(open(key, frame)))
      const signal = signalOf({ id: randomBytes(8).toString('hex'), at: new Date().toISOString(), kind: parsed.kind, body: parsed.body })
      if (signal) peer.signalsIn = [...peer.signalsIn, signal].slice(-SIGNAL_LIMIT)
    }
    peer.lastSeenAt = new Date().toISOString()
    const pending = peer.signalsOut.map(signal => ({ id: signal.id, at: signal.at, kind: signal.kind, body: signal.body }))
    peer.signalsOut = []
    await this.persistPeers()
    return { ok: true, frame: seal(key, JSON.stringify({ signals: pending })) }
  }

  /**
   * 手机经加密帧下发指令：明文 `{commandId, text, workspaceId?}`，回 `{ok, taskId, sessionId?}`（受理即返回）。
   * 校验与去重由执行端负责，失败原因原样回给手机。
   */
  private async acceptCommand(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { peer, plaintext } = this.sealedRequest(body)
    const runCommand = this.options.runCommand
    if (!runCommand) throw new Error('本机未接入手机指令执行')
    const workspaceId = textOf(plaintext.workspaceId)
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    const accepted = await runCommand({
      peerId: peer.id,
      commandId: textOf(plaintext.commandId),
      text: typeof plaintext.text === 'string' ? plaintext.text : '',
      ...(workspaceId ? { workspaceId } : {}),
    })
    this.options.logger?.info(`手机直连指令已受理：${textOf(plaintext.commandId)} 任务 ${accepted.taskId}`)
    return { ok: true, taskId: accepted.taskId, ...(accepted.sessionId ? { sessionId: accepted.sessionId } : {}) }
  }

  /**
   * 手机轮询指令状态：明文 `{commandId}`，回包帧是 `{status, progress, result?, taskId, sessionId?}`。
   * 未知编号回 `{ok:false, error}`，让手机知道这条指令不在本机。
   */
  private async commandStatus(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { peer, key, plaintext } = this.sealedRequest(body)
    const commandId = textOf(plaintext.commandId)
    if (!commandId) throw new Error('缺少指令编号')
    const readStatus = this.options.commandStatus
    if (!readStatus) throw new Error('本机未接入手机指令执行')
    const view = readStatus({ peerId: peer.id, commandId })
    if (!view) throw new Error(`指令不存在或已过期：${commandId.slice(0, 64)}`)
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    const payload = {
      status: view.status,
      progress: view.progress,
      ...(view.result !== undefined ? { result: view.result } : {}),
      taskId: view.taskId,
      ...(view.sessionId ? { sessionId: view.sessionId } : {}),
    }
    return { ok: true, frame: seal(key, JSON.stringify(payload)) }
  }

  /**
   * 手机回报电脑下发任务的进度或终态：明文 `{taskId, status, progress?, text?}`，回 `{ok}`。
   * 状态只接受 running / blocked / done / failed / canceled。
   */
  private async receiveReport(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { peer, plaintext } = this.sealedRequest(body)
    const reportTask = this.options.reportTask
    if (!reportTask) throw new Error('本机未接入手机任务回报')
    const taskId = textOf(plaintext.taskId)
    if (!taskId) throw new Error('缺少任务编号')
    const status = reportStatusOf(textOf(plaintext.status))
    if (!status) throw new Error('任务状态无效')
    const progress = textOf(plaintext.progress)
    const text = typeof plaintext.text === 'string' ? plaintext.text : ''
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    if (status === 'failed') this.options.logger?.warn(`手机任务执行失败（${taskId.slice(0, 40)}）：${text.slice(0, 200) || '未提供原因'}`)
    reportTask({ peerId: peer.id, taskId, status, ...(progress ? { progress } : {}), ...(text ? { text } : {}) })
    return { ok: true }
  }

  /**
   * 手机读取电脑工作区列表：请求只带令牌（不带帧），回包帧是 `{workspaces}`。
   * 只读：不推进 `lastSeenAt`，也不写设备台账。
   */
  private async workspaces(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const peer = this.peerByToken(textOf(body.token))
    if (!peer) throw new Error('设备令牌无效，请重新配对')
    const readWorkspaces = this.options.readWorkspaces
    if (!readWorkspaces) throw new Error('本机未接入手机只读浏览')
    const key = sessionKey(this.sharedKey(peer.publicKey), this.hostId, peer.id)
    return { ok: true, frame: seal(key, JSON.stringify({ workspaces: await readWorkspaces() })) }
  }

  /**
   * 手机换隧道票据：鉴权与封套同 `/direct/send`，明文 `{}`，回包帧是 `{ticket, expiresAt}`。
   * 票据只在本机内存、30 秒内单次可用，且绑定这台手机；本机没装隧道时明确拒绝。
   */
  private async tunnelTicket(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { peer, key } = this.sealedRequest(body)
    const tunnel = this.tunnelPort()
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    return { ok: true, frame: seal(key, JSON.stringify(tunnel.mint(peer.id))) }
  }

  /**
   * 加密帧回退的一元请求：明文 `{method, path, headers?, body?}`，回包帧是 `{status, headers, body, code?}`。
   * 推送仍走 RTC；这条只处理一次请求/响应。
   */
  private async tunnelRequest(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { peer, key, plaintext } = this.sealedRequest(body)
    const tunnel = this.tunnelPort()
    peer.lastSeenAt = new Date().toISOString()
    await this.persistPeers()
    const outcome: TunnelUnaryOutcome = await tunnel.request(peer.id, plaintext)
    return { ok: true, frame: seal(key, JSON.stringify(outcome)) }
  }

  /** 隧道端口：未装配时拒绝，避免手机在下发时静默失败。 */
  private tunnelPort(): DirectTunnelPort {
    const tunnel = this.options.tunnel?.()
    if (tunnel === undefined) throw new Error('本机未接入直连隧道')
    return tunnel
  }

  /** 主机投递一条信令给手机（下一个 /direct/signal 回包带出）。 */
  enqueueSignal(peerId: string, kind: unknown, payload: unknown): DirectSignal {
    const peer = this.peers.get(peerId)
    if (!peer) throw new Error('手机未配对或已解除')
    const signal = signalOf({ id: randomBytes(8).toString('hex'), at: new Date().toISOString(), kind, body: payload })
    if (!signal) throw new Error('信令只能是 offer / answer / ice，且内容不能为空')
    peer.signalsOut = [...peer.signalsOut, signal].slice(-SIGNAL_LIMIT)
    void this.savePeers().catch((error: unknown) => {
      this.options.logger?.warn(`手机直连台账写入失败：${error instanceof Error ? error.message : String(error)}`)
    })
    return signal
  }

  /** 取出并清空手机投来的信令。 */
  takeSignals(peerId: string): DirectSignal[] {
    const peer = this.peers.get(peerId)
    if (!peer) throw new Error('手机未配对或已解除')
    const taken = [...peer.signalsIn]
    peer.signalsIn = []
    void this.savePeers().catch((error: unknown) => {
      this.options.logger?.warn(`手机直连台账写入失败：${error instanceof Error ? error.message : String(error)}`)
    })
    return taken
  }

  /**
   * 为已配对设备建立 WebRTC 会话：手机是发起方（offer），主机应答。
   * 信令经 /direct/signal 中继；DataChannel 打开后 [rtcReady] 为真。
   * @param peerId - 已配对设备。
   */
  async startRtc(peerId: string): Promise<void> {
    if (this.rtc.has(peerId)) return
    const peer = this.peers.get(peerId)
    if (!peer) throw new Error('手机未配对或已解除')
    const factory = await this.options.rtc?.()
    if (!factory) throw new Error('本机 WebRTC 不可用')
    const transport = new RtcDataChannelTransport({
      role: 'responder',
      factory,
      iceServers: this.options.iceServers ?? DEFAULT_ICE_SERVERS,
      onSignal: (signal: RtcSignal) => {
        this.enqueueSignal(peerId, signal.type, JSON.stringify(signal))
      },
    })
    const entry = { transport, ready: false, pump: setInterval(() => { this.pumpRtc(peerId) }, 1000) }
    this.rtc.set(peerId, entry)
    transport.onMessage((data) => {
      const text = Buffer.from(data).toString('utf8')
      if (!text) return
      // 隧道帧与消息、信令共用一条 DataChannel：带标记的交给隧道，其余照旧进收件箱。
      if (isTunnelFrameText(text) && this.acceptTunnel(peerId, text)) return
      // 重新配对会替换台账行：入站文本进当前那一行，不写进上一轮被替换的对象。
      const current = this.peers.get(peerId)
      if (!current) return
      current.inbox = [...current.inbox, { id: randomBytes(8).toString('hex'), at: new Date().toISOString(), text }].slice(-MESSAGE_LIMIT)
      this.rtcListeners.get(peerId)?.forEach((listener) => { listener(text) })
      void this.savePeers().catch((error: unknown) => {
        this.options.logger?.warn(`手机直连台账写入失败：${error instanceof Error ? error.message : String(error)}`)
      })
    })
    void transport.connect().then(() => { entry.ready = true }).catch((error: unknown) => {
      this.options.logger?.warn(`WebRTC 未建立，继续用 HTTP 通道：${error instanceof Error ? error.message : String(error)}`)
    })
  }

  /**
   * 结束某台设备的 WebRTC 会话：停泵、放开 PeerConnection 与 DataChannel、撤掉该机的入站监听。
   * 只影响这一台的会话，其它手机的通道照常工作。
   * @param peerId - 已配对设备；没有会话时只清理残留监听。
   */
  stopRtc(peerId: string): void {
    const entry = this.rtc.get(peerId)
    if (entry) {
      clearInterval(entry.pump)
      this.rtc.delete(peerId)
      // close() 是幂等的同步收尾（释放 PeerConnection、DataChannel 与定时器），不会以拒绝结束。
      void entry.transport.close()
    }
    this.rtcListeners.delete(peerId)
    // 通道一断，这条隧道就没有回帧路径：租约、Peer 与流随之作废，等手机重新认证。
    this.options.tunnel?.()?.drop(peerId)
  }

  /** 隧道帧交给隧道端口；本机没装配时返回 false，让这条文本按普通消息处理。 */
  private acceptTunnel(peerId: string, text: string): boolean {
    const tunnel = this.options.tunnel?.()
    if (tunnel === undefined) return false
    tunnel.accept(peerId, text)
    return true
  }

  /** DataChannel 是否已打开：消息可以优先走它。 */
  rtcReady(peerId: string): boolean {
    return this.rtc.get(peerId)?.ready === true
  }

  /**
   * 某台设备的 WebRTC 会话状态：是否已打开通道，以及会话是否存在。
   * @param peerId - 已配对设备。
   * @returns `rtc` 表示会话已建立，`ready` 表示 DataChannel 已打开。
   */
  statusRtc(peerId: string): { ready: boolean; rtc: boolean } {
    return { ready: this.rtcReady(peerId), rtc: this.rtc.has(peerId) }
  }

  /** 经 DataChannel 发一条消息；通道未打开时抛错，调用方回退 HTTP。 */
  async rtcSend(peerId: string, text: string): Promise<void> {
    const entry = this.rtc.get(peerId)
    if (!entry?.ready) throw new Error('WebRTC 通道未就绪')
    await entry.transport.send(new TextEncoder().encode(text))
  }

  /** 把手机投来的信令交给会话；没有会话时静默丢弃。 */
  private pumpRtc(peerId: string): void {
    const entry = this.rtc.get(peerId)
    if (!entry) return
    let signals: DirectSignal[]
    try {
      signals = this.takeSignals(peerId)
    } catch {
      this.stopRtc(peerId)
      return
    }
    for (const signal of signals) {
      try {
        entry.transport.handleSignal(JSON.parse(signal.body) as RtcSignal)
      } catch {
        // 无法解析的信令不中断会话，等待重发。
      }
    }
  }

  /** 已打开通道上的入站文本交给监听方；返回取消监听的函数。 */
  onRtcMessage(peerId: string, listener: (text: string) => void): () => void {
    if (!this.rtc.has(peerId)) throw new Error('该设备的 WebRTC 会话未建立')
    const set = this.rtcListeners.get(peerId) ?? new Set<(text: string) => void>()
    set.add(listener)
    this.rtcListeners.set(peerId, set)
    return () => { set.delete(listener) }
  }
}

/** X25519 SPKI 固定前缀：raw 32B 公钥包回 DER。 */
const SPKI_X25519_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

async function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
      if (raw.length > MAX_BODY) { req.destroy(); reject(new Error('请求体过大')) }
    })
    req.on('end', () => { resolve(raw) })
    req.on('error', reject)
  })
}
