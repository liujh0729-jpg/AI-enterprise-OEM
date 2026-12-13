/**
 * 会议域路由：主持人动作挂在 `/api/intelligent-work/meeting/*`（宿主所有者鉴权），
 * 受邀者动作单独挂在 `/api/awbotdsh-meeting/*`（匿名可达 + 会话令牌，跨机加入经 CORS）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/meeting/routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { readJsonBody } from '@aipdd/dsh-awbotdsh-host-kit'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { MeetingError, MeetingService } from './service.ts'

/** 受邀者入口：必须匿名可达，凭邀请码与会话令牌鉴权。 */
export const GUEST_PATH = '/api/awbotdsh-meeting'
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
  if (error instanceof MeetingError) {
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
export async function meetingAction (service: MeetingService, method: 'GET' | 'POST', action: string, body: Record<string, unknown>): Promise<unknown> {
  if (method === 'GET') {
    if (action === 'state') return service.state()
    if (action === 'identity') return service.localIdentity()
    throw new MeetingError('meeting.not-started', '接口不存在', 404)
  }
  if (action === 'create') return service.create(textOf(body.type), body.title, body.iceServers)
  if (action === 'invite') return service.invite()
  if (action === 'revoke') return service.revoke(body.inviteId)
  if (action === 'join-self') return service.joinSelf(body.name)
  if (action === 'kick') return service.kick(body.peerId)
  if (action === 'end') return service.end()
  if (action === 'sign') return service.signJoin(body.meetingId, body.code, body.nonce)
  throw new MeetingError('meeting.not-started', '接口不存在', 404)
}

function remoteIp (req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for']
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded
  const value = (typeof first === 'string' ? first.split(',')[0] : '')?.trim()
  return value || req.socket.remoteAddress || 'unknown'
}

async function readBody (req: IncomingMessage): Promise<Record<string, unknown>> {
  return await readJsonBody(req, GUEST_BODY_LIMIT)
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
    if (!service) {
      send(res, 503, { error: '会议服务未启动', code: 'meeting.not-started' })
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
    return () => {
      unregister()
      service.dispose()
    }
  }, 'awbotdsh-intelligent-ecosystem: 会议受邀者入口')
}
