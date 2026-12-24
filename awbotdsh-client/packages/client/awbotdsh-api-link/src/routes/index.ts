/**
 * Unified host routes for the platform link.
 *
 * Two prefixes share one handler (`/api/platform/link` is primary, `/api/link`
 * is the historical alias); the action is whatever follows the prefix, so the
 * prefix must be sliced by its own length. Domain action tables live next to
 * this file; this module owns the transport surface: owner guard, 404 for an
 * unknown action, 400 plus one warning line for a failing one, and the
 * anonymous asset / plugin-package / welcome endpoints.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { strOf } from '../core/json.ts'
import { isOwner, readBody, sendJson, type RoutePeer } from '../core/route.ts'
import { anyKeyConfigured } from '../keys/aipdd-key.ts'
import { PLUGIN_PACKAGE_PIECE_PREFIX } from '../network/plugin-packages.ts'
import { accountRoutes } from './account.ts'
import { ASSETS_ACTION_PREFIX, resolveAssetsAction } from './assets.ts'
import { environmentRoutes } from './environment.ts'
import { inboxRoutes } from './inbox.ts'
import { keyRoutes } from './keys.ts'
import { mobileRoutes } from './mobile.ts'
import { taskRoutes } from './tasks.ts'
import type { RouteDeps, RouteTable } from './types.ts'

/** Primary prefix first; the alias must stay last-and-listed so both handlers are identical. */
const LINK_ROUTE_PATHS = ['/api/platform/link', '/api/link'] as const

/**
 * Actions only the local host owner may reach: environment probing, credentials,
 * the message center and everything that pushes work to a phone.
 */
function isOwnerOnlyAction(action: string): boolean {
  // Read-only status stays open to any authenticated peer; everything that
  // mutates identity, credentials or pushes work to a phone is owner-only.
  if (action === 'status') return false
  return true
}

/**
 * Directory names the local asset scan skips; the anonymous asset route serves
 * only what the panel itself treats as an asset.
 */
const NON_ASSET_SEGMENTS = new Set(['.git', 'node_modules'])

/**
 * Validate the `rel` a peer sends to the anonymous asset route. The local root
 * boundary is enforced by the asset service; this narrows the accepted text to
 * the relative paths the asset scan produces: `/`-separated plain segments,
 * with no `.`/`..`/NUL, no drive or leading separator, no hidden entry and no
 * skipped directory. It is a shape check only: the route stays anonymous
 * because P2P peers pull pieces from each other by this path, so any file under
 * the local asset root is reachable by anyone who can reach the port.
 * @param raw - the `rel` query parameter.
 * @returns the normalized relative path.
 * @throws when the text cannot be a scanned asset path.
 */
function assetRelOf(raw: string | null): string {
  const rel = (raw ?? '').trim().replace(/\\/g, '/')
  if (rel === '' || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) throw new Error('无效的资产路径')
  const segments = rel.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment.includes('\u0000')) throw new Error('无效的资产路径')
    if (segment.startsWith('.') || NON_ASSET_SEGMENTS.has(segment)) throw new Error('该路径不属于可共享的资产')
  }
  return segments.join('/')
}

/** One table per domain; a repeated action name is a split bug, so fail loudly instead of overwriting. */
function mergeTables(...tables: readonly RouteTable[]): RouteTable {
  const merged: RouteTable = {}
  for (const table of tables) {
    for (const [action, handler] of Object.entries(table)) {
      if (action in merged) throw new Error(`平台接口重复的 action：${action}`)
      merged[action] = handler
    }
  }
  return merged
}

