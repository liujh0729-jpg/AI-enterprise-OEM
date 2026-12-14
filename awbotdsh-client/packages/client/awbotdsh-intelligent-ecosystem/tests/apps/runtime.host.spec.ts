import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { describe, expect, it } from 'vitest'
import { AppsRuntimeError, createAppsRuntime, createAppsService, type AppsRuntime } from '../../src/apps/runtime.ts'
import { registerAppsRoutes } from '../../src/apps/routes.ts'
import { ROOM_TICKET_DEFAULT_TTL_SEC, ROOM_TICKET_MAX_TTL_SEC, RoomTicketError } from '../../src/apps/ticket-issue.ts'
import { MemoryTransport } from '../../src/apps/transport.ts'
import { createTicketService } from '../../src/core/tickets.ts'
import type { AppManifest } from '../../src/apps/registry.ts'
import type { CreateRoomInput } from '../../src/apps/rooms.ts'

const SHA = 'a'.repeat(64)
const APPS = '/api/awbotdsh/ecosystem/apps'
const ROOMS = '/api/awbotdsh/ecosystem/rooms'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

function manifest(patch: Partial<AppManifest> = {}): AppManifest {
  return {
    appId: 'app_demo',
    version: '1.0.0',
    runtime: 'G1',
    entry: 'index.html',
    manifestSha256: `sha256:${SHA}`,
    ...patch,
  }
}

function roomBody(patch: Record<string, unknown> = {}): CreateRoomInput {
  return { appId: 'app_demo', versionHash: 'v1', assetManifestHash: 'h1', seats: 4, ...patch }
}

