import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import {
  peerErrorBody, peerErrorLogLine, peerErrorStatus, peerHealthBody, peerNotFoundBody,
  type PeerErrorBody,
} from '@deepseek-ai/dsh-p2p-core'
import { P2PError } from './errors.ts'
import { QUERY_LIMITS, deltaFileName, shardIdOf } from './protocol.ts'
import type { QueryRequest } from './protocol.ts'
import type { P2PDirs, P2PLicenseGate, P2PPeerSettings, P2PQueryEngine, P2PShardStore, P2PSqlState } from './ports.ts'
import { verifyToken } from './token.ts'
import type { Watermarker } from './watermark.ts'
import type { DhtServer } from './dht-server.ts'

export interface PeerServerDeps extends P2PDirs {
  state: P2PSqlState
  store: P2PShardStore
  license: P2PLicenseGate
  engine: P2PQueryEngine
  watermark: Watermarker
  settings: () => P2PPeerSettings
  originPubkey: () => string
  dht?: DhtServer
  onServed?: (queries: number, bytes: number) => void
}

const PIECE_ROUTE = /^\/p2p\/piece\/([^/]+)\/([^/]+)\/([^/]+)\/r(\d+)\/(\d+)$/
const DELTA_ROUTE = /^\/p2p\/delta\/([^/]+)\/(\d+)$/
const MAX_QUERY_BODY = 64 * 1024

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extra,
  })
  res.end(JSON.stringify(body))
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { status: 'error', error_code: code, error_message: message }, { 'x-p2p-error': code })
}

/** 错误信封：码决定状态与文案，调用方不自行拼异常原文。 */
function sendPeerError(res: ServerResponse, body: PeerErrorBody): void {
  sendError(res, peerErrorStatus(body.error_code), body.error_code, body.error_message)
}

async function readBody(req: IncomingMessage): Promise<string> {
  req.setEncoding('utf8')
  let raw = ''
  for await (const chunk of req) {
    raw += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    if (Buffer.byteLength(raw) > MAX_QUERY_BODY) throw new P2PError('P2P_QUOTA_EXCEEDED', '请求体过大')
  }
  return raw
}

function bearer(req: IncomingMessage): string {
  const header = req.headers.authorization ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header)
  return match ? (match[1] ?? '').trim() : ''
}

/** 等待响应缓冲排空；对端断开或报错时同样返回，由调用方按 destroyed 决定是否停止。 */
async function drain(res: ServerResponse): Promise<void> {
  if (res.destroyed) return
  const abort = new AbortController()
  const onClose = (): void => { abort.abort() }
  res.once('close', onClose)
  try {
    // 注册期间对端可能已经断开：再查一次，避免等一个不会再来的 drain
    if (res.destroyed) return
    await once(res, 'drain', { signal: abort.signal })
  } catch {
    // 断开/出错不再等待：循环头部与写后检查 destroyed 决定退出
  } finally {
    res.off('close', onClose)
  }
}

function parseRange(header: string | string[] | undefined, size: number): { start: number; end: number } | null {
  if (typeof header !== 'string') return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  const start = match[1] ? Number(match[1]) : 0
  const end = match[2] ? Number(match[2]) : size - 1
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) return null
  return { start, end: Math.min(size - 1, end) }
}

/**
 * peer 面监听：只认 license token，不认宿主会话。
 * 只应答自己声明持有的分片；撤销声明、被吊销或本机未履行运营义务时立即拒绝。
 */
export class PeerServer {
  private server: Server | null = null
  private port = 0
  private readonly queryTimes: number[] = []
  private activeQueries = 0

  constructor(private readonly deps: PeerServerDeps) {}

  get listening(): boolean {
    return !!this.server?.listening
  }

  get listeningPort(): number {
    return this.port
  }

