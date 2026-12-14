/**
 * 数字资产的 Web 路由：
 * - 面板接口 `/api/intelligent-work/assets/*`：宿主所有者专用，动作名由
 *   {@link AssetsService.dispatch} 的显式动作表收口（含网络资产下载 `networkDownload`）。
 * - 公开分享面 `/s/<token>`、`/api/drive/share|piece|download/<token>`：沿用旧小世界同一 token，
 *   以 `auth: 'anonymous'` 提供服务，迁移后旧链接不变。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/assets-routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { readJsonBody } from '@aipdd/dsh-awbotdsh-host-kit'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { AssetsService } from './assets-service.ts'

const MAX_BODY = 4 * 1024 * 1024
/** 限速窗口长度。 */
const RATE_WINDOW_MS = 60_000
/** 内存桶的对端上限；超过后先清过期桶，再淘汰最早写入的一个，保证不会无界增长。 */
const RATE_MAX_PEERS = 512
/** 分片与整包下载的每分钟预算（同名对端）。 */
const DOWNLOAD_LIMIT = 120
/** 分享页与清单查询的每分钟预算（同名对端）。 */
const METADATA_LIMIT = 240

interface PeerBucket {
  count: number
  resetAt: number
}

/** 一个按对端地址计数、固定窗口的内存限速器（每个注册期一份，不做模块级全局状态）。 */
function createPeerLimiter(limit: number): (key: string) => number {
  const buckets = new Map<string, PeerBucket>()
  return (key: string): number => {
    const now = Date.now()
    const current = buckets.get(key)
    if (!current || current.resetAt <= now) {
      if (buckets.size >= RATE_MAX_PEERS) {
        for (const [peer, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(peer)
        if (buckets.size >= RATE_MAX_PEERS) {
          const oldest = buckets.keys().next().value
          if (oldest !== undefined) buckets.delete(oldest)
        }
      }
      buckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS })
      return 0
    }
    if (current.count >= limit) return Math.max(1, Math.ceil((current.resetAt - now) / 1000))
    current.count += 1
    return 0
  }
}

/** 匿名请求没有 Peer 身份，只能按连接另一端的地址归属。 */
function peerKeyOf(req: IncomingMessage): string {
  return req.socket.remoteAddress || 'unknown'
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

function sendRateLimited(res: ServerResponse, retryAfter: number): void {
  res.writeHead(429, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'retry-after': String(retryAfter),
  })
  res.end(JSON.stringify({ error: '请求过于频繁，请稍后再试' }))
}

/** 分享元数据与页面条目里本路由读取的字段（`publicSharePage` 在 `.mjs` 里没有具体类型）。 */
interface SharePageFields {
  meta?: {
    title?: string
    creator?: string
    album?: string
    category?: string
    year?: string | number
    description?: string
  }
  item: { name: string }
  version: { version: number; size: number }
}

/** 把外部传入的元数据值转成可转义的文本：只接受标量，其余按空串处理。 */
function escapeHtml(value: unknown): string {
  const text = typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint' ? String(value) : ''
  return text.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] as string)
}

/** token 只允许 URL 安全字符，长度有界。 */
function tokenOf(value: string): string {
  const token = decodeURIComponent(value)
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(token)) throw new Error('invalid share token')
  return token
}

