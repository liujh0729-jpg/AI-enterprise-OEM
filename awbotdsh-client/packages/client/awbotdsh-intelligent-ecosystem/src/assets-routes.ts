/**
 * 数字资产的 Web 路由：
 * - 面板接口 `/api/intelligent-work/assets/*`：宿主所有者专用。
 * - 公开分享面 `/s/<token>`、`/api/drive/share|piece|download/<token>`：沿用旧小世界同一 token，
 *   以 `auth: 'anonymous'` 提供服务，迁移后旧链接不变。
 * @module @aipdd/dsh-awbotdsh-intelligent-work/assets-routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { readJsonBody } from '@aipdd/dsh-awbotdsh-host-kit'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { AssetsService } from './assets-service.ts'

const MAX_BODY = 4 * 1024 * 1024

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] as string)
}

/** token 只允许 URL 安全字符，长度有界。 */
function tokenOf(value: string): string {
  const token = decodeURIComponent(value)
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(token)) throw new Error('invalid share token')
  return token
}

export function registerAssetsRoutes(ctx: Context, assets: AssetsService): void {
  const ownerGuard = (res: ServerResponse, peer: Parameters<WebRoute['handler']>[2]): boolean => {
    if (peer?.principal.kind === 'owner') return true
    sendJson(res, 403, { error: '仅宿主所有者可访问「智慧分析」数字资产' })
    return false
  }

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
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const token = tokenOf(new URL(req.url ?? '/', 'http://local').pathname.slice('/s/'.length))
        const share = assets.sharePage(token)
        const name = share.meta?.title || share.item.name
        const details = [share.meta?.creator, share.meta?.album, share.meta?.category, share.meta?.year ? String(share.meta.year) : ''].filter(Boolean).join(' · ')
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' })
        res.end(`<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escapeHtml(name)}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px">
<h1>${escapeHtml(name)}</h1><p>${escapeHtml(details)}</p>
${share.meta?.description ? `<p>${escapeHtml(share.meta.description)}</p>` : ''}
<p>${Math.max(0, Number(share.version.size) || 0)} bytes · v${share.version.version}</p>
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
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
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
        const token = tokenOf(new URL(req.url ?? '/', 'http://local').pathname.slice('/api/drive/download/'.length))
        const file = await assets.openShareDownload(token)
        res.writeHead(200, {
          'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
          'content-length': String(file.size),
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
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

  for (const route of [api, page, share, piece, download, networkManifest]) ctx.effect(() => ctx.webServer.register(route))
}
