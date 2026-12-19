import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { describe, expect, it, vi } from 'vitest'
import { registerWorldRoutes } from '../../src/world/routes.ts'
import { WorldError, type WorldHome, type WorldSessionLike } from '../../src/world/session.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

const HOME: WorldHome = {
  name: '小世界',
  visibility: 'PUBLIC',
  contents: [],
  gallery: [],
  files: [],
  channels: [],
  chats: [],
  live: { active: false, supported: false },
}

/** 请求体按需给出：字符串原样发送（用于无效 JSON），对象序列化。 */
function request (method: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? [] : [typeof body === 'string' ? body : JSON.stringify(body)]
  return Object.assign(Readable.from(payload), { method, url: '/api/awbotdsh/small-world', headers: {} }) as IncomingMessage
}

function peer (kind?: string): Peer {
  return kind === undefined ? undefined : { principal: { kind } } as unknown as Peer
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
  let heads: Record<string, string> = {}
  const res = {
    writeHead (code: number, headers?: Record<string, string>) {
      status = code
      heads = headers ?? {}
      return this
    },
    end (chunk?: string) {
      text += chunk ?? ''
      return this
    },
  } as unknown as ServerResponse
  return { res, status: () => status, text: () => text, headers: () => heads, json: () => JSON.parse(text) as Record<string, unknown> }
}

interface Harness {
  routes: Map<string, WebRoute>
  dispose: () => void
}

/** 用真实 Context 收路由表：effect 立即执行并记下拆除函数，webServer 只做内存注册。 */
function harness (session: WorldSessionLike): Harness {
  const routes = new Map<string, WebRoute>()
  let teardown: (() => void) | undefined
  const ctx = new Context()
  Object.defineProperty(ctx, 'effect', {
    value: (callback: () => unknown) => {
      const disposer = callback()
      teardown = typeof disposer === 'function' ? disposer as () => void : undefined
      return () => {}
    },
  })
  ctx.provide('webServer', {
    register (route: WebRoute) {
      routes.set(route.path, route)
      return () => { routes.delete(route.path) }
    },
  } as never)
  registerWorldRoutes(ctx, session)
  return { routes, dispose: () => { teardown?.() } }
}

type Calls = Record<'init' | 'status' | 'home' | 'social' | 'liveObs' | 'open' | 'diagnose' | 'shutdown', ReturnType<typeof vi.fn>>

/** 内存会话：不加载上游 runtime，动作结果全部由用例给定。 */
function mockSession (overrides: Partial<WorldSessionLike> = {}): { session: WorldSessionLike; calls: Calls } {
  const calls = {
    init: vi.fn(async () => undefined),
    status: vi.fn(() => ({ open: false, state: 'closed' })),
    home: vi.fn(async () => HOME),
    social: vi.fn(async () => ({ ok: true })),
    liveObs: vi.fn(async () => ({ whipUrl: 'http://[2001:db8::1]:17630/api/live/whip?token=t' })),
    open: vi.fn(async () => ({ open: true })),
    diagnose: vi.fn(async () => ({ ready: true })),
    shutdown: vi.fn(async () => undefined),
  }
  // 上游 runtime 未加载：路由只用下面这几个动作，其余成员不参与本套用例。
  return { session: { available: true, ...calls, ...overrides } as never, calls }
}

function apiOf (harnessed: Harness): Handler {
  const route = harnessed.routes.get('/api/awbotdsh/small-world')
  if (!route) throw new Error('world api route missing')
  return route.handler
}

function visitorOf (harnessed: Harness): Handler {
  const route = harnessed.routes.get('/world')
  if (!route) throw new Error('world visitor route missing')
  return route.handler
}

describe('world routes: registration', () => {
  it('registers the legacy api path and the visitor entry for the owner only', () => {
    const { session } = mockSession()
    const harnessed = harness(session)
    const api = harnessed.routes.get('/api/awbotdsh/small-world')
    const visitor = harnessed.routes.get('/world')
    expect(api).toMatchObject({ kind: 'exact', path: '/api/awbotdsh/small-world', auth: 'required' })
    expect(visitor).toMatchObject({ kind: 'exact', path: '/world', auth: 'required' })
  })

  it('unregisters both routes and shuts the session down on effect disposal', () => {
    const { session, calls } = mockSession()
    const harnessed = harness(session)
    expect(harnessed.routes.size).toBe(2)
    harnessed.dispose()
    expect(harnessed.routes.size).toBe(0)
    expect(calls.shutdown).toHaveBeenCalledTimes(1)
  })
})