function request(method: string, body?: unknown, url = APPS): IncomingMessage {
  const payload = body === undefined ? [] : [JSON.stringify(body)]
  return Object.assign(Readable.from(payload), { method, url, headers: {} }) as IncomingMessage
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

interface Harness {
  ctx: Context
  runtime: AppsRuntime
  routes: Map<string, WebRoute>
  provided: Map<string, unknown>
  /** 按注册顺序反向执行 effect 清理，等价于插件卸载。 */
  dispose: () => void
}

/** 与 apps/ticket-route.spec 相同的 fake ctx 风格：只实现被测路径用到的那几个面。 */
function harness(): Harness {
  const tickets = createTicketService({ key: 'k'.repeat(32) })
  const runtime = createAppsRuntime({ tickets })
  const routes = new Map<string, WebRoute>()
  const provided = new Map<string, unknown>()
  const disposers: Array<() => void> = []
  const ctx = new Context()
  Object.defineProperty(ctx, 'effect', {
    value: (callback: () => unknown) => {
      const disposer = callback()
      if (typeof disposer === 'function') disposers.push(disposer as () => void)
      return () => {}
    },
  })
  Object.defineProperty(ctx, 'webServer', {
    value: {
      register: (route: WebRoute) => {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  })
  Object.defineProperty(ctx, 'provide', {
    value: (name: string, value: unknown) => {
      provided.set(name, value)
    },
  })
  registerAppsRoutes(ctx, runtime)
  ctx.effect(() => ctx.provide('awbotdshApps', createAppsService(runtime)))
  ctx.effect(() => () => { runtime.dispose() })
  return {
    ctx,
    runtime,
    routes,
    provided,
    dispose: () => {
      while (disposers.length > 0) disposers.pop()?.()
    },
  }
}

function handlerOf(routes: Map<string, WebRoute>, path: string): Handler {
  const handler = routes.get(path)?.handler
  if (!handler) throw new Error(`route missing: ${path}`)
  return handler
}

describe('应用运行域：装配', () => {
  it('注册表、房间管理器与票据服务共用一个实例', () => {
    const tickets = createTicketService({ key: 'k'.repeat(32) })
    const runtime = createAppsRuntime({ tickets })
    expect(runtime.registry.list()).toEqual([])
    expect(runtime.rooms.listRooms()).toEqual([])
    expect(runtime.tickets).toBe(tickets)
    expect(runtime.disposed).toBe(false)
    expect(runtime.transportRooms()).toEqual([])
  })

  it('服务面只给快照：登记、active 指针与房间状态都可读', () => {
    const runtime = createAppsRuntime({ tickets: createTicketService({ key: 'k'.repeat(32) }) })
    runtime.registry.register(manifest())
    const roomId = runtime.rooms.createRoom(roomBody({ seats: 2 }))
    const service = createAppsService(runtime)

    expect(service.applications().map(row => `${row.appId}@${row.version}`)).toEqual(['app_demo@1.0.0'])
    expect(service.application('app_demo')?.version).toBe('1.0.0')
    expect(service.application('app_demo', '9.9.9')).toBeNull()
    expect(service.application('app_missing')).toBeNull()
    expect(service.activeVersion('app_demo')).toBe('1.0.0')
    expect(service.activeVersion('app_missing')).toBeNull()
    expect(service.rooms().map(room => room.roomId)).toEqual([roomId])
    expect(service.room(roomId)).toMatchObject({ appId: 'app_demo', seats: 2, occupied: 0 })
    expect(service.room('room_missing')).toBeNull()
    // 只读面：不暴露注册表、房间管理器、传输与票据服务的可变对象
    expect(Object.keys(service).sort()).toEqual([
      'activeVersion',
      'application',
      'applications',
      'issueRoomTicket',
      'room',
      'rooms',
    ])
  })

  it('服务面签发的房间票据可被同一票据服务校验；TTL 与 HTTP 路由一致地夹取', async () => {
    const runtime = createAppsRuntime({ tickets: createTicketService({ key: 'k'.repeat(32) }) })
    const service = createAppsService(runtime)

    const issued = service.issueRoomTicket('room_1')
    expect(issued.roomId).toBe('room_1')
    await expect(runtime.tickets.verify(issued.ticket, 'room', 'room_1')).resolves.toMatchObject({ ok: true })
    expect(issued.expiresAt).toBeGreaterThan(Date.now() + ROOM_TICKET_DEFAULT_TTL_SEC * 1000 - 5_000)

    expect(() => service.issueRoomTicket('../room')).toThrow(RoomTicketError)
    try {
      service.issueRoomTicket('../room')
    } catch (error) {
      expect((error as RoomTicketError).code).toBe('rooms.room-invalid')
    }
  })
})

describe('应用运行域：路由', () => {
  it('注册 apps 与 rooms 两条 owner-only 精确路由', () => {
    const { routes } = harness()
    expect([...routes.keys()].sort()).toEqual([APPS, ROOMS])
    for (const path of [APPS, ROOMS]) {
      expect(routes.get(path)).toMatchObject({ kind: 'exact', auth: 'required' })
    }
  })

  it('GET /apps 返回注册表快照与 active 指针；非 owner 拒绝', async () => {
    const { runtime, routes } = harness()
    runtime.registry.register(manifest())
    const handler = handlerOf(routes, APPS)

    const res = reply()
    await handler(request('GET'), res.res, peer('owner'))
    expect(res.status()).toBe(200)
    expect(res.json()).toMatchObject({ apps: [{ appId: 'app_demo', version: '1.0.0' }], active: { app_demo: '1.0.0' } })

    const denied = reply()
    await handler(request('GET'), denied.res, peer('guest'))
    expect(denied.status()).toBe(403)
  })

  it('POST /apps 登记清单；重复登记幂等，非法清单回 400 并带错误码', async () => {
    const { routes } = harness()
    const handler = handlerOf(routes, APPS)

    const first = reply()
    await handler(request('POST', manifest()), first.res, peer('owner'))
    expect(first.status()).toBe(200)
    expect(first.json()).toMatchObject({ created: true, active: true })

    const second = reply()
    await handler(request('POST', manifest()), second.res, peer('owner'))
    expect(second.status()).toBe(200)
    expect(second.json()).toMatchObject({ created: false })

    const bad = reply()
    await handler(request('POST', manifest({ appId: 'App Demo' })), bad.res, peer('owner'))
    expect(bad.status()).toBe(400)
    expect(bad.json()).toMatchObject({ code: 'APP_ID' })
  })

  it('房间路由：POST 建房后 GET 可见；非法座位回 400', async () => {
    const { routes } = harness()
    const handler = handlerOf(routes, ROOMS)

    const created = reply()
    await handler(request('POST', roomBody(), ROOMS), created.res, peer('owner'))
    expect(created.status()).toBe(200)
    const room = created.json().room as { roomId: string; occupied: number }
    expect(room).toMatchObject({ occupied: 0 })

    const listed = reply()
    await handler(request('GET', undefined, ROOMS), listed.res, peer('owner'))
    expect(listed.status()).toBe(200)
    expect((listed.json().rooms as Array<{ roomId: string }>).map(row => row.roomId)).toEqual([room.roomId])

    const bad = reply()
    await handler(request('POST', roomBody({ seats: 0 }), ROOMS), bad.res, peer('owner'))
    expect(bad.status()).toBe(400)
    expect(bad.json()).toMatchObject({ code: 'ROOM_SEATS' })
  })

  it('服务面签发与既有票据路由共用 TTL/房间标识规则', async () => {
    // 两条入口都走 apps/ticket-issue：同一房间标识校验、同一 TTL 夹取区间。
    const tickets = createTicketService({ key: 'k'.repeat(32) })
    const runtime = createAppsRuntime({ tickets })
    const service = createAppsService(runtime)
    const issued = service.issueRoomTicket('room_1', 999_999)
    await expect(tickets.verify(issued.ticket, 'room', 'room_1')).resolves.toMatchObject({ ok: true })
    expect(issued.expiresAt - Date.now()).toBeLessThanOrEqual(ROOM_TICKET_MAX_TTL_SEC * 1000)
  })
})

describe('应用运行域：provider 与 dispose', () => {
  it('provider 暴露 awbotdshApps 服务面', () => {
    const { provided, runtime } = harness()
    const service = provided.get('awbotdshApps')
    expect(service).toBeDefined()
    expect(typeof (service as { issueRoomTicket: unknown }).issueRoomTicket).toBe('function')
    expect((service as { applications: () => unknown }).applications()).toEqual(runtime.registry.list())
  })

  it('dispose 后路由解除、传输关闭、房间清空且不再接受挂接', () => {
    const { runtime, routes, dispose } = harness()
    const roomId = runtime.rooms.createRoom(roomBody())
    const transport = new MemoryTransport()
    const detach = runtime.attach(roomId, transport)
    expect(runtime.transportRooms()).toEqual([roomId])

    dispose()

    expect(routes.size).toBe(0)
    expect(runtime.disposed).toBe(true)
    expect(transport.closed).toBe(true)
    expect(runtime.transportRooms()).toEqual([])
    expect(runtime.rooms.listRooms()).toEqual([])
    detach()
    expect(() => runtime.attach(roomId, new MemoryTransport())).toThrow(AppsRuntimeError)
  })

  it('解绑后可重新挂接同一房间，且重复解绑无副作用', () => {
    const { runtime } = harness()
    const roomId = runtime.rooms.createRoom(roomBody())
    const first = new MemoryTransport()
    const detach = runtime.attach(roomId, first)
    detach()
    detach()
    expect(runtime.transportRooms()).toEqual([])
    const second = new MemoryTransport()
    runtime.attach(roomId, second)
    expect(runtime.transportRooms()).toEqual([roomId])
    expect(second.closed).toBe(false)
  })

  it('空 roomId 拒绝挂接', () => {
    const { runtime } = harness()
    try {
      runtime.attach('  ', new MemoryTransport())
      throw new Error('should throw')
    } catch (error) {
      expect((error as AppsRuntimeError).code).toBe('ROOM_ID')
    }
    expect(runtime.transportRooms()).toEqual([])
  })
})
