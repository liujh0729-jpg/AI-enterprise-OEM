/**
 * 房间票据签发：只有小世界管理员可以为指定房间签发一次性入房票据。
 * 票据由插件级 TicketService 签发，作用域固定 `room`，应用无法自行签发。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/apps/tickets-route
 */
import type { ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { TicketService } from '../core/tickets.ts'
import { appendAudit } from '../core/audit.ts'

const PATH = '/api/awbotdsh/ecosystem/rooms/ticket'
const ROOM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

export function registerRoomTicketRoutes(ctx: Context, auditFile?: string): void {
  const route: WebRoute = {
    kind: 'exact',
    path: PATH,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (peer?.principal.kind !== 'owner') {
        send(res, 403, { error: '仅小世界管理员可签发房间票据', code: 'rooms.forbidden' })
        return
      }
      if (req.method !== 'POST') {
        send(res, 405, { error: '不支持的方法', code: 'rooms.method' })
        return
      }
      try {
        const tickets = ctx.get('awbotdshTickets') as TicketService | undefined
        if (!tickets) {
          send(res, 503, { error: '票据服务尚未就绪', code: 'rooms.unavailable' })
          return
        }
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
        const roomId = typeof body.roomId === 'string' ? body.roomId.trim() : ''
        if (!ROOM_ID.test(roomId)) {
          send(res, 400, { error: '房间标识不合法', code: 'rooms.room-invalid' })
          return
        }
        const ttlRaw = Number(body.ttlSec)
        const ttlSec = Number.isFinite(ttlRaw) ? Math.min(3600, Math.max(60, Math.floor(ttlRaw))) : 300
        const ticket = tickets.issue('room', roomId, ttlSec)
        await appendAudit(auditFile, { action: 'room-ticket', roomId, ttlSec }).catch(() => undefined)
        send(res, 200, { ticket, roomId, expiresAt: Date.now() + ttlSec * 1000 })
      } catch (error) {
        send(res, 400, {
          error: error instanceof Error ? error.message : '签发失败',
          code: 'rooms.failed',
        })
      }
    },
  }
  ctx.effect(() => ctx.webServer.register(route))
}