describe('world routes: authorization', () => {
  it.each([undefined, peer('guest'), peer('device')])('denies non-owner before touching the session', async (denied) => {
    const { session, calls } = mockSession()
    const handler = apiOf(harness(session))
    const response = reply()
    await handler(request('GET'), response.res, denied)
    expect(response.status()).toBe(403)
    expect(response.json()).toEqual({ error: '仅宿主所有者可访问世界域', code: 'world.forbidden' })
    expect(calls.init).not.toHaveBeenCalled()
    expect(calls.status).not.toHaveBeenCalled()
  })

  it('denies a guest on the visitor page', async () => {
    const { session } = mockSession()
    const response = reply()
    await visitorOf(harness(session))(request('GET'), response.res, peer('guest'))
    expect(response.status()).toBe(403)
    expect(response.json().code).toBe('world.forbidden')
  })

  it('refuses requests while the session is closing', async () => {
    const { session, calls } = mockSession({ available: false })
    const response = reply()
    await apiOf(harness(session))(request('GET'), response.res, peer('owner'))
    expect(response.status()).toBe(503)
    expect(response.json()).toEqual({ error: '世界域正在关闭', code: 'world.closing' })
    expect(calls.init).not.toHaveBeenCalled()
  })
})

describe('world routes: methods and status', () => {
  it('initializes once and returns the session status', async () => {
    const { session, calls } = mockSession()
    const handler = apiOf(harness(session))
    const response = reply()
    await handler(request('GET'), response.res, peer('owner'))
    expect(response.status()).toBe(200)
    expect(response.json()).toEqual({ status: { open: false, state: 'closed' } })
    expect(calls.init).toHaveBeenCalledTimes(1)
    expect(calls.status).toHaveBeenCalledTimes(1)
  })

  it.each(['PUT', 'DELETE', 'PATCH'])('rejects %s with 405', async (method) => {
    const { session, calls } = mockSession()
    const response = reply()
    await apiOf(harness(session))(request(method), response.res, peer('owner'))
    expect(response.status()).toBe(405)
    expect(response.json()).toEqual({ error: '不支持的方法', code: 'world.method-not-allowed' })
    expect(calls.home).not.toHaveBeenCalled()
  })

  it('serves the visitor placeholder as html to the owner', async () => {
    const { session } = mockSession()
    const response = reply()
    await visitorOf(harness(session))(request('GET'), response.res, peer('owner'))
    expect(response.status()).toBe(200)
    expect(response.text()).toContain('小世界')
  })

  it('rejects a non-GET visitor request', async () => {
    const { session } = mockSession()
    const response = reply()
    await visitorOf(harness(session))(request('POST'), response.res, peer('owner'))
    expect(response.status()).toBe(405)
    expect(response.json().code).toBe('world.method-not-allowed')
  })
})

