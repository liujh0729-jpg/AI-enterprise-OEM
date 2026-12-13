import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { registerRoutes } from '../../src/awb-marketing/routes.ts'
import { MarketingService } from '../../src/awb-marketing/service.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

interface CapturedRoute {
  kind: string
  path: string
  auth?: string
  handler: Handler
}

function request (method: string, url: string, body?: unknown): IncomingMessage {
  const source = method === 'POST' ? Readable.from([JSON.stringify(body ?? {})]) : Readable.from([])
  return Object.assign(source, { method, url, headers: {} }) as IncomingMessage
}

function peer (kind = 'owner'): Peer {
  return { principal: { kind } } as Peer
}

function reply (): { res: ServerResponse; status: () => number; text: () => string } {
  let status = 0
  let body = ''
  const res = {
    headersSent: false,
    writeHead (code: number) {
      status = code
      return this
    },
    end (chunk?: string) {
      body += chunk ?? ''
      return this
    },
  } as ServerResponse
  return { res, status: () => status, text: () => body }
}

function stubService (): MarketingService {
  return Object.create(MarketingService.prototype) as MarketingService
}

function routes (service: MarketingService): CapturedRoute[] {
  const ctx = new Context()
  const captured: CapturedRoute[] = []
  ctx.provide('webServer', {
    register (route: CapturedRoute) {
      captured.push(route)
      return () => {}
    },
  } as never)
  registerRoutes(ctx, service)
  return captured
}

describe('marketing routes', () => {
  it('serves the standalone panel only to the owner', async () => {
    const service = stubService()
    const captured = routes(service)
    const panel = captured.find(route => route.path === '/marketing')
    if (!panel) throw new Error('panel route missing')
    expect(panel.auth).toBe('required')
    for (const deniedPeer of [undefined, peer('guest')]) {
      const denied = reply()
      await panel.handler(request('GET', '/marketing'), denied.res, deniedPeer)
      expect(denied.status()).toBe(403)
    }
    const allowed = reply()
    await panel.handler(request('GET', '/marketing'), allowed.res, peer())
    expect(allowed.status()).toBe(200)
    // 营销面板随智慧工作插件一起分发：/marketing 返回营销面板，脚本是 marketing-app.js。
    expect(allowed.text()).toContain('/marketing/app.js')

    const scriptRoute = captured.find(route => route.path === '/marketing/app.js')
    if (!scriptRoute) throw new Error('app.js route missing')
    const script = reply()
    await scriptRoute.handler(request('GET', '/marketing/app.js'), script.res, peer())
    expect(script.status()).toBe(200)
    expect(script.text()).toContain('MarketingLocales')
  })

  it('dispatches project creation and settings updates through the service', async () => {
    const service = stubService()
    const createProject = vi.fn(async () => ({ id: 7, brand: '星链传媒' }))
    const updateSettings = vi.fn(async () => ({ settings: {} }))
    service.createProject = createProject
    service.updateSettings = updateSettings
    const captured = routes(service)
    const api = captured.find(route => route.path === '/api/marketing')
    if (!api) throw new Error('api route missing')

    const created = reply()
    await api.handler(request('POST', '/api/marketing/project/create', { brand: '星链传媒' }), created.res, peer())
    expect(created.status()).toBe(200)
    expect(createProject).toHaveBeenCalledWith({ brand: '星链传媒' })

    const settings = reply()
    await api.handler(request('POST', '/api/marketing/settings', { parserSelection: null }), settings.res, peer())
    expect(settings.status()).toBe(200)
    expect(updateSettings).toHaveBeenCalledWith({ parserSelection: null })
  })

  it('returns a JSON error for unknown API actions', async () => {
    const service = stubService()
    const captured = routes(service)
    const api = captured.find(route => route.path === '/api/marketing')
    if (!api) throw new Error('api route missing')
    const missing = reply()
    await api.handler(request('GET', '/api/marketing/nope'), missing.res, peer())
    expect(missing.status()).toBe(404)
    expect(JSON.parse(missing.text())).toEqual({ error: '接口不存在' })
  })
})
