import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { registerRoutes } from '../../src/knowledge/index.ts'
import { KnowledgeCenter } from '../../src/knowledge/center.ts'
import type { OnlineKb } from '../../src/knowledge/online-kb.ts'
import { KnowledgeService } from '../../src/knowledge/service.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

interface CapturedRoute {
  kind: string
  path: string
  handler: Handler
}

interface RequestOptions {
  token?: string
  contentType?: string
  body?: unknown
}

function request (method: string, url: string, options: RequestOptions = {}): IncomingMessage {
  const headers: Record<string, string> = {}
  if (options.token !== undefined) headers['x-kb-token'] = options.token
  if (options.contentType !== undefined) headers['content-type'] = options.contentType
  const source = method === 'POST' ? Readable.from([JSON.stringify(options.body ?? {})]) : Readable.from([])
  return Object.assign(source, { method, url, headers }) as IncomingMessage
}

function peer (kind = 'owner'): Peer {
  return { principal: { kind } } as Peer
}

function reply (): { res: ServerResponse; status: () => number; json: () => Record<string, unknown> } {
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
  return { res, status: () => status, json: () => JSON.parse(body) as Record<string, unknown> }
}

/** 只装配路由需要的四个入参：handler 只在被调用时才触碰 service / center。 */
function setup (): CapturedRoute[] {
  const ctx = new Context()
  const captured: CapturedRoute[] = []
  Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
  ctx.provide('webServer', {
    register (route: CapturedRoute) {
      captured.push(route)
      return () => {}
    },
  } as never)
  const online = {
    status: async () => ({ connected: false, enabled: false }),
    save: async (input: unknown) => ({ saved: input, connected: false }),
    listSpaces: async () => [],
  } as unknown as OnlineKb
  // 只装配路由：service / center 的成员都在 handler 被调用时才读取，这里不构造真实实例。
  const service = Object.create(KnowledgeService.prototype) as KnowledgeService
  const center = Object.create(KnowledgeCenter.prototype) as KnowledgeCenter
  registerRoutes(ctx, service, online, center)
  return captured
}

function route (captured: CapturedRoute[], path: string): CapturedRoute {
  const found = captured.find(item => item.path === path)
  if (!found) throw new Error(`missing route: ${path}`)
  return found
}

async function readToken (captured: CapturedRoute[]): Promise<string> {
  const ok = reply()
  await route(captured, '/api/kb/token').handler(request('GET', '/api/kb/token'), ok.res, peer())
  expect(ok.status()).toBe(200)
  const token = ok.json().token
  if (typeof token !== 'string' || !token) throw new Error('token route did not return a token')
  return token
}

describe('knowledge API token', () => {
  it('hands the KB token to the owner only, over GET only', async () => {
    const captured = setup()
    for (const caller of [undefined, peer('guest')]) {
      const denied = reply()
      await route(captured, '/api/kb/token').handler(request('GET', '/api/kb/token'), denied.res, caller)
      expect(denied.status()).toBe(403)
      expect(denied.json().token).toBeUndefined()
    }
    const post = reply()
    await route(captured, '/api/kb/token').handler(request('POST', '/api/kb/token'), post.res, peer())
    expect(post.status()).toBe(405)
    const token = await readToken(captured)
    expect(token.length).toBeGreaterThanOrEqual(32)
  })
})

describe('/api/kb-online authentication', () => {
  it('returns 403 without a token, 200 with the issued token, 403 for non-owners', async () => {
    const captured = setup()
    const token = await readToken(captured)
    const online = route(captured, '/api/kb-online')

    const missing = reply()
    await online.handler(request('GET', '/api/kb-online/status'), missing.res, peer())
    expect(missing.status()).toBe(403)
    expect(String(missing.json().error)).toContain('知识库页面')

    const wrong = reply()
    await online.handler(request('GET', '/api/kb-online/status', { token: 'not-the-token' }), wrong.res, peer())
    expect(wrong.status()).toBe(403)

    const allowed = reply()
    await online.handler(request('GET', '/api/kb-online/status', { token }), allowed.res, peer())
    expect(allowed.status()).toBe(200)
    expect(allowed.json().connected).toBe(false)

    for (const caller of [undefined, peer('guest')]) {
      const denied = reply()
      await online.handler(request('GET', '/api/kb-online/status', { token }), denied.res, caller)
      expect(denied.status()).toBe(403)
    }
  })

  it('accepts only GET/POST and requires a JSON content type on POST', async () => {
    const captured = setup()
    const token = await readToken(captured)
    const online = route(captured, '/api/kb-online')

    const put = reply()
    await online.handler(request('PUT', '/api/kb-online/status', { token }), put.res, peer())
    expect(put.status()).toBe(405)

    const plain = reply()
    await online.handler(request('POST', '/api/kb-online/save', { token, contentType: 'text/plain', body: { enabled: true } }), plain.res, peer())
    expect(plain.status()).toBe(415)
    expect(String(plain.json().error)).toContain('application/json')

    const saved = reply()
    await online.handler(request('POST', '/api/kb-online/save', { token, contentType: 'application/json; charset=utf-8', body: { enabled: true } }), saved.res, peer())
    expect(saved.status()).toBe(200)
    expect(saved.json().saved).toEqual({ enabled: true })
  })
})
