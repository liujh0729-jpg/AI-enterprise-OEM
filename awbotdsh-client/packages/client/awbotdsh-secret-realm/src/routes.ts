/**
 * 本机面板 API：只允许宿主 owner 访问；联网访客路由在后续阶段接入。
 * @module @aipdd/dsh-awbotdsh-secret-realm/routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { RealmError, type RealmService } from './service.ts'

const PATH = '/api/awbotdsh/secret-realm'
const VISIT_PATH = '/api/awbotdsh/secret-realm/visit'
const ENVOY_PATH = '/api/awbotdsh/secret-realm/envoy'
const ROOM_JOIN_PATH = '/api/awbotdsh/secret-realm/room/join'
const ROOM_ACTION_PATH = '/api/awbotdsh/secret-realm/room/action'
const ROOM_STATE_PATH = '/api/awbotdsh/secret-realm/room/state'
const MAX_BODY = 64 * 1024
const VISIT_RATE_LIMIT = 30
const VISIT_RATE_WINDOW_MS = 60 * 1000
const visitRate = new Map<string, { count: number; resetAt: number }>()

function visitAllowed(ip: string): boolean {
  const now = Date.now()
  const entry = visitRate.get(ip)
  if (!entry || entry.resetAt <= now) {
    visitRate.set(ip, { count: 1, resetAt: now + VISIT_RATE_WINDOW_MS })
    return true
  }
  if (entry.count >= VISIT_RATE_LIMIT) return false
  entry.count += 1
  return true
}

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

function sendError(res: ServerResponse, error: unknown): void {
  if (error instanceof RealmError) {
    const status = error.code === 'ECOSYSTEM_REQUIRED' || error.code === 'ECOSYSTEM_INCOMPATIBLE' || error.code === 'WORLD_CLOSED'
      ? 503
      : error.code === 'INVITE_INVALID' || error.code === 'RECIPROCITY_REQUIRED' || error.code === 'ROOM_FORBIDDEN'
        ? 403
        : error.code === 'VISIT_FAILED' || error.code === 'ENVOY_FAILED' || error.code === 'ROOM_FAILED' ? 502 : 400
    send(res, status, { error: error.message, code: error.code })
    return
  }
  const message = error instanceof Error ? error.message : String(error)
  send(res, 500, { error: message, code: 'REALM_FAILED' })
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk as Uint8Array)
    size += buffer.length
    if (size > MAX_BODY) throw new RealmError('REALM_BAD_REQUEST', '请求内容超过 64KB')
    chunks.push(buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf8') || '{}'
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RealmError('REALM_BAD_REQUEST', '请求 JSON 无效')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new RealmError('REALM_BAD_REQUEST', '请求体必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

async function dispatch(service: RealmService, body: Record<string, unknown>): Promise<unknown> {
  const action = text(body.action) || 'status'
  if (action === 'status') return await service.status()
  if (service.dependencyProblem) {
    throw new RealmError(service.dependencyProblem.code, service.dependencyProblem.message)
  }
  if (action === 'next-day') return await service.nextDay()
  if (action === 'expedition-start') return await service.startExpedition()
  if (action === 'expedition-get') {
    const id = text(body.expeditionId)
    if (!id) throw new RealmError('REALM_BAD_REQUEST', '缺少 expeditionId')
    return await service.expedition(id)
  }
  if (action === 'expedition-choice') {
    const id = text(body.expeditionId)
    const choiceId = text(body.choiceId)
    if (!id || !choiceId) throw new RealmError('REALM_BAD_REQUEST', '缺少 expeditionId 或 choiceId')
    const characterId = text(body.characterId) || undefined
    return await service.choose(id, choiceId, characterId)
  }
  if (action === 'invite-create') return await service.invite()
  if (action === 'world-publish') return await service.publishRealm()
  if (action === 'world-share') return await service.shareToWorld({ title: text(body.title), body: text(body.body) })
  if (action === 'packs-sync') return await service.syncPacks()
  if (action === 'friends-list') return await service.friends()
  if (action === 'data-export') return await service.exportData()
  if (action === 'data-import') return await service.importData(body.data)
  if (action === 'outbox-retry') return await service.retryOutbox()
  if (action === 'friend-remove') {
    const realmId = text(body.realmId)
    if (!realmId) throw new RealmError('REALM_BAD_REQUEST', '缺少 realmId')
    return await service.removeFriend(realmId)
  }
  if (action === 'world-search') {
    const keyword = text(body.keyword)
    if (!keyword) throw new RealmError('REALM_BAD_REQUEST', '缺少搜索关键词')
    return await service.searchWorlds(keyword)
  }
  if (action === 'visit') {
    const code = text(body.code)
    if (!code) throw new RealmError('REALM_BAD_REQUEST', '缺少邀请码')
    return await service.visit(code)
  }
  if (action === 'envoy-send') {
    const characterId = text(body.characterId)
    const code = text(body.code)
    if (!characterId || !code) throw new RealmError('REALM_BAD_REQUEST', '缺少灵契者或邀请码')
    return await service.sendEnvoy({ characterId, code, message: text(body.message), gift: text(body.gift) })
  }
  if (action === 'room-create') return await service.createRoom()
  if (action === 'room-state') {
    const roomId = text(body.roomId)
    if (!roomId) throw new RealmError('REALM_BAD_REQUEST', '缺少 roomId')
    return await service.hostRoomState(roomId)
  }
  if (action === 'room-act') {
    const roomId = text(body.roomId)
    const choiceId = text(body.choiceId)
    if (!roomId || !choiceId) throw new RealmError('REALM_BAD_REQUEST', '缺少 roomId 或 choiceId')
    return await service.hostRoomAct(roomId, choiceId)
  }
  if (action === 'room-join') {
    const code = text(body.code)
    if (!code) throw new RealmError('REALM_BAD_REQUEST', '缺少组队邀请码')
    return await service.joinRemoteRoom(code)
  }
  if (action === 'room-remote-act') {
    const roomId = text(body.roomId)
    const choiceId = text(body.choiceId)
    if (!roomId || !choiceId) throw new RealmError('REALM_BAD_REQUEST', '缺少 roomId 或 choiceId')
    return await service.remoteRoomAct(roomId, choiceId)
  }
  if (action === 'room-takeover') {
    const roomId = text(body.roomId)
    if (!roomId) throw new RealmError('REALM_BAD_REQUEST', '缺少 roomId')
    return await service.takeoverRoom(roomId)
  }
  if (action === 'room-remote-state') {
    const roomId = text(body.roomId)
    if (!roomId) throw new RealmError('REALM_BAD_REQUEST', '缺少 roomId')
    return await service.remoteRoomState(roomId)
  }
  throw new RealmError('REALM_BAD_REQUEST', `未知操作：${action}`)
}

/**
 * 注册本机 API。
 * @param ctx - 宿主 Context；webServer 必须已注入。
 * @param service - 秘境奇遇服务。
 */
