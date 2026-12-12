import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dispatchSupplyAction, packageRootOf, registerSupplyRoutes } from '../../src/supply/routes.ts'
import { SupplyError } from '../../src/supply/errors.ts'
import type { SupplyService } from '../../src/supply/service.ts'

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

function reply (): { res: ServerResponse; status: () => number; text: () => string; header: (name: string) => string } {
  let status = 0
  let body = ''
  let headers: Record<string, string> = {}
  const res = {
    headersSent: false,
    writeHead (code: number, init?: Record<string, string>) {
      status = code
      headers = { ...headers, ...(init ?? {}) }
      return this
    },
    end (chunk?: string | Buffer) {
      body += typeof chunk === 'string' ? chunk : chunk?.toString('utf8') ?? ''
      return this
    },
  } as ServerResponse
  return {
    res,
    status: () => status,
    text: () => body,
    header: name => headers[name] ?? '',
  }
}

function routes (): CapturedRoute[] {
  const ctx = new Context()
  const captured: CapturedRoute[] = []
  Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
  ctx.provide('webServer', {
    register (route: CapturedRoute) {
      captured.push(route)
      return () => {}
    },
  } as never)
  registerSupplyRoutes(ctx)
  return captured
}

function pick (captured: CapturedRoute[], path: string): CapturedRoute {
  const found = captured.find(route => route.path === path)
  if (!found) throw new Error(`route missing: ${path}`)
  return found
}

describe('supply routes', () => {
  it('serves the panel and its assets only to the host owner', async () => {
    const captured = routes()
    const panel = pick(captured, '/supply')
    expect(panel.auth).toBe('required')
    for (const denied of [undefined, peer('guest')]) {
      const res = reply()
      await panel.handler(request('GET', '/supply'), res.res, denied)
      expect(res.status()).toBe(403)
    }
    const ok = reply()
    await panel.handler(request('GET', '/supply'), ok.res, peer())
    expect(ok.status()).toBe(200)
    expect(ok.header('content-security-policy')).toContain("frame-ancestors 'self'")
    expect(ok.text()).toContain('id="app"')
    expect(ok.text()).toContain('/supply-panel/app.js')

    const script = pick(captured, '/supply-panel/app.js')
    const assets = reply()
    await script.handler(request('GET', '/supply-panel/app.js'), assets.res, peer())
    expect(assets.status()).toBe(200)
    expect(assets.header('content-type')).toContain('javascript')
  })
})

describe('supply action dispatch', () => {
  const service = (): SupplyService => ({
    market: vi.fn(async (query: Record<string, unknown>) => ({ echoed: query })),
    createDemand: vi.fn(async (input: Record<string, unknown>) => ({ title: input.title })),
  }) as unknown as SupplyService

  it('routes a read action with its query parameters', async () => {
    const stub = service()
    const result = await dispatchSupplyAction(stub, 'market', new URLSearchParams('direction=SUPPLY&page=2'), {})
    expect(result).toEqual({ echoed: { direction: 'SUPPLY', keyword: null, province: null, city: null, category: null, page: '2', pageSize: null } })
  })

  it('routes a write action with the request body', async () => {
    const stub = service()
    await expect(dispatchSupplyAction(stub, 'demand/draft', new URLSearchParams(), { title: '探店需求' }))
      .resolves.toEqual({ title: '探店需求' })
  })

  it('rejects unknown actions with a 404-coded error', async () => {
    await expect(dispatchSupplyAction(service(), 'nope', new URLSearchParams(), {})).rejects.toBeInstanceOf(SupplyError)
  })
})

describe('supply panel path resolution', () => {
  it('finds the package root from both the source entry and the bundled lib file', () => {
    // 源码入口在 src/supply/，打包后是单文件 lib/index.js；两种形态都要解析到同一个 panel/。
    const packageDir = pathToFileURL(resolve(import.meta.dirname, '../..')).href
    const entry = (path: string): string => new URL(path, `${packageDir}/`).href
    expect(packageRootOf(entry('src/supply/routes.ts')).href).toBe(`${packageDir}/`)
    expect(packageRootOf(entry('lib/index.js')).href).toBe(`${packageDir}/`)
  })
})
