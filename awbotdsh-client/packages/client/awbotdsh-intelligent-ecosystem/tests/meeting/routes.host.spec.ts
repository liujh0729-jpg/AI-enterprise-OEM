import { generateKeyPairSync } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { describe, expect, it } from 'vitest'
import { NodeIdentity } from '../../src/p2p/identity.ts'
import { joinSignMessage, MeetingService } from '../../src/meeting/service.ts'
import { GUEST_PATH, MEETING_MCP_BRIDGE_PATH, registerMeetingGuestRoutes, registerMeetingMcpBridge } from '../../src/meeting/routes.ts'

type Handler = WebRoute['handler']

function identity (): NodeIdentity {
  const pair = generateKeyPairSync('ed25519')
  return NodeIdentity.fromPrivateKey(pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString())
}

function request (method: string, url: string, body?: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const payload = body === undefined ? [] : [JSON.stringify(body)]
  return Object.assign(Readable.from(payload), {
    method,
    url,
    headers,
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

function harness (service: MeetingService): { handler: Handler; route: WebRoute; dispose: () => void } {
  const routes: WebRoute[] = []
  const cleanups: Array<() => unknown> = []
  const ctx = new Context()
  Object.defineProperty(ctx, 'effect', { value: (callback: () => unknown) => { const cleanup = callback(); if (typeof cleanup === 'function') cleanups.push(cleanup as () => unknown); return () => {} } })
  ctx.provide('webServer', {
    register (route: WebRoute) { routes.push(route); return () => {} },
  } as never)
  registerMeetingGuestRoutes(ctx, service)
  const route = routes.find(item => item.path === GUEST_PATH)
  if (!route) throw new Error('guest route missing')
  return { handler: route.handler, route, dispose: () => { for (const cleanup of cleanups.reverse()) cleanup() } }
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

  it('限频按 TCP 对端地址计算，不采信可伪造的 x-forwarded-for', async () => {
    const service = new MeetingService({ identity: () => null, baseUrl: () => 'http://local' })
    const { handler } = harness(service)
    let last = reply()
    for (let attempt = 0; attempt < 11; attempt += 1) {
      last = reply()
      await handler(request('POST', GUEST_PATH + '/join', { meetingId: 'm', code: 'AAAAA-BBBBB', nonce: 'n' }, { 'x-forwarded-for': `1.2.3.${attempt}` }), last.res)
    }
    expect(last.status()).toBe(429)
    expect(last.json().code).toBe('meeting.rate-limited')
  })

  it('缺少令牌的轮询返回 401', async () => {
    const service = new MeetingService({ identity: () => null, baseUrl: () => 'http://local' })
    const { handler } = harness(service)
    const sent = reply()
    await handler(request('GET', `${GUEST_PATH}/poll?token=deadbeef`), sent.res)
    expect(sent.status()).toBe(401)
    expect(sent.json().code).toBe('meeting.unauthorized')
  })

  it('入口下线只注销路由，不释放共用的会议服务', async () => {
    const owner = identity()
    const service = new MeetingService({ identity: () => owner, baseUrl: () => 'http://local' })
    const { dispose } = harness(service)
    const meeting = (service.create('video', '会') as { meeting: { id: string } }).meeting
    dispose()
    // 主 meeting 路由仍持有同一实例：会议状态必须还在。
    expect((service.state() as { meeting: { id: string } | null }).meeting?.id).toBe(meeting.id)
  })
})

describe('会议 MCP 桥接', () => {
  function bridgeHarness (service: MeetingService): { handler: Handler; env: Record<string, string> } {
    const routes: WebRoute[] = []
    const ctx = new Context()
    Object.defineProperty(ctx, 'effect', { value: (callback: () => unknown) => { callback(); return () => {} } })
    ctx.provide('webServer', {
      host: '127.0.0.1',
      port: 8123,
      protocol: 'http://',
      register (route: WebRoute) { routes.push(route); return () => {} },
    } as never)
    const env = registerMeetingMcpBridge(ctx, service)
    const route = routes.find(item => item.path === MEETING_MCP_BRIDGE_PATH)
    if (!route) throw new Error('bridge route missing')
    return { handler: route.handler, env }
  }

  function bridgeRequest (token: string, body: unknown): IncomingMessage {
    return Object.assign(Readable.from([JSON.stringify(body)]), {
      method: 'POST',
      url: MEETING_MCP_BRIDGE_PATH,
      headers: { 'x-awbotdsh-mcp-token': token },
      socket: { remoteAddress: '127.0.0.1' },
    }) as unknown as IncomingMessage
  }

  it('令牌正确时在同一会议实例上执行主持人动作', async () => {
    const owner = identity()
    const service = new MeetingService({ identity: () => owner, baseUrl: () => 'http://local' })
    const { handler, env } = bridgeHarness(service)
    const sent = reply()
    await handler(bridgeRequest(env.AWBOT_MEETING_BRIDGE_TOKEN!, { action: 'create', type: 'voice', title: '桥接会议' }), sent.res)
    const body = sent.json() as { ok: boolean; result: { meeting: { title: string } } }
    expect(body.ok).toBe(true)
    expect(body.result.meeting.title).toBe('桥接会议')
    // 主进程同一实例可见。
    expect((service.state() as { meeting: { title: string } }).meeting.title).toBe('桥接会议')
  })

  it('错误令牌与非回环来源都被拒绝', async () => {
    const service = new MeetingService({ identity: () => identity(), baseUrl: () => 'http://local' })
    const { handler, env } = bridgeHarness(service)
    const badToken = reply()
    await handler(bridgeRequest('wrong-token', { action: 'state' }), badToken.res)
    expect(badToken.status()).toBe(401)
    const remote = reply()
    const req = Object.assign(bridgeRequest(env.AWBOT_MEETING_BRIDGE_TOKEN!, { action: 'state' }), { socket: { remoteAddress: '10.1.1.1' } })
    await handler(req, remote.res)
    expect(remote.status()).toBe(403)
  })
})
