import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerAppCenterRoutes } from '../../src/appcenter/routes.ts'
import { loadSources } from '../../src/appcenter/config.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

function request(method: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? [] : [JSON.stringify(body)]
  return Object.assign(Readable.from(payload), { method, url: '/api/awbotdsh/ecosystem/appcenter', headers: {} }) as IncomingMessage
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

function harness(): Handler {
  const routes = new Map<string, WebRoute>()
  const ctx = new Context()
  Object.defineProperty(ctx, 'effect', { value: (callback: () => unknown) => { callback(); return () => {} } })
  Object.defineProperty(ctx, 'webServer', {
    value: { register: (route: WebRoute) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
  })
  registerAppCenterRoutes(ctx)
  const handler = routes.get('/api/awbotdsh/ecosystem/appcenter')?.handler
  if (!handler) throw new Error('route missing')
  return handler
}

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ec-appcenter-routes-'))
  process.env.DSH_HOME = root
})
afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

describe('应用中心路由', () => {
  it('owner 读取空目录，guest 被拒', async () => {
    const handler = harness()
    const denied = reply()
    await handler(request('GET'), denied.res, peer('guest'))
    expect(denied.status()).toBe(403)

    const ok = reply()
    await handler(request('GET'), ok.res, peer('owner'))
    expect(ok.status()).toBe(200)
    expect(ok.json()).toMatchObject({ sources: [], apps: [], installed: [], audit: [] })
  })

  it('添加与移除来源', async () => {
    const handler = harness()
    const added = reply()
    await handler(request('POST', { action: 'add-source', repo: 'owner/repo' }), added.res, peer('owner'))
    expect(added.status()).toBe(200)
    expect(await loadSources()).toEqual([{ owner: 'owner', repo: 'repo' }])

    const removed = reply()
    await handler(request('POST', { action: 'remove-source', repo: 'owner/repo' }), removed.res, peer('owner'))
    expect(removed.status()).toBe(200)
    expect(await loadSources()).toEqual([])
  })

  it('官方源缺少公钥时拒绝', async () => {
    const handler = harness()
    const res = reply()
    await handler(request('POST', { action: 'add-source', repo: 'owner/repo', official: true }), res.res, peer('owner'))
    expect(res.status()).toBe(400)
    expect(await loadSources()).toEqual([])
  })

  it('未知操作返回 400', async () => {
    const handler = harness()
    const res = reply()
    await handler(request('POST', { action: 'nope' }), res.res, peer('owner'))
    expect(res.status()).toBe(400)
  })
})
