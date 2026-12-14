import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { describe, expect, it, vi } from 'vitest'
import { registerRoomTicketRoutes } from '../../src/apps/tickets-route.ts'
import type { TicketService } from '../../src/core/tickets.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

function request(body?: unknown): IncomingMessage {
  const payload = body === undefined ? [] : [JSON.stringify(body)]
  return Object.assign(Readable.from(payload), { method: 'POST', url: '/api/awbotdsh/ecosystem/rooms/ticket', headers: {} }) as IncomingMessage
}

function peer(kind?: string): Peer {
  return kind === undefined ? undefined : { principal: { kind } } as unknown as Peer
}

function reply() {
  let status = 0
  let text = ''
  const res = {
    writeHead(code: number) { status = code; return this },
    end(chunk?: string) { text += chunk ?? ''; return this },
  } as unknown as ServerResponse
  return { res, status: () => status, json: () => JSON.parse(text) as Record<string, unknown> }
}

function harness(tickets?: TicketService, auditFile?: string): Handler {
  const routes = new Map<string, WebRoute>()
  const ctx = new Context()
  Object.defineProperty(ctx, 'effect', { value: (callback: () => unknown) => { callback(); return () => {} } })
  Object.defineProperty(ctx, 'webServer', {
    value: { register: (route: WebRoute) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
  })
  Object.defineProperty(ctx, 'get', { value: (name: string) => (name === 'awbotdshTickets' ? tickets : undefined) })
  registerRoomTicketRoutes(ctx, auditFile)
  const handler = routes.get('/api/awbotdsh/ecosystem/rooms/ticket')?.handler
  if (!handler) throw new Error('route missing')
  return handler
}

function tickets(): TicketService {
  return { issue: vi.fn(() => 'signed-ticket') } as unknown as TicketService
}

describe('房间票据路由', () => {
  it('owner 为合法房间签发票据', async () => {
    const handler = harness(tickets())
    const res = reply()
    await handler(request({ roomId: 'room-1', ttlSec: 600 }), res.res, peer('owner'))
    expect(res.status()).toBe(200)
    expect(res.json()).toMatchObject({ ticket: 'signed-ticket', roomId: 'room-1' })
  })

  it('拒绝非 owner 与非法房间标识', async () => {
    const handler = harness(tickets())
    const denied = reply()
    await handler(request({ roomId: 'room-1' }), denied.res, peer('guest'))
    expect(denied.status()).toBe(403)

    const bad = reply()
    await handler(request({ roomId: '../room' }), bad.res, peer('owner'))
    expect(bad.status()).toBe(400)
  })

  it('签发写入审计', async () => {
    const { mkdtemp, readFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const path = await import('node:path')
    const root = await mkdtemp(path.join(tmpdir(), 'ec-room-ticket-'))
    const auditFile = path.join(root, 'audit.jsonl')
    const handler = harness(tickets(), auditFile)
    const res = reply()
    await handler(request({ roomId: 'room-1' }), res.res, peer('owner'))
    const row = JSON.parse((await readFile(auditFile, 'utf8')).trim()) as { action: string; roomId: string }
    expect(row).toMatchObject({ action: 'room-ticket', roomId: 'room-1' })
    await rm(root, { recursive: true, force: true })
  })

  it('票据服务缺失时返回 503', async () => {
    const handler = harness(undefined)
    const res = reply()
    await handler(request({ roomId: 'room-1' }), res.res, peer('owner'))
    expect(res.status()).toBe(503)
  })
})