describe('world routes: action dispatch', () => {
  it('dispatches home', async () => {
    const { session, calls } = mockSession()
    const response = reply()
    await apiOf(harness(session))(request('POST', { action: 'home' }), response.res, peer('owner'))
    expect(response.status()).toBe(200)
    expect(response.json()).toEqual({ result: HOME })
    expect(calls.home).toHaveBeenCalledTimes(1)
  })

  it('dispatches social with the whole body as input', async () => {
    const { session, calls } = mockSession()
    const body = { action: 'social', socialAction: 'listChannels' }
    const response = reply()
    await apiOf(harness(session))(request('POST', body), response.res, peer('owner'))
    expect(response.status()).toBe(200)
    expect(response.json()).toEqual({ result: { ok: true } })
    expect(calls.social).toHaveBeenCalledWith('listChannels', body)
  })

  it('dispatches live-obs with and without a host', async () => {
    const withHost = mockSession()
    const hostResponse = reply()
    await apiOf(harness(withHost.session))(request('POST', { action: 'live-obs', host: '2001:db8::1' }), hostResponse.res, peer('owner'))
    expect(hostResponse.status()).toBe(200)
    expect(withHost.calls.liveObs).toHaveBeenCalledWith({ host: '2001:db8::1' })

    const withoutHost = mockSession()
    const bareResponse = reply()
    await apiOf(harness(withoutHost.session))(request('POST', { action: 'live-obs' }), bareResponse.res, peer('owner'))
    expect(bareResponse.status()).toBe(200)
    expect(withoutHost.calls.liveObs).toHaveBeenCalledWith({})
  })

  it('rejects social without a socialAction', async () => {
    const { session, calls } = mockSession()
    const response = reply()
    await apiOf(harness(session))(request('POST', { action: 'social' }), response.res, peer('owner'))
    expect(response.status()).toBe(400)
    expect(response.json()).toEqual({ error: 'social 操作需要 socialAction', code: 'world.social-action-required' })
    expect(calls.social).not.toHaveBeenCalled()
  })

  it('rejects a missing action', async () => {
    const { session } = mockSession()
    const response = reply()
    await apiOf(harness(session))(request('POST', { socialAction: 'listChannels' }), response.res, peer('owner'))
    expect(response.status()).toBe(400)
    expect(response.json().code).toBe('world.action-missing')
  })

  it('rejects an unknown action by code', async () => {
    const { session, calls } = mockSession()
    const response = reply()
    await apiOf(harness(session))(request('POST', { action: 'small-world:unknown-op' }), response.res, peer('owner'))
    expect(response.status()).toBe(400)
    expect(response.json()).toEqual({ error: '未知操作：small-world:unknown-op', code: 'world.action-unknown' })
    expect(calls.home).not.toHaveBeenCalled()
  })

  it('maps legacy small-world action ids to the world handlers', async () => {
    const { session, calls } = mockSession()
    const api = apiOf(harness(session))

    const home = reply()
    await api(request('POST', { action: 'small-world:home' }), home.res, peer('owner'))
    expect(home.status()).toBe(200)
    expect(calls.home).toHaveBeenCalledTimes(1)

    const social = reply()
    await api(request('POST', { action: 'small-world:social', socialAction: 'channel-list' }), social.res, peer('owner'))
    expect(social.status()).toBe(200)
    expect(calls.social).toHaveBeenCalledWith('channel-list', expect.anything())
  })

  it('dispatches settings actions to the session', async () => {
    const base = mockSession()
    const setVisibility = vi.fn(async () => ({ ok: true }))
    const session = { ...base.session, setVisibility } as unknown as WorldSessionLike
    const response = reply()
    await apiOf(harness(session))(request('POST', { action: 'visibility', visibility: 'PUBLIC' }), response.res, peer('owner'))
    expect(response.status()).toBe(200)
    expect(setVisibility).toHaveBeenCalledWith('PUBLIC')
  })

  it('redirects the visitor entry to the open runtime site on a private http address', async () => {
    const { session } = mockSession({ status: vi.fn(() => ({ open: true, baseUrl: 'http://[::1]:17630/' })) })
    const response = reply()
    await visitorOf(harness(session))(request('GET'), response.res, peer('owner'))
    expect(response.status()).toBe(302)
    expect(response.headers().location).toBe('http://[::1]:17630/')
  })

  it('redirects to an https address', async () => {
    const { session } = mockSession({ status: vi.fn(() => ({ open: true, baseUrl: 'https://world.example.com/' })) })
    const response = reply()
    await visitorOf(harness(session))(request('GET'), response.res, peer('owner'))
    expect(response.status()).toBe(302)
    expect(response.headers().location).toBe('https://world.example.com/')
  })

  it.each([
    'http://[2001:db8::1]:17630/',
    'http://world.example.com/',
    'javascript:alert(1)',
    '//evil.example.com/',
    'https://user:pass@world.example.com/',
    'not a url',
  ])('refuses to redirect to an untrusted address %s', async (baseUrl) => {
    const { session } = mockSession({ status: vi.fn(() => ({ open: true, baseUrl })) })
    const response = reply()
    await visitorOf(harness(session))(request('GET'), response.res, peer('owner'))
    expect(response.status()).toBe(400)
    expect(response.headers().location).toBeUndefined()
    expect(response.text()).not.toContain('evil.example.com')
  })

  it.each([
    'http://127.0.0.1:17630/',
    'http://localhost:17630/',
    'http://192.168.1.5:17630/',
    'http://10.1.2.3/',
    'http://172.20.0.1/',
    'http://[fe80::1]/',
    'http://[fd12::1]/',
    'http://[::ffff:192.168.0.2]/',
  ])('trusts the private http address %s', async (baseUrl) => {
    const { session } = mockSession({ status: vi.fn(() => ({ open: true, baseUrl })) })
    const response = reply()
    await visitorOf(harness(session))(request('GET'), response.res, peer('owner'))
    expect(response.status()).toBe(302)
    expect(response.headers().location).toBe(new URL(baseUrl).href)
  })

  it('never puts CRLF into the redirect location', async () => {
    const { session } = mockSession({ status: vi.fn(() => ({ open: true, baseUrl: 'http://127.0.0.1:17630/\r\nSet-Cookie: x=1' })) })
    const response = reply()
    await visitorOf(harness(session))(request('GET'), response.res, peer('owner'))
    expect(response.headers().location ?? '').not.toMatch(/[\r\n]/)
  })

  it('keeps the placeholder page when the world is open without an address', async () => {
    const { session } = mockSession({ status: vi.fn(() => ({ open: true, baseUrl: null })) })
    const response = reply()
    await visitorOf(harness(session))(request('GET'), response.res, peer('owner'))
    expect(response.status()).toBe(200)
    expect(response.text()).toContain('小世界')
  })
})