/** Register every `/api/platform/link` (+ `/api/link`) route and the anonymous asset endpoints. */
export function registerLinkRoutes(ctx: Context, deps: RouteDeps): void {
  const table = mergeTables(
    accountRoutes(deps),
    mobileRoutes(deps),
    taskRoutes(deps),
    environmentRoutes(deps),
    inboxRoutes(deps),
    keyRoutes(deps),
  )

  ctx.inject(['webServer'], (child: Context) => {
    for (const routePath of LINK_ROUTE_PATHS) child.webServer.register({
      kind: 'prefix',
      path: routePath,
      auth: 'required',
      handler: async (req: IncomingMessage, res: ServerResponse, peer?: RoutePeer) => {
        try {
          const url = new URL(req.url || '/', 'http://local')
          const action = url.pathname.slice(routePath.length + 1)
          if (isOwnerOnlyAction(action) && !isOwner(peer)) {
            sendJson(res, 403, { error: '仅宿主所有者可访问该接口' }); return
          }
          const data: Record<string, unknown> = req.method === 'POST' ? await readBody(req) : {}
          const resolved = action.startsWith(ASSETS_ACTION_PREFIX)
            ? resolveAssetsAction(deps, action.slice(ASSETS_ACTION_PREFIX.length))
            : table[action]
          // 未注册的 action 与 assets/* 的 404 哨兵走同一条 404 返回。
          if (typeof resolved !== 'function') {
            sendJson(res, 404, { error: '接口不存在' }); return
          }
          const result = await resolved({ url, body: data })
          sendJson(res, 200, result); return
        } catch (error: unknown) {
          const message = strOf(error instanceof Error ? error.message : error) || '请求失败'
          ctx.logger.warn(`平台接口 ${(req.url || '').split('?')[0]} 失败：${message}`)
          sendJson(res, 400, { error: message }); return
        }
      },
    })

    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: '/api/platform/link/assets/serve',
      auth: 'anonymous',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        try {
          const service = deps.assetsService
          if (!service) throw new Error('数字资产配置未就绪')
          if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(res, 405, { error: '不支持的方法' }); return }
          const url = new URL(req.url || '/', 'http://local')
          // 支持单段 Range：分片下载只读需要的字节段，不再整文件从头流。
          const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || '').trim())
          const open = await service.openFileStream({
            rel: assetRelOf(url.searchParams.get('rel')),
            ...(range ? { start: Number(range[1]), ...(range[2] ? { length: Number(range[2]) - Number(range[1]) + 1 } : {}) } : {}),
          })
          res.writeHead(range ? 206 : 200, {
            'content-type': 'application/octet-stream',
            'content-length': String(open.size),
            ...(range ? { 'content-range': `bytes ${String(open.start)}-${String(open.start + open.size - 1)}/${String(open.total)}`, 'accept-ranges': 'bytes' } : {}),
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          })
          if (req.method === 'HEAD') { res.end(); return }
          // A read error (file removed mid-stream, permission change) must not
          // surface as an uncaught exception on the host process, and an aborted
          // client must not leave the file descriptor open.
          const stream = open.stream
          stream.on('error', () => { res.destroy() })
          res.on('close', () => { if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy() })
          stream.pipe(res)
        } catch (error: unknown) {
          sendJson(res, 403, { error: strOf(error instanceof Error ? error.message : error) || '无法读取' })
        }
      },
    }))

    child.effect(() => child.webServer.register({
      kind: 'prefix',
      path: PLUGIN_PACKAGE_PIECE_PREFIX,
      auth: 'anonymous',
      handler: (req: IncomingMessage, res: ServerResponse) => {
        void deps.pluginPackages.serve(req, res).catch(() => { res.destroy() })
      },
    }))

    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: '/api/awbotdsh/welcome',
      auth: 'required',
      handler: async (_req: IncomingMessage, res: ServerResponse, peer?: RoutePeer) => {
        if (!isOwner(peer)) { sendJson(res, 403, { ok: false }); return }
        let keyConfigured = false
        try {
          keyConfigured = await anyKeyConfigured(ctx)
        } catch {
          /* Front-end retries. */
        }
        sendJson(res, 200, { ok: true, keyConfigured })
      },
    }))
  })
}