export function registerAssetsRoutes(ctx: Context, assets: AssetsService): void {
  const downloadLimiter = createPeerLimiter(DOWNLOAD_LIMIT)
  const metadataLimiter = createPeerLimiter(METADATA_LIMIT)
  const ownerGuard = (res: ServerResponse, peer: Parameters<WebRoute['handler']>[2]): boolean => {
    if (peer?.principal.kind === 'owner') return true
    sendJson(res, 403, { error: '仅宿主所有者可访问「智慧分析」数字资产' })
    return false
  }

  /**
   * 面板动作面：只有宿主所有者能调用，且方法固定为 POST。
   * 网络资产下载（`networkDownload`）只从这条所有者链路进入，不提供匿名入口：
   * 它会把远端分片写进本机下载目录，匿名面只暴露按分享读取的公开分片。
   */
  const api: WebRoute = {
    kind: 'prefix',
    path: '/api/intelligent-work/assets',
    auth: 'required',
    handler: async (req: IncomingMessage, res: ServerResponse, peer) => {
      try {
        if (!ownerGuard(res, peer)) return
        if (req.method !== 'POST') { sendJson(res, 405, { error: '不支持的方法' }); return }
        const body = await readJsonBody(req, MAX_BODY)
        const action = typeof body.action === 'string' ? body.action : ''
        if (!action) { sendJson(res, 400, { error: '缺少操作名称' }); return }
        sendJson(res, 200, await assets.dispatch(action, body))
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  const page: WebRoute = {
    kind: 'prefix',
    path: '/s',
    auth: 'anonymous',
    handler: (req: IncomingMessage, res: ServerResponse) => {
      try {
        const retryAfter = metadataLimiter(peerKeyOf(req))
        if (retryAfter) { sendRateLimited(res, retryAfter); return }
        const token = tokenOf(new URL(req.url ?? '/', 'http://local').pathname.slice('/s/'.length))
        const share = assets.sharePage(token) as SharePageFields
        const name = share.meta?.title || share.item.name
        const details = [share.meta?.creator, share.meta?.album, share.meta?.category, share.meta?.year ? String(share.meta.year) : ''].filter(Boolean).join(' · ')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' })
        res.end(`<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escapeHtml(name)}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px">
<h1>${escapeHtml(name)}</h1><p>${escapeHtml(details)}</p>
${share.meta?.description ? `<p>${escapeHtml(share.meta.description)}</p>` : ''}
<p>${Math.max(0, share.version.size || 0)} bytes · v${share.version.version}</p>
<p><a href="/api/drive/download/${encodeURIComponent(token)}">下载 / Download</a></p>
<p style="color:#667085;font-size:13px">分享链接由智慧分析本地节点提供；允许 P2P 时可由多个节点分片加速。</p></body></html>`)
      } catch (error) {
        sendJson(res, 403, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  const share: WebRoute = {
    kind: 'prefix',
    path: '/api/drive/share',
    auth: 'anonymous',
    handler: (req: IncomingMessage, res: ServerResponse) => {
      try {
        const retryAfter = metadataLimiter(peerKeyOf(req))
        if (retryAfter) { sendRateLimited(res, retryAfter); return }
        const token = tokenOf(new URL(req.url ?? '/', 'http://local').pathname.slice('/api/drive/share/'.length))
        sendJson(res, 200, assets.shareInfo(token))
      } catch (error) {
        sendJson(res, 403, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  const piece: WebRoute = {
    kind: 'prefix',
    path: '/api/drive/piece',
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const retryAfter = downloadLimiter(peerKeyOf(req))
        if (retryAfter) { sendRateLimited(res, retryAfter); return }
        const parts = new URL(req.url ?? '/', 'http://local').pathname.slice('/api/drive/piece/'.length).split('/')
        const token = tokenOf(parts[0] ?? '')
        const version = Number(parts[1])
        const index = Number(parts[2])
        const result = await assets.publicPiece(token, version, index)
        res.writeHead(200, {
          'content-type': 'application/octet-stream', 'cache-control': 'no-store',
          'x-piece-sha256': result.sha256, 'accept-ranges': 'none', 'x-content-type-options': 'nosniff',
        })
        res.end(result.body)
      } catch (error) {
        sendJson(res, 403, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  const download: WebRoute = {
    kind: 'prefix',
    path: '/api/drive/download',
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const retryAfter = downloadLimiter(peerKeyOf(req))
        if (retryAfter) { sendRateLimited(res, retryAfter); return }
        const token = tokenOf(new URL(req.url ?? '/', 'http://local').pathname.slice('/api/drive/download/'.length))
        const file = await assets.openShareDownload(token)
        res.writeHead(200, {
          'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
          'content-length': String(file.size),
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        })
        file.stream.on('error', (error: Error) => {
          if (res.headersSent) res.destroy()
          else sendJson(res, 500, { error: error.message })
        })
        res.on('close', () => {
          const stream = file.stream as unknown as { destroy?: () => void }
          stream.destroy?.()
        })
        file.stream.pipe(res)
      } catch (error) {
        sendJson(res, 403, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  /** DHT 搜索命中的网络下载入口：只服务已开放 P2P 做种的资产，返回清单与临时 token。 */
  const networkManifest: WebRoute = {
    kind: 'prefix',
    path: '/api/drive/network/manifest',
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const retryAfter = metadataLimiter(peerKeyOf(req))
        if (retryAfter) { sendRateLimited(res, retryAfter); return }
        const url = new URL(req.url ?? '/', 'http://local')
        const sha = (url.searchParams.get('sha') ?? '').trim().toLowerCase()
        if (!/^[0-9a-f]{64}$/.test(sha)) { sendJson(res, 400, { error: 'sha 必须是 64 位十六进制' }); return }
        const raw = url.searchParams.get('version')
        const version = raw === null || raw === '' ? undefined : Number(raw)
        if (version !== undefined && (!Number.isInteger(version) || version <= 0)) { sendJson(res, 400, { error: 'version 必须是正整数' }); return }
        sendJson(res, 200, await assets.networkManifest({ fileSha256: sha, ...(version !== undefined ? { version } : {}) }))
      } catch (error) {
        sendJson(res, 403, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  /** 按公开做种分享 ID 取分片；只服务 allow_p2p 且未撤销/未过期的分享。 */
  const networkPiece: WebRoute = {
    kind: 'prefix',
    path: '/api/drive/network/piece',
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const retryAfter = downloadLimiter(peerKeyOf(req))
        if (retryAfter) { sendRateLimited(res, retryAfter); return }
        const parts = new URL(req.url ?? '/', 'http://local').pathname
          .slice('/api/drive/network/piece/'.length)
          .split('/')
          .filter(Boolean)
        const shareId = decodeURIComponent(parts[0] ?? '')
        const version = Number(parts[1])
        const index = Number(parts[2])
        if (!/^[A-Za-z0-9_-]{1,200}$/.test(shareId)
          || !Number.isInteger(version) || version <= 0
          || !Number.isInteger(index) || index < 0) {
          sendJson(res, 400, { error: 'share/version/index 无效' })
          return
        }
        const result = await assets.networkPiece(shareId, version, index)
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': String(result.body.byteLength),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-piece-sha256': result.sha256,
        })
        res.end(result.body)
      } catch (error) {
        sendJson(res, 403, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }

  for (const route of [api, page, share, piece, download, networkManifest, networkPiece]) ctx.effect(() => ctx.webServer.register(route))
}
