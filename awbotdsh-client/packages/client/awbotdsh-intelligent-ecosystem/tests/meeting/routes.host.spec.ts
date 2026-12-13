import { generateKeyPairSync } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { describe, expect, it } from 'vitest'
import { NodeIdentity } from '../../src/p2p/identity.ts'
import { joinSignMessage, MeetingService } from '../../src/meeting/service.ts'
import { GUEST_PATH, registerMeetingGuestRoutes } from '../../src/meeting/routes.ts'

type Handler = WebRoute['handler']

function identity (): NodeIdentity {
  const pair = generateKeyPairSync('ed25519')
  return NodeIdentity.fromPrivateKey(pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString())
}

function request (method: string, url: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? [] : [JSON.stringify(body)]
  return Object.assign(Readable.from(payload), {
    method,
    url,
    headers: {},
    socket: { remoteAddress: '10.1.1.1' },
  }) as IncomingMessage
}

interface Reply {
  res: ServerResponse
  status: () => number
  text: () => string
  headers: () => Record<string, string>
  json: () => Record<string, unknown>
}

function reply (): Reply {
  let status = 0
  let text = ''
  const heads: Record<string, string> = {}
  const res = {
    setHeader (name: string, value: string) { heads[name.toLowerCase()] = value },
    writeHead (code: number, headers?: Record<string, string>) {
      status = code
      Object.assign(heads, Object.fromEntries(Object.entries(headers ?? {}).map(([key, value]) => [key.toLowerCase(), value])))
      return this
    },
    end (chunk?: string) {
      text += chunk ?? ''
      return this
    },
  } as unknown as ServerResponse
  return { res, status: () => status, text: () => text, headers: () => heads, json: () => JSON.parse(text) as Record<string, unknown> }
}

function harness (service: MeetingService): { handler: Handler; route: WebRoute } {
  const routes: WebRoute[] = []
  const ctx = new Context()
  Object.defineProperty(ctx, 'effect', { value: (callback: () => unknown) => { callback(); return () => {} } })
  ctx.provide('webServer', {
    register (route: WebRoute) { routes.push(route); return () => {} },
  } as never)
  registerMeetingGuestRoutes(ctx, service)
  const route = routes.find(item => item.path === GUEST_PATH)
  if (!route) throw new Error('guest route missing')
  return { handler: route.handler, route }
}

describe('会议受邀者入口', () => {
  it('匿名可达，预检返回 CORS 与 204', async () => {
    const service = new MeetingService({ identity: () => null, baseUrl: () => 'http://local' })
    const { handler, route } = harness(service)
    expect(route.auth).toBe('anonymous')
    const sent = reply()
    await handler(request('OPTIONS', GUEST_PATH + '/join'), sent.res)
    expect(sent.status()).toBe(204)
    expect(sent.headers()['access-control-allow-origin']).toBe('*')
    expect(sent.headers()['access-control-allow-methods']).toContain('POST')
  })

  it('无效邀请码返回结构化错误与 CORS', async () => {
    const owner = identity()
    const service = new MeetingService({ identity: () => owner, baseUrl: () => 'http://local' })
    const { handler } = harness(service)
    const meeting = (service.create('video', '会') as { meeting: { id: string } }).meeting
    const guest = identity()
    const sent = reply()
    await handler(request('POST', GUEST_PATH + '/join', {
      meetingId: meeting.id,
      code: 'AAAAA-BBBBB',
      peerId: guest.peerId,
      publicKey: guest.publicKeyBase64,
      nonce: 'n1',
      signature: guest.sign(joinSignMessage(meeting.id, 'AAAAA-BBBBB', 'n1')),
    }), sent.res)
    expect(sent.status()).toBe(403)
    expect(sent.json().code).toBe('meeting.invite-invalid')
    expect(sent.headers()['access-control-allow-origin']).toBe('*')
  })

  it('受邀者可以经该入口入会并轮询', async () => {
    const owner = identity()
    const service = new MeetingService({ identity: () => owner, baseUrl: () => 'http://local' })
    const { handler } = harness(service)
    const meeting = (service.create('video', '会') as { meeting: { id: string } }).meeting
    const code = service.invite().code
    const guest = identity()
    const joined = reply()
    await handler(request('POST', GUEST_PATH + '/join', {
      meetingId: meeting.id,
      code,
      peerId: guest.peerId,
      publicKey: guest.publicKeyBase64,
      nonce: 'n2',
      signature: guest.sign(joinSignMessage(meeting.id, code, 'n2')),
      name: '受邀者',
    }), joined.res)
    expect(joined.status()).toBe(200)
    const token = joined.json().token as string
    expect(token).toMatch(/^[0-9a-f]{64}$/)

    const polled = reply()
    await handler(request('GET', `${GUEST_PATH}/poll?token=${token}&after=0`), polled.res)
    expect(polled.status()).toBe(200)
    expect((polled.json().self as { peerId: string }).peerId).toBe(guest.peerId)
  })

  it('缺少令牌的轮询返回 401', async () => {
    const service = new MeetingService({ identity: () => null, baseUrl: () => 'http://local' })
    const { handler } = harness(service)
    const sent = reply()
    await handler(request('GET', `${GUEST_PATH}/poll?token=deadbeef`), sent.res)
    expect(sent.status()).toBe(401)
    expect(sent.json().code).toBe('meeting.unauthorized')
  })
})
