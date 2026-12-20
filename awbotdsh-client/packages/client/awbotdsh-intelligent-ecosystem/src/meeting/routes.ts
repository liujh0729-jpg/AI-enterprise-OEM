/**
 * 会议域路由：主持人动作挂在 `/api/intelligent-work/meeting/*`（宿主所有者鉴权），
 * 受邀者动作单独挂在 `/api/awbotdsh-meeting/*`（匿名可达 + 会话令牌，跨机加入经 CORS）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/meeting/routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { readJsonBody } from '@aipdd/dsh-awbotdsh-host-kit'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { MeetingError, MeetingService } from './service.ts'
import { MinutesError, type MeetingAssistant } from './assistant.ts'

/** 受邀者入口：必须匿名可达，凭邀请码与会话令牌鉴权。 */
export const GUEST_PATH = '/api/awbotdsh-meeting'
/** 内置 MCP worker 回调主进程会议实例的桥接路径（回环 + 每进程随机令牌）。 */
export const MEETING_MCP_BRIDGE_PATH = '/api/intelligent-work/mcp-meeting'
const GUEST_BODY_LIMIT = 64 * 1024

function send (res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

/** 受邀者入口的跨机访问：不带 Cookie，只允许 JSON 请求。 */
function cors (res: ServerResponse): void {
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
  res.setHeader('access-control-allow-headers', 'content-type')
  res.setHeader('cache-control', 'no-store')
}

/** 结构化错误：优先 MeetingError 的 status/code，其余按 400。 */
export function meetingErrorBody (error: unknown): { status: number; body: { error: string; code: string } } {
  if (error instanceof MeetingError || error instanceof MinutesError) {
    return { status: error.status, body: { error: error.message, code: error.code } }
  }
  return { status: 400, body: { error: error instanceof Error ? error.message : String(error), code: 'meeting.failed' } }
}

function textOf (value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 分发主持人动作；调用方已完成宿主所有者鉴权。
 * @param service - 会议域服务。
 * @param method - 请求方法。
 * @param action - `meeting/` 之后的部分。
 * @param body - POST JSON 体。
 */
export function meetingAction (service: MeetingService, method: 'GET' | 'POST', action: string, body: Record<string, unknown>): unknown {
  if (method === 'GET') {
    if (action === 'state') return service.state()
    if (action === 'identity') return service.localIdentity()
    throw new MeetingError('meeting.not-started', '接口不存在', 404)
  }
  if (action === 'create') return service.create(textOf(body.type), body.title, body.iceServers, body.ttlSec)
  if (action === 'invite') return service.invite()
  if (action === 'revoke') return service.revoke(body.inviteId)
  if (action === 'join-self') return service.joinSelf(body.name)
  if (action === 'kick') return service.kick(body.peerId)
  if (action === 'end') return service.end()
  if (action === 'sign') return service.signJoin(body.meetingId, body.code, body.nonce)
  // 受邀者在入会前用它凭「会议号 + 邀请码」解析主持人地址，免手填。
  if (action === 'resolve') return service.resolve(body.meetingId, body.code)
  throw new MeetingError('meeting.not-started', '接口不存在', 404)
}

/**
 * 入会限频的客户端地址：只采信 TCP 对端地址。
 * x-forwarded-for 由调用方任意填写，本插件也没有可信代理配置，因此不读该头。
 */
function remoteIp (req: IncomingMessage): string {
  return req.socket.remoteAddress || 'unknown'
}

async function readBody (req: IncomingMessage): Promise<Record<string, unknown>> {
  return await readJsonBody(req, GUEST_BODY_LIMIT)
}

/** 回环判定：桥接只给本机 worker 用，不依赖 TCP 对端地址是否被反代改写。 */
function isLoopback (req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress || ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function tokenMatches (given: unknown, expected: string): boolean {
  const value = typeof given === 'string' ? given : ''
  const a = Buffer.from(value)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * 会议 AI 助手动作：纪要列表、生成、读取、删除；Word 导出走字节响应，单独处理。
 * 生成纪要调用宿主模型网关，可能较慢，由宿主路由的超时兜底。
 */
export function assistantAction(assistant: MeetingAssistant, method: 'GET' | 'POST', action: string, body: Record<string, unknown>): unknown {
  if (method === 'GET') {
    if (action === 'minutes') return assistant.list()
    if (action === 'minutes/get') return assistant.get(body.id)
    throw new MeetingError('meeting.not-started', '接口不存在', 404)
  }
  if (action === 'minutes/generate') {
    return assistant.generate({
      ...(typeof body.meetingId === 'string' ? { meetingId: body.meetingId } : {}),
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.type === 'string' ? { type: body.type } : {}),
      transcript: textOf(body.transcript),
    })
  }
  if (action === 'minutes/remove') return assistant.remove(body.id)
  throw new MeetingError('meeting.not-started', '接口不存在', 404)
}

/**
 * 桥接动作分发：主持人动作复用 {@link meetingAction}；
 * 成员动作（poll / signal / share / leave）与受邀者入口同一套服务方法，凭会话令牌鉴权。
 */
async function bridgeAction (service: MeetingService, action: string, body: Record<string, unknown>, assistant?: MeetingAssistant): Promise<unknown> {
  if (action === 'poll') return service.poll(textOf(body.token), body.after)
  if (action === 'signal') {
    const kind = textOf(body.kind)
    if (kind !== 'offer' && kind !== 'answer' && kind !== 'ice' && kind !== 'leave') {
      throw new MeetingError('meeting.signal-invalid', '不支持的信令类型', 400)
    }
    return service.signal(textOf(body.token), { toPeerId: textOf(body.toPeerId), kind, payload: body.payload })
  }
  if (action === 'share') return service.claimShare(textOf(body.token), body.on === true)
  if (action === 'leave') return service.leave(textOf(body.token))
  // AI 会议助手：纪要生成、读取、删除；Word 导出以 base64 返回到工具结果。
  if (action.startsWith('minutes')) {
    if (!assistant) throw new MinutesError('meeting.minutes-no-entry', 'AI 会议助手未启用', 404)
    if (action === 'minutes/export') {
      const exported = assistant.exportWord(body.id)
      return { filename: exported.filename, encoding: 'base64', bytes: exported.bytes.toString('base64') }
    }
    return assistantAction(assistant, action === 'minutes' || action === 'minutes/get' ? 'GET' : 'POST', action, body)
  }
  return meetingAction(service, action === 'state' || action === 'identity' ? 'GET' : 'POST', action, body)
}

/**
 * 注册会议 MCP 桥接路由；返回要传给内置 MCP worker 的环境变量。
 * 会议状态在内存里，worker 若自建实例会与主进程分裂，所以统一回调这里。
 */
export function registerMeetingMcpBridge (ctx: Context, service: MeetingService, assistant?: MeetingAssistant): Record<string, string> {
  const token = randomBytes(32).toString('hex')
  const dispose = ctx.webServer.register({
    kind: 'exact',
    path: MEETING_MCP_BRIDGE_PATH,
    auth: 'anonymous',
    handler: async (req, res) => {
      if ((req.method ?? '') !== 'POST') { send(res, 405, { error: 'POST only' }); return }
      if (!isLoopback(req)) { send(res, 403, { error: 'loopback only' }); return }
      if (!tokenMatches(req.headers['x-awbotdsh-mcp-token'], token)) { send(res, 401, { error: 'unauthorized' }); return }
      try {
        const body = await readJsonBody(req, 4 * 1024 * 1024) as Record<string, unknown>
        const action = typeof body.action === 'string' ? body.action : ''
        send(res, 200, { ok: true, result: await bridgeAction(service, action, body, assistant) })
      } catch (error) {
        const shaped = meetingErrorBody(error)
        send(res, 200, { ok: false, error: shaped.body.error, code: shaped.body.code })
      }
    },
  })
  ctx.effect(() => dispose)
  const reachable = ctx.webServer.host === '0.0.0.0' || ctx.webServer.host === '::' ? '127.0.0.1' : ctx.webServer.host
  return {
    AWBOT_MEETING_BRIDGE_URL: `${ctx.webServer.protocol}//${reachable}:${ctx.webServer.port ?? ''}${MEETING_MCP_BRIDGE_PATH}`,
    AWBOT_MEETING_BRIDGE_TOKEN: token,
  }
}

/**
 * 注册受邀者入口。路由本身匿名可达；每个动作都在服务层校验邀请码与会话令牌。
 * @param ctx - 宿主 Context；`webServer` 必须已注入。
 * @param service - 会议域服务。
 */
export function registerMeetingGuestRoutes (ctx: Context, service: MeetingService): void {
  const handler: WebRoute['handler'] = async (req, res) => {
    cors(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const url = new URL(req.url ?? '/', 'http://local')
    const action = url.pathname.slice(GUEST_PATH.length).replace(/^\/+/, '')
    try {
      if (req.method === 'GET') {
        if (action === 'poll') {
          send(res, 200, service.poll(url.searchParams.get('token'), url.searchParams.get('after')))
          return
        }
        if (action === 'hello') {
          send(res, 200, { ok: true })
          return
        }
        send(res, 404, { error: '接口不存在', code: 'meeting.not-found' })
        return
      }
      if (req.method !== 'POST') {
        send(res, 405, { error: '不支持的方法', code: 'meeting.method-not-allowed' })
        return
      }
      const body = await readBody(req)
      if (action === 'join') {
        send(res, 200, service.join({
          meetingId: textOf(body.meetingId),
          code: textOf(body.code),
          peerId: textOf(body.peerId),
          publicKey: textOf(body.publicKey),
          nonce: textOf(body.nonce),
          signature: textOf(body.signature),
          name: textOf(body.name),
          ip: remoteIp(req),
        }))
        return
      }
      const token = textOf(body.token)
      if (action === 'signal') {
        send(res, 200, service.signal(token, {
          toPeerId: textOf(body.toPeerId),
          kind: body.kind as 'offer' | 'answer' | 'ice' | 'leave',
          payload: body.payload,
        }))
        return
      }
      if (action === 'share') {
        send(res, 200, service.claimShare(token, body.on === true))
        return
      }
      if (action === 'leave') {
        send(res, 200, service.leave(token))
        return
      }
      send(res, 404, { error: '接口不存在', code: 'meeting.not-found' })
    } catch (error) {
      const shaped = meetingErrorBody(error)
      send(res, shaped.status, shaped.body)
    }
  }
  ctx.effect(() => {
    const unregister = ctx.webServer.register({
      kind: 'prefix',
      path: GUEST_PATH,
      auth: 'anonymous',
      handler,
    })
    // 只注销本入口；会议服务由 src/index.ts 装配处持有并释放，不在这里处置共享实例。
    return () => {
      unregister()
    }
  }, 'awbotdsh-intelligent-ecosystem: 会议受邀者入口')
}
