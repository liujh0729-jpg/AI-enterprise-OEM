/**
 * 应用运行域的 HTTP 入口：应用注册表快照/登记与房主房间的创建/查询。
 *
 * 路由一律 owner-only，与 `apps/tickets-route.ts` 的鉴权风格一致：应用与房间都是小世界管理员的资源，
 * 应用自身只能通过票据与传输接入，不能调用这里。路径统一在 `/api/awbotdsh/ecosystem/apps`
 * 与 `/api/awbotdsh/ecosystem/rooms` 之下，房间票据仍走既有的 `/api/awbotdsh/ecosystem/rooms/ticket`。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/apps/routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { appendAudit } from '../core/audit.ts'
import type { AppManifest } from './registry.ts'
import type { CreateRoomInput } from './rooms.ts'
import type { AppsRuntime } from './runtime.ts'

const APPS_PATH = '/api/awbotdsh/ecosystem/apps'
const ROOMS_PATH = '/api/awbotdsh/ecosystem/rooms'

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

/** 读取 JSON 对象请求体；空体视为 `{}`，非对象一律抛错由外层转 400。 */
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求体必须是 JSON 对象')
  return parsed as Record<string, unknown>
}

/** 已知拒绝原因按码回 400；其他异常保留消息但不泄露堆栈。 */
function failure(res: ServerResponse, error: unknown, fallbackCode: string): void {
  const shaped = error as { code?: unknown; message?: unknown } | null
  send(res, 400, {
    error: typeof shaped?.message === 'string' ? shaped.message : '操作失败',
    code: typeof shaped?.code === 'string' ? shaped.code : fallbackCode,
  })
}

/** 注册应用与房间的宿主路由；随 `ctx.effect` 解除。 */
export function registerAppsRoutes(ctx: Context, runtime: AppsRuntime, auditFile?: string): void {
  const apps: WebRoute = {
    kind: 'exact',
    path: APPS_PATH,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (peer?.principal.kind !== 'owner') {
        send(res, 403, { error: '仅小世界管理员可管理应用运行域', code: 'apps.forbidden' })
        return
      }
      try {
        if (req.method === 'GET') {
          const active: Record<string, string> = {}
          for (const app of runtime.registry.list()) {
            const version = runtime.registry.activeVersionOf(app.appId)
            if (version !== null) active[app.appId] = version
          }
          send(res, 200, { apps: runtime.registry.list(), active })
          return
        }
        if (req.method !== 'POST') {
          send(res, 405, { error: '不支持的方法', code: 'apps.method' })
          return
        }
        const body = await readJson(req)
        const outcome = runtime.registry.register(body as unknown as AppManifest)
        await appendAudit(auditFile, {
          action: 'app-register',
          appId: outcome.registration.appId,
          version: outcome.registration.version,
          created: outcome.created,
        }).catch(() => undefined)
        send(res, 200, { registration: outcome.registration, created: outcome.created, active: outcome.active })
      } catch (error) {
        failure(res, error, 'apps.failed')
      }
    },
  }

  const rooms: WebRoute = {
    kind: 'exact',
    path: ROOMS_PATH,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (peer?.principal.kind !== 'owner') {
        send(res, 403, { error: '仅小世界管理员可管理房间', code: 'rooms.forbidden' })
        return
      }
      try {
        if (req.method === 'GET') {
          send(res, 200, { rooms: runtime.rooms.listRooms() })
          return
        }
        if (req.method !== 'POST') {
          send(res, 405, { error: '不支持的方法', code: 'rooms.method' })
          return
        }
        const body = await readJson(req)
        const roomId = runtime.rooms.createRoom(body as unknown as CreateRoomInput)
        await appendAudit(auditFile, { action: 'room-create', roomId }).catch(() => undefined)
        send(res, 200, { room: runtime.rooms.getRoom(roomId) })
      } catch (error) {
        failure(res, error, 'rooms.failed')
      }
    },
  }

  ctx.effect(() => ctx.webServer.register(apps))
  ctx.effect(() => ctx.webServer.register(rooms))
}
