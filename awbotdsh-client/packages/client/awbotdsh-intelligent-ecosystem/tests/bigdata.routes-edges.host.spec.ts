import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { describe, expect, it } from 'vitest'
import { registerBigdataRoutes } from '../src/bigdata/routes.ts'

function reply(): { res: never; status: () => number; text: () => string } {
  let status = 0
  let text = ''
  const res = { writeHead(code: number) { status = code; return this }, end(chunk?: string) { text += chunk ?? '' } }
  return { res: res as never, status: () => status, text: () => text }
}

function request(method: string, url: string, body?: string | Buffer, headers: Record<string, string> = {}): never {
  return Object.assign(Readable.from(body === undefined ? [] : [body]), { method, url, headers }) as never
}

function capture(service: unknown): WebRoute[] {
  const ctx = new Context()
  Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
  const routes: WebRoute[] = []
  ctx.provide('webServer', { register(route: WebRoute) { routes.push(route); return () => {} } } as never)
  registerBigdataRoutes(ctx, service as never)
  return routes
}

function stub(): Record<string, unknown> {
  return {
    status: () => ({ ok: 1 }),
    datasets: () => ({ ok: 1 }),
    shardStatus: () => ({ ok: 1 }),
    networkStats: () => ({ ok: 1 }),
    inbox: () => ({ rows: [] }),
    settings: () => ({ ok: 1 }),
    traces: async () => [],
    updateSettings: async () => ({ ok: 1 }),
    join: async () => ({ ok: 1 }),
    leave: async (mode: string) => ({ mode }),
    query: async (body: unknown) => ({ body }),
    report: async () => ({ ok: 1 }),
    flushIngest: async () => ({ ok: 1 }),
    syncNow: async () => ({ ok: 1 }),
  }
}

describe('routes action coverage', () => {
  it('serves every GET and POST action', async () => {
    const routes = capture(stub())
    const api = routes.find(route => route.path === '/api/intelligent-work/bigdata')
    if (!api) throw new Error('missing api')
    const owner = { principal: { kind: 'owner' } } as never
    const call = async (method: string, url: string, body?: string | Buffer): Promise<ReturnType<typeof reply>> => {
      const r = reply()
      await api.handler(request(method, `/api/intelligent-work/bigdata${url}`, body), r.res, owner)
      return r
    }
    for (const action of ['', '/state', '/datasets', '/shards', '/network', '/inbox?limit=5', '/settings', '/sync/last', '/traces?code=x&limit=2']) {
      expect((await call('GET', action)).status()).toBe(200)
    }
    for (const [action, body] of [
      ['/settings', {}], ['/join', {}], ['/leave', { mode: 'delete' }], ['/query', {}], ['/report', {}], ['/flush', {}], ['/sync', {}],
    ] as const) {
      expect((await call('POST', action, JSON.stringify(body))).status()).toBe(200)
    }
    expect((await call('DELETE', '/state')).status()).toBe(405)
    expect((await call('GET', '/nope')).status()).toBe(404)
    expect((await call('POST', '/nope', '{}')).status()).toBe(404)
    // Buffer 分块与超大请求体
    expect((await call('POST', '/query', Buffer.from('{"a":1}'))).status()).toBe(200)
    expect((await call('POST', '/query', 'x'.repeat(300 * 1024))).status()).toBe(500)
    expect((await call('POST', '/query', '[]')).status()).toBe(200)
    // 非 JSON 请求体不再静默当作空对象
    const invalid = await call('POST', '/query', 'not-json')
    expect(invalid.status()).toBe(400)
    expect(JSON.parse(invalid.text())).toEqual({ error: '请求 JSON 无效' })
  })

  it('no longer exposes the pairing-key backend routes', async () => {
    const routes = capture(stub())
    expect(routes.find(route => route.path === '/bigdata/status')).toBeUndefined()
    expect(routes.find(route => route.path === '/bigdata/query')).toBeUndefined()
  })
})