export function registerRealmRoutes(ctx: Context, service: RealmService): void {
  const route: WebRoute = {
    kind: 'exact',
    path: PATH,
    auth: 'required',
    handler: async (req: IncomingMessage, res: ServerResponse, peer?: Peer) => {
      if (peer?.principal.kind !== 'owner') {
        send(res, 403, { error: '仅宿主所有者可访问秘境奇遇', code: 'REALM_FORBIDDEN' })
        return
      }
      try {
        if (req.method === 'GET') {
          send(res, 200, { result: await service.status() })
          return
        }
        if (req.method !== 'POST') {
          send(res, 405, { error: '只支持 GET/POST', code: 'REALM_METHOD' })
          return
        }
        const body = await readBody(req)
        send(res, 200, { result: await dispatch(service, body) })
      } catch (error) {
        sendError(res, error)
      }
    },
  }
  const visitRoute: WebRoute = {
    kind: 'exact',
    path: VISIT_PATH,
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'GET') {
        send(res, 405, { error: '只支持 GET', code: 'REALM_METHOD' })
        return
      }
      const ip = req.socket.remoteAddress ?? 'unknown'
      if (!visitAllowed(ip)) {
        send(res, 429, { error: '拜访过于频繁，请稍后再试', code: 'VISIT_RATE_LIMITED' })
        return
      }
      const url = new URL(req.url ?? '/', 'http://realm.local')
      const code = (url.searchParams.get('code') ?? '').trim()
      if (!code || code.length > 4096) {
        send(res, 400, { error: '缺少或非法的邀请码', code: 'INVITE_INVALID' })
        return
      }
      try {
        send(res, 200, await service.redeemInvite(code))
      } catch (error) {
        sendError(res, error)
      }
    },
  }
  const envoyRoute: WebRoute = {
    kind: 'exact',
    path: ENVOY_PATH,
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST') {
        send(res, 405, { error: '只支持 POST', code: 'REALM_METHOD' })
        return
      }
      const ip = req.socket.remoteAddress ?? 'unknown'
      if (!visitAllowed(ip)) {
        send(res, 429, { error: '灵使来访过于频繁，请稍后再试', code: 'VISIT_RATE_LIMITED' })
        return
      }
      try {
        const body = await readBody(req)
        const code = text(body.code)
        if (!code) throw new RealmError('REALM_BAD_REQUEST', '缺少邀请码')
        send(res, 200, await service.receiveEnvoy(code, body.envoy))
      } catch (error) {
        sendError(res, error)
      }
    },
  }
  const roomJoinRoute: WebRoute = {
    kind: 'exact',
    path: ROOM_JOIN_PATH,
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST') {
        send(res, 405, { error: '只支持 POST', code: 'REALM_METHOD' })
        return
      }
      const ip = req.socket.remoteAddress ?? 'unknown'
      if (!visitAllowed(ip)) {
        send(res, 429, { error: '入房请求过于频繁', code: 'VISIT_RATE_LIMITED' })
        return
      }
      try {
        const body = await readBody(req)
        const code = text(body.code)
        if (!code) throw new RealmError('REALM_BAD_REQUEST', '缺少组队邀请码')
        send(res, 200, await service.acceptRoomJoin(code))
      } catch (error) {
        sendError(res, error)
      }
    },
  }
  const roomStateRoute: WebRoute = {
    kind: 'exact',
    path: ROOM_STATE_PATH,
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST') {
        send(res, 405, { error: '只支持 POST', code: 'REALM_METHOD' })
        return
      }
      const ip = req.socket.remoteAddress ?? 'unknown'
      if (!visitAllowed(ip)) {
        send(res, 429, { error: '刷新请求过于频繁', code: 'VISIT_RATE_LIMITED' })
        return
      }
      try {
        const body = await readBody(req)
        const roomId = text(body.roomId)
        const token = text(body.token)
        if (!roomId || !token) throw new RealmError('REALM_BAD_REQUEST', '缺少 roomId / token')
        send(res, 200, await service.acceptRoomState(roomId, token))
      } catch (error) {
        sendError(res, error)
      }
    },
  }
  const roomActionRoute: WebRoute = {
    kind: 'exact',
    path: ROOM_ACTION_PATH,
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST') {
        send(res, 405, { error: '只支持 POST', code: 'REALM_METHOD' })
        return
      }
      const ip = req.socket.remoteAddress ?? 'unknown'
      if (!visitAllowed(ip)) {
        send(res, 429, { error: '行动请求过于频繁', code: 'VISIT_RATE_LIMITED' })
        return
      }
      try {
        const body = await readBody(req)
        const roomId = text(body.roomId)
        const token = text(body.token)
        const choiceId = text(body.choiceId)
        if (!roomId || !token || !choiceId) throw new RealmError('REALM_BAD_REQUEST', '缺少 roomId / token / choiceId')
        send(res, 200, await service.acceptRoomAction(roomId, token, choiceId))
      } catch (error) {
        sendError(res, error)
      }
    },
  }
  ctx.effect(() => ctx.webServer.register(route))
  ctx.effect(() => ctx.webServer.register(visitRoute))
  ctx.effect(() => ctx.webServer.register(envoyRoute))
  ctx.effect(() => ctx.webServer.register(roomJoinRoute))
  ctx.effect(() => ctx.webServer.register(roomStateRoute))
  ctx.effect(() => ctx.webServer.register(roomActionRoute))
}
