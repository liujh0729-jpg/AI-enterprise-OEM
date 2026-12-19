import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { peerErrorBody, peerErrorLogLine, peerErrorStatus } from '@deepseek-ai/dsh-p2p-core'
import type { DhtNode, NodeInfo } from './dht.ts'
import { isPeerId, peerIdOf } from './identity.ts'
import { endpointAllowed } from './endpoint.ts'
import { strOf } from './narrow.ts'
import type { SignedRecord } from './record-store.ts'

const MAX_BODY = 256 * 1024

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function fromOf(body: Record<string, unknown>): NodeInfo | null {
  const from = recordOf(body.from)
  const peerId = typeof from.peerId === 'string' ? from.peerId : ''
  const endpoint = typeof from.endpoint === 'string' ? from.endpoint.replace(/\/+$/, '') : ''
  const publicKey = typeof from.publicKey === 'string' ? from.publicKey : ''
  if (!isPeerId(peerId) || !publicKey) return null
  // 对端自报地址同样过 SSRF 白名单；空地址仅表示对端未知自己的对外端点。
  if (endpoint && !endpointAllowed(endpoint)) return null
  // peerId 必须由 publicKey 派生：否则可冒用他人 peerId 刷入路由表、挤掉诚实节点。
  const rawKey = Buffer.from(publicKey, 'base64')
  if (rawKey.length !== 32 || peerIdOf(rawKey) !== peerId) return null
  return { peerId, endpoint, publicKey }
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  req.setEncoding('utf8')
  let raw = ''
  for await (const chunk of req) {
    raw += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    if (Buffer.byteLength(raw) > MAX_BODY) throw new Error('请求内容超过 256KB')
  }
  try {
    return recordOf(JSON.parse(raw || '{}'))
  } catch (error) {
    // 非 JSON：交由各动作报缺字段，不泄露解析细节
    void error
    return {}
  }
}

/**
 * DHT 服务面：`/p2p/dht/{info,ping,find_node,find_value,store}`。
 * 与既有 peer 面同端口、同监听；无中心服务器，任何节点都可被任何节点查询。
 * 这里只做协议解析，信任判定全部在 DhtNode 内（验签、版本、路由）。
 */
export class DhtServer {
  private server: Server | null = null
  private port = 0

  constructor(private readonly node: DhtNode, private readonly bind: () => { host: string; port: number }) {}

  get listening(): boolean {
    return !!this.server?.listening
  }

  get listeningPort(): number {
    return this.port
  }

  /** 挂到既有 peer 监听上的处理器；由 PeerServer 统一监听时使用。 */
  async handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
    if (!pathname.startsWith('/p2p/dht/')) return false
    const action = pathname.slice('/p2p/dht/'.length)
    try {
      if (action === 'info' && req.method === 'GET') {
        sendJson(res, 200, await this.node.handleInfo())
        return true
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: '不支持的方法' })
        return true
      }
      const body = await readBody(req)
      const from = fromOf(body)
      if (!from) {
        sendJson(res, 400, { error: '缺少合法的 from（peerId/publicKey）' })
        return true
      }
      await this.node.touchOrEvict(from)
      if (action === 'ping') {
        sendJson(res, 200, await this.node.handlePing(from))
        return true
      }
      if (action === 'find_node') {
        sendJson(res, 200, { nodes: await this.node.handleFindNode(from, strOf(body.target)) })
        return true
      }
      if (action === 'find_value') {
        sendJson(res, 200, await this.node.handleFindValue(from, strOf(body.key)))
        return true
      }
      if (action === 'store') {
        const record = body.record as SignedRecord
        sendJson(res, 200, await this.node.handleStore(from, record))
        return true
      }
      sendJson(res, 404, { error: '接口不存在' })
    } catch (error) {
      // 本机日志一条；对远端只回稳定码 + 通用说明，不回异常原文
      console.warn(peerErrorLogLine('dht', error))
      const body = peerErrorBody(error)
      sendJson(res, peerErrorStatus(body.error_code), body)
    }
    return true
  }

  /** 独立监听（OEM 后端节点使用）；插件内由 PeerServer 统一监听。 */
  async start(): Promise<void> {
    if (this.server) return
    const { host, port } = this.bind()
    const server = createServer((req, res) => { void this.handle(req, res, new URL(req.url ?? '/', 'http://dht.local').pathname) })
    server.keepAliveTimeout = 10_000
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen({ host, port }, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    this.port = (server.address() as AddressInfo | null)?.port ?? port
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() =>{  resolve() })
      server.closeAllConnections()
    })
  }
}
