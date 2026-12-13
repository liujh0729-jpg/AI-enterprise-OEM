/**
 * 世界域的宿主路由：沿用并入前的 `/api/awbotdsh/small-world` 路径，既有客户端不用改。
 *
 * - GET 取运行状态；POST 按 `action` 分发 `home` / `social` / `live-obs`。
 * - 只有宿主 owner 能访问；访客页 `/world` 现在是最小静态入口。
 * - 路由与会话同生共死：注册走 `ctx.effect`，拆除时反注册并 `shutdown()` 会话。
 * - 失败一律结构化返回 `{ error, code }`，客户端按 `code` 分支，不解析文案。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/world/routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { WorldError, type WorldSessionLike } from './session.ts'
import { handleSupplyAction } from '../supply/routes.ts'

/** 既有客户端使用的世界 API 路径。 */
const API_PATH = '/api/awbotdsh/small-world'
/** 访客页最小入口；完整访客浏览随后续票据接入。 */
const VISITOR_PATH = '/world'
/** 与小世界一致的正文上限，超出即拒绝，避免把大包读进内存。 */
const MAX_BODY = 80 * 1024

const VISITOR_HTML = `<!doctype html>
<html lang="zh">
<head><meta charset="utf-8"><title>小世界</title></head>
<body>
<main>
<h1>小世界</h1>
<p>访客页正在并入智慧生态，内容稍后开放。</p>
</main>
</body>
</html>
`

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

function send (res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

/** 失败统一成 `{ error, code }`；上游纯 `Error` 归为 `world.failed`，仍保留其 `steps`。 */
function sendError (res: ServerResponse, error: unknown): void {
  if (error instanceof WorldError) {
    send(res, error.status, { error: error.message, code: error.code })
    return
  }
  const shaped = error !== null && typeof error === 'object' ? error as Record<string, unknown> : {}
  const message = typeof shaped.message === 'string' && shaped.message ? shaped.message : '世界域操作失败'
  const code = typeof shaped.code === 'string' ? shaped.code : 'world.failed'
  send(res, 400, { error: message, code, ...(Array.isArray(shaped.steps) ? { steps: shaped.steps } : {}) })
}

async function readBody (req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer: Buffer = Buffer.from(chunk as Uint8Array)
    size += buffer.length
    if (size > MAX_BODY) throw new WorldError('world.body-too-large', '请求内容超过 80KB', 413)
    chunks.push(buffer)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw new WorldError('world.body-invalid', '请求 JSON 无效')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new WorldError('world.body-invalid', '请求体必须是 JSON 对象')
  return parsed as Record<string, unknown>
}

/** 按 `action` 分发；`social` 必须带 `socialAction`，缺了直接 400 而不是打给上游。 */
async function dispatch (ctx: Context, session: WorldSessionLike, body: Record<string, unknown>): Promise<unknown> {
  const raw = body.action
  if (typeof raw !== 'string' || !raw.trim()) throw new WorldError('world.action-missing', '缺少操作名称')
  // 兼容旧客户端 id：small-world:home / small-world:social / small-world:live-obs。
  const action = raw.replace(/^small-world:/, '')
  if (action === 'home') return await session.home()
  if (action === 'social') {
    const social = body.socialAction
    if (typeof social !== 'string' || !social.trim()) throw new WorldError('world.social-action-required', 'social 操作需要 socialAction')
    return await session.social(social, body)
  }
  if (action === 'live-obs') return await session.liveObs(typeof body.host === 'string' ? { host: body.host } : {})
  const text = (value: unknown, max: number): string => typeof value === 'string' ? value.trim().slice(0, max) : ''
  if (action === 'pair') return await session.pair(text(body.code, 6), text(body.name, 80) || 'AWBotDSH')
  if (action === 'open') return await session.openWorld()
  if (action === 'close') return await session.close()
  if (action === 'visibility') return await session.setVisibility(text(body.visibility, 20))
  if (action === 'ipv6') return await session.ipv6()
  if (action === 'backup') return await session.backup(text(body.destination, 500), text(body.password, 500))
  if (action === 'restore-inspect') return await session.restoreInspect(text(body.filename, 500), text(body.password, 500))
  if (action === 'restore') return await session.restore(text(body.filename, 500), text(body.password, 500), text(body.confirmation, 300))
  if (action === 'themes') return session.themes()
  if (action === 'theme-set') return session.setTheme(text(body.id, 60))
  if (action === 'theme-import') return session.importTheme(text(body.content, 65536))
  if (action === 'theme-template') return session.themeTemplate()
  if (action === 'source-state') return await session.sourceState()
  if (action === 'source-export') return await session.exportSource(text(body.destination, 500))
  if (action === 'whip-state') return session.whipState()
  if (action === 'whip-stop') return session.whipStop()
  // 供需服务并入后仍走同一路径：客户端发 { action: 'supply:api', supplyAction, query }。
  if (raw === 'supply:api') return await handleSupplyAction({ ctx, ...body })
  throw new WorldError('world.action-unknown', `未知操作：${raw}`)
}

/**
 * 注册世界域路由。
 * @param ctx - 宿主 Context；`webServer` 必须已注入。
 * @param session - 世界域会话；拆除时由本 effect 一并 `shutdown()`。
 */
export function registerWorldRoutes (ctx: Context, session: WorldSessionLike): void {
  const guard = (res: ServerResponse, peer: Peer): boolean => {
    if (peer?.principal.kind === 'owner') return true
    send(res, 403, { error: '仅宿主所有者可访问世界域', code: 'world.forbidden' })
    return false
  }

  const api: WebRoute = {
    kind: 'exact',
    path: API_PATH,
    auth: 'required',
    handler: async (req: IncomingMessage, res: ServerResponse, peer?: Peer) => {
      if (!guard(res, peer)) return
      if (!session.available) {
        send(res, 503, { error: '世界域正在关闭', code: 'world.closing' })
        return
      }
      if (req.method === 'GET') {
        try {
          await session.init()
          send(res, 200, { status: session.status() })
        } catch (error) {
          sendError(res, error)
        }
        return
      }
      if (req.method !== 'POST') {
        send(res, 405, { error: '不支持的方法', code: 'world.method-not-allowed' })
        return
      }
      let body: Record<string, unknown>
      try {
        body = await readBody(req)
      } catch (error) {
        sendError(res, error)
        return
      }
      try {
        send(res, 200, { result: await dispatch(ctx, session, body) })
      } catch (error) {
        sendError(res, error)
      }
    },
  }

  const visitor: WebRoute = {
    kind: 'exact',
    path: VISITOR_PATH,
    auth: 'required',
    handler: (req: IncomingMessage, res: ServerResponse, peer?: Peer) => {
      if (!guard(res, peer)) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(res, 405, { error: '不支持的方法', code: 'world.method-not-allowed' })
        return
      }
      // 已开放上线时把 /world 交给 runtime 自己的完整访客站，避免维护第二套页面。
      const state = session.status() as { open?: unknown; baseUrl?: unknown }
      if (state.open === true && typeof state.baseUrl === 'string' && /^http:\/\//.test(state.baseUrl)) {
        res.writeHead(302, { location: state.baseUrl })
        res.end()
        return
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'same-origin',
      })
      res.end(req.method === 'HEAD' ? '' : VISITOR_HTML)
    },
  }

  ctx.effect(() => {
    const unregisterVisitor = ctx.webServer.register(visitor)
    const unregisterApi = ctx.webServer.register(api)
    return () => {
      unregisterApi()
      unregisterVisitor()
      void session.shutdown()
    }
  }, 'awbotdsh-intelligent-ecosystem: 世界域路由')
}