describe('world routes: structured failures', () => {
  it('passes a WorldError status and code through', async () => {
    const { session } = mockSession({ home: vi.fn(async () => { throw new WorldError('world.store-unavailable', '世界库尚未打开', 503) }) })
    const response = reply()
    await apiOf(harness(session))(request('POST', { action: 'home' }), response.res, peer('owner'))
    expect(response.status()).toBe(503)
    expect(response.json()).toEqual({ error: '世界库尚未打开', code: 'world.store-unavailable' })
  })

  it('keeps the upstream code and steps of a non-WorldError failure', async () => {
    const upstream = Object.assign(new Error('分片校验失败'), { code: 'DHT_DOWN', steps: ['重试'] })
    const { session } = mockSession({ social: vi.fn(async () => { throw upstream }) })
    const response = reply()
    await apiOf(harness(session))(request('POST', { action: 'social', socialAction: 'listChannels' }), response.res, peer('owner'))
    expect(response.status()).toBe(400)
    expect(response.json()).toEqual({ error: '分片校验失败', code: 'DHT_DOWN', steps: ['重试'] })
  })

  it('falls back to world.failed for a plain error', async () => {
    const { session } = mockSession({ liveObs: vi.fn(async () => { throw new Error('还没有可用的对外地址') }) })
    const response = reply()
    await apiOf(harness(session))(request('POST', { action: 'live-obs' }), response.res, peer('owner'))
    expect(response.status()).toBe(400)
    expect(response.json()).toEqual({ error: '还没有可用的对外地址', code: 'world.failed' })
  })

  it('reports an init failure instead of a bare status', async () => {
    const { session } = mockSession({ init: vi.fn(async () => { throw new Error('no such table: meta') }) })
    const response = reply()
    await apiOf(harness(session))(request('GET'), response.res, peer('owner'))
    expect(response.status()).toBe(400)
    expect(response.json()).toEqual({ error: 'no such table: meta', code: 'world.failed' })
  })

  it('rejects invalid JSON', async () => {
    const { session } = mockSession()
    const response = reply()
    await apiOf(harness(session))(request('POST', '{"action":'), response.res, peer('owner'))
    expect(response.status()).toBe(400)
    expect(response.json()).toEqual({ error: '请求 JSON 无效', code: 'world.body-invalid' })
  })

  it('rejects a JSON array body', async () => {
    const { session } = mockSession()
    const response = reply()
    await apiOf(harness(session))(request('POST', '[{"action":"home"}]'), response.res, peer('owner'))
    expect(response.status()).toBe(400)
    expect(response.json().code).toBe('world.body-invalid')
  })

  it('rejects a body over 80KB before dispatching', async () => {
    const { session, calls } = mockSession()
    const response = reply()
    const oversized = { action: 'home', pad: 'x'.repeat(90 * 1024) }
    await apiOf(harness(session))(request('POST', oversized), response.res, peer('owner'))
    expect(response.status()).toBe(413)
    expect(response.json()).toEqual({ error: '请求内容超过 80KB', code: 'world.body-too-large' })
    expect(calls.home).not.toHaveBeenCalled()
  })
})