  async start(): Promise<void> {
    if (this.server) return
    const settings = this.deps.settings()
    const server = createServer((req, res) => { void this.handle(req, res) })
    server.keepAliveTimeout = 10_000
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen({
        host: settings.peerBind,
        port: settings.peerPort,
        // IPv6 绑定时显式双栈：同一端口同时接受 IPv4/IPv6
        ...(settings.peerBind.includes(':') ? { ipv6Only: false } : {}),
      }, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    this.port = (server.address() as AddressInfo | null)?.port ?? settings.peerPort
    this.deps.license.setListening(true)
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.deps.license.setListening(false)
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() =>{  resolve() })
      server.closeAllConnections()
    })
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://peer.local')
      // DHT 面（发现/FIND_NODE/STORE）走独立鉴权：节点互认靠自签公钥，不靠成员令牌
      if (this.deps.dht && await this.deps.dht.handle(req, res, url.pathname)) return
      if (req.method === 'GET' && url.pathname === '/p2p/health') {
        // 公开端点：只表示进程在服务，不回 peer_id、持有分片数等身份信息
        sendJson(res, 200, peerHealthBody())
        return
      }
      const auth = this.authenticate(req, url.pathname.startsWith('/p2p/query') ? 'query' : 'download')
      if (!auth) {
        sendError(res, 401, 'P2P_NO_LICENSE', '缺少或无效的成员令牌')
        return
      }
      const piece = PIECE_ROUTE.exec(url.pathname)
      if (req.method === 'GET' && piece) {
        await this.servePiece(req, res, piece)
        return
      }
      const delta = DELTA_ROUTE.exec(url.pathname)
      if (req.method === 'GET' && delta) {
        await this.serveDelta(res, decodeURIComponent(delta[1] ?? ''), Number(delta[2] ?? 0))
        return
      }
      if (req.method === 'POST' && url.pathname === '/p2p/query') {
        await this.serveQuery(req, res, auth.peerId)
        return
      }
      sendError(res, 404, 'P2P_UPSTREAM_UNAVAILABLE', '接口不存在')
    } catch (error) {
      // 本机日志一条，只含作用域、错误码与错误类别名；响应体只回稳定码 + 通用说明
      console.warn(peerErrorLogLine('peer', error))
      sendPeerError(res, peerErrorBody(error))
    }
  }

  /**
   * 验请求方令牌 + 本机运营义务；两者缺一即拒，不做任何降级。
   * 自签生态没有中心签发者：令牌必须是可解析的三段式且未过期，sub 即请求方 peer_id，
   * 后续再由 DHT 记录层的发布者验签约束实际身份。
   */
  private authenticate(req: IncomingMessage, scope: 'query' | 'download'): { peerId: string } | null {
    const token = bearer(req)
    const verdict = verifyToken(token, '', Date.now(), { allowUnsigned: true })
    if (verdict.verdict !== 'valid' || !verdict.claims) return null
    const peerId = verdict.claims.sub
    if (!/^[0-9a-f]{40}$/.test(peerId)) return null
    if (this.deps.state.get('SELECT peer_id FROM revocations WHERE peer_id = ?', peerId)) return null
    // 请求方身份以请求头令牌为准；本机只核对自己是否在履行做种运营义务
    const state = this.deps.license.evaluate(verdict)
    if (!state.network_allowed) return null
    // 没有信任列表兜底：空 scope（含全是未知 scope 被解析阶段滤空的令牌）与缺目标 scope 一律拒绝
    const scopes = verdict.claims.scope
    if (!scopes.length) return null
    if (!scopes.includes(scope)) return null
    return { peerId }
  }

  /** 本机声明持有且可用的分片；否则返回 null，由出口回统一未找到。 */
  private shardOf(dataset: string, dimKey: string, dimHash: string, revision: number) {
    const shardId = shardIdOf(dataset, dimKey, dimHash, revision)
    const shard = this.deps.store.get(shardId)
    if (!shard || shard.status !== 'active' || !shard.declared) return null
    return shard
  }

  private async servePiece(req: IncomingMessage, res: ServerResponse, match: RegExpExecArray): Promise<void> {
    const dataset = decodeURIComponent(match[1] ?? '')
    const dimKey = decodeURIComponent(match[2] ?? '')
    const dimHash = decodeURIComponent(match[3] ?? '')
    const revision = Number(match[4] ?? 0)
    const index = Number(match[5] ?? 0)
    if (!Number.isInteger(index) || index < 0) {
      // 参数非法与未持有同用一个未找到信封：不回显序号，也不暗示分片存在
      sendPeerError(res, peerNotFoundBody())
      return
    }
    // 配额只约束查询；piece 传输由上传限速与总量统计约束
    const shard = this.shardOf(dataset, dimKey, dimHash, revision)
    if (!shard) {
      sendPeerError(res, peerNotFoundBody())
      return
    }
    const range = parseRange(req.headers.range, shard.piece_size)
    const piece = await this.deps.store.readPiece(shard, index, range ?? undefined)
    if (!piece) {
      sendPeerError(res, peerNotFoundBody())
      return
    }
    const total = piece.total
    res.writeHead(range ? 206 : 200, {
      'content-type': 'application/octet-stream',
      'cache-control': 'no-store',
      'x-piece-sha256': piece.sha256,
      'accept-ranges': 'bytes',
      ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${total}` } : {}),
    })
    await this.writeThrottled(res, piece.body)
    this.deps.onServed?.(0, piece.body.length)
  }

  /**
   * Delta 出口：只发送本机已持有且校验过的 Delta 文件，附带摘要供请求方核对。
   * 与其他出口一样受上传限速约束；请求方仍以已验签清单中的 sha256 为准。
   */
  private async serveDelta(res: ServerResponse, dataset: string, seq: number): Promise<void> {
    const row = this.deps.state.get<{ path: string; sha256: string }>(
      'SELECT path, sha256 FROM deltas_seen WHERE dataset = ? AND seq = ? AND status = ?', dataset, seq, 'held',
    )
    const path = row?.path || join(this.deps.deltasDir(), dataset, deltaFileName(seq))
    if (!row || !existsSync(path)) {
      // 统一未找到：不回 dataset/序号，也不区分「不存在」与「存在但无权」
      sendPeerError(res, peerNotFoundBody())
      return
    }
    const body = await readFile(path)
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'cache-control': 'no-store',
      'x-delta-sha256': row.sha256,
    })
    await this.writeThrottled(res, body)
    this.deps.onServed?.(0, body.length)
  }

  private async serveQuery(req: IncomingMessage, res: ServerResponse, requester: string): Promise<void> {
    this.checkQps()
    if (this.activeQueries >= this.deps.settings().queryConcurrency) throw new P2PError('P2P_QUOTA_EXCEEDED', '查询并发已达上限')
    this.activeQueries += 1
    try {
      const raw = await readBody(req)
      let body: Partial<QueryRequest> & { page_size?: number }
      try {
        body = JSON.parse(raw) as Partial<QueryRequest> & { page_size?: number }
      } catch (error) {
        // 非 JSON 请求体按声明缺失处理，返回可行动错误
        void error
        throw new P2PError('P2P_DECLARATION_MISSING', '请求 JSON 无效')
      }
      const scene = typeof body.scene === 'string' ? body.scene.trim() : ''
      if (!scene) throw new P2PError('P2P_DECLARATION_MISSING', '联机查询必须声明 scene 用途')
      if (typeof body.dataset !== 'string' || !body.dataset) throw new P2PError('P2P_DECLARATION_MISSING', '缺少 dataset')
      // 对端 JSON 未经校验，声明的 number 可能是字符串等标量：保留 Number 归一后再走整数范围检查。
      const limitRaw: unknown = body.limit ?? body.page_size ?? QUERY_LIMITS.default
      const limit = Number(limitRaw)
      if (!Number.isInteger(limit) || limit < QUERY_LIMITS.min || limit > QUERY_LIMITS.max) {
        throw new P2PError('P2P_QUOTA_EXCEEDED', `limit 必须在 ${QUERY_LIMITS.min}~${QUERY_LIMITS.max}`)
      }
      const filters = body.filters && typeof body.filters === 'object' && !Array.isArray(body.filters) ? body.filters : {}
      const result = await this.deps.engine.query(
        { dataset: body.dataset, filters, limit, scene },
        { shardFilter: shard => shard.declared === 1 },
      )
      const code = await this.deps.watermark.record({ dataset: result.dataset, requester, scene, filters, rows: result.data })
      // 与 Origin fanout 期望的形状一致：data 内嵌 rows/total，而不是扁平行数组
      sendJson(res, 200, {
        status: 'ok',
        data: {
          rows: result.data,
          total: result.total,
          total_capped: result.total_capped,
          served_by: 'local',
          dataset: result.dataset,
        },
      }, { 'x-wm-code': code })
      this.deps.onServed?.(1, 0)
    } finally {
      this.activeQueries -= 1
    }
  }

  private checkQps(): void {
    const now = Date.now()
    while (this.queryTimes.length && now - (this.queryTimes[0] ?? 0) > 1000) this.queryTimes.shift()
    const qps = this.deps.settings().queryQps
    if (this.queryTimes.length >= qps) throw new P2PError('P2P_QUOTA_EXCEEDED', `QPS 上限 ${qps}`)
    this.queryTimes.push(now)
  }

  /**
   * 上传限速：按 64KB 分块写出，超速时补等待，避免把本机带宽打满。
   * 写满内核缓冲（write 返回 false）时等 drain 再继续，否则并发下载会让响应缓冲无界增长；
   * 对端断开（destroyed/close）时立即停止，不再等一个永远不会到来的 drain。
   */
  private async writeThrottled(res: ServerResponse, body: Buffer): Promise<void> {
    const rate = Math.max(32 * 1024, this.deps.settings().uploadBytesPerSec)
    const chunk = 64 * 1024
    for (let offset = 0; offset < body.length; offset += chunk) {
      if (res.destroyed) return
      const piece = body.subarray(offset, offset + chunk)
      if (!res.write(piece)) {
        await drain(res)
        if (res.destroyed) return
      }
      const expectedMs = (piece.length / rate) * 1000
      if (expectedMs > 5) await new Promise(resolve => setTimeout(resolve, expectedMs))
    }
    if (!res.destroyed) res.end()
  }
}
