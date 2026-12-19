import { createSocket, type Socket } from 'node:dgram'
import { networkInterfaces } from 'node:os'
import { canonicalJson, verifyEd25519 } from './crypto.ts'
import { endpointAllowed } from './endpoint.ts'
import { isPeerId, peerIdOf, type NodeIdentity } from './identity.ts'

/** 宣告包：节点在局域网广播自己的地址与公钥，接收方验签后加入路由表。 */
export interface LanAnnouncement {
  type: 'p2p-lan-announce'
  protocol: 1
  peerId: string
  endpoint: string
  publicKey: string
  at: number
  senderId?: string
  signature?: string
}

const MAX_PACKET = 2048

/** 签名覆盖的正文：不含 senderId/signature 本身。 */
export function announceBody(announcement: Omit<LanAnnouncement, 'senderId' | 'signature'>): Record<string, unknown> {
  return {
    type: announcement.type,
    protocol: announcement.protocol,
    peerId: announcement.peerId,
    endpoint: announcement.endpoint,
    publicKey: announcement.publicKey,
    at: announcement.at,
  }
}

export function signAnnouncement(identity: NodeIdentity, endpoint: string, at = Date.now()): LanAnnouncement {
  const base: LanAnnouncement = {
    type: 'p2p-lan-announce', protocol: 1, peerId: identity.peerId, endpoint, publicKey: identity.publicKeyBase64, at,
  }
  return { ...base, senderId: identity.peerId, signature: identity.sign(canonicalJson(announceBody(base))) }
}

/**
 * 解析并验签一条宣告：类型/协议/时效/地址都要合法，且 peerId 必须等于公钥哈希。
 * 返回 null 表示不可信（宁可少发现一个节点，也不接收伪造地址）。
 */
export function parseAnnouncement(raw: Buffer | string, ttlMs: number, now = Date.now()): LanAnnouncement | null {
  let value: unknown
  try {
    value = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'))
  } catch (error) {
    // 非 JSON 广播包：丢弃
    void error
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (row.type !== 'p2p-lan-announce' || row.protocol !== 1) return null
  const peerId = typeof row.peerId === 'string' ? row.peerId : ''
  const endpoint = typeof row.endpoint === 'string' ? row.endpoint.replace(/\/+$/, '') : ''
  const publicKey = typeof row.publicKey === 'string' ? row.publicKey : ''
  const at = Number(row.at)
  const signature = typeof row.signature === 'string' ? row.signature : ''
  const senderId = typeof row.senderId === 'string' ? row.senderId : ''
  if (!isPeerId(peerId) || senderId !== peerId || !signature) return null
  if (!/^https?:\/\//i.test(endpoint)) return null
  // 地址白名单：宣告即入路由表，必须与其它入站地址同口径（拒绝链路本地/组播等）
  if (!endpointAllowed(endpoint)) return null
  if (!Number.isFinite(at) || Math.abs(now - at) > ttlMs) return null
  const rawKey = Buffer.from(publicKey, 'base64')
  if (rawKey.length !== 32 || peerIdOf(rawKey) !== peerId) return null
  const body = announceBody({ type: 'p2p-lan-announce', protocol: 1, peerId, endpoint, publicKey, at })
  if (!verifyEd25519(canonicalJson(body), signature, rawKey)) return null
  return { type: 'p2p-lan-announce', protocol: 1, peerId, endpoint, publicKey, at, senderId, signature }
}

export interface LanDiscoveryOptions {
  port: number
  endpoint: () => string
  identity: () => NodeIdentity | null
  onPeer: (peer: { id: string; endpoint: string; publicKey: string }) => void
  ttlMs: number
  announceMs: number
  logger?: { info: (message: string) => void }
}

/**
 * 局域网发现：单个 UDP socket 同时收发广播（reuseAddr），完全去中心化。
 * 收：验签通过的宣告交给 onPeer；发：周期广播本机自签宣告。
 * 同一网段内的母机与客户端插件因此无需任何域名或种子即可互相发现。
 */
export class LanDiscovery {
  private socket: Socket | null = null
  private socket6: Socket | null = null
  private announceTimer: ReturnType<typeof setInterval> | null = null
  private readonly seen = new Map<string, number>()

  constructor(private readonly options: LanDiscoveryOptions) {}

  get active(): boolean {
    return !!this.socket
  }

  async start(): Promise<boolean> {
    if (this.socket) return true
    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('error', reject)
        socket.bind({ port: this.options.port, exclusive: false }, () => {
          socket.off('error', reject)
          resolve()
        })
      })
    } catch (error) {
      // 端口被占用等：局域网发现不可用，但必须配置种子或其它节点地址
      void error
      socket.close()
      this.options.logger?.info(`局域网发现未启动（UDP ${this.options.port}）`)
      return false
    }
    socket.on('message', (message) =>{  this.receive(message) })
    socket.on('error', () => undefined)
    socket.setBroadcast(true)
    this.socket = socket
    // IPv6 组播：IPv6-only 网段没有 IPv4 广播；失败不影响 IPv4 发现。
    try {
      const socket6 = createSocket({ type: 'udp6', reuseAddr: true })
      await new Promise<void>((resolve, reject) => {
        socket6.once('error', reject)
        socket6.bind({ port: this.options.port, exclusive: false }, () => {
          socket6.off('error', reject)
          resolve()
        })
      })
      socket6.on('message', (message) =>{  this.receive(message) })
      socket6.on('error', () => undefined)
      this.socket6 = socket6
    } catch (error) {
      void error
      this.socket6?.close()
      this.socket6 = null
    }
    this.announce()
    this.announceTimer = setInterval(() =>{  this.announce() }, this.options.announceMs)
    this.announceTimer.unref()
    return true
  }

  private receive(message: Buffer): void {
    if (message.length > MAX_PACKET) return
    const announcement = parseAnnouncement(message, this.options.ttlMs)
    if (!announcement) return
    // 去重表只保留仍在时效窗内的条目，否则每个新地址都会永久占位
    const floor = announcement.at - this.options.ttlMs
    for (const [endpoint, at] of this.seen) if (at < floor) this.seen.delete(endpoint)
    const at = this.seen.get(announcement.endpoint) ?? 0
    if (at >= announcement.at) return
    this.seen.set(announcement.endpoint, announcement.at)
    this.options.onPeer({ id: announcement.peerId, endpoint: announcement.endpoint, publicKey: announcement.publicKey })
  }

  private announce(): void {
    const socket = this.socket
    const identity = this.options.identity()
    const endpoint = this.options.endpoint()
    if (!socket || !identity || !endpoint) return
    const packet = Buffer.from(JSON.stringify(signAnnouncement(identity, endpoint)))
    if (packet.length > MAX_PACKET) return
    socket.send(packet, 0, packet.length, this.options.port, '255.255.255.255', () => undefined)
    const socket6 = this.socket6
    if (!socket6) return
    // ff02::1 = 链路本地所有节点；按接口逐一发送，单个接口失败忽略。
    for (const addresses of Object.values(networkInterfaces())) {
      for (const address of addresses ?? []) {
        if (address.family !== 'IPv6' || address.internal) continue
        try {
          socket6.send(packet, 0, packet.length, this.options.port, `ff02::1%${address.address}`,
            () => undefined)
        } catch (error) {
          void error
        }
      }
    }
  }

  stop(): void {
    if (this.announceTimer) clearInterval(this.announceTimer)
    this.announceTimer = null
    this.seen.clear()
    this.socket?.close()
    this.socket = null
    this.socket6?.close()
    this.socket6 = null
  }
}
