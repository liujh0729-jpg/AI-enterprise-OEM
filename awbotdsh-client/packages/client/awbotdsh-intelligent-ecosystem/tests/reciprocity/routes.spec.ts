import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerReciprocityRoutes } from '../../src/core/reciprocity/routes.ts'
import type { ReciprocityService, ReciprocityStatus } from '../../src/core/reciprocity/service.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

const STATUS: ReciprocityStatus = {
  state: 'disabled',
  enabled: false,
  ready: false,
  consumptionAllowed: false,
  dimensions: [],
  issues: [],
  fix: 'enable-p2p',
  missing: [],
  quotas: { relayBytesPerSec: 524288, relayConcurrency: 4, seedingSlots: 64, downloadBytesPerDay: 10 * 1024 * 1024 * 1024 },
  throttles: [],
  activationError: null,
  checkedAt: 0,
}

function request(method: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? [] : [JSON.stringify(body)]
  return Object.assign(Readable.from(payload), { method, url: '/api/awbotdsh/ecosystem/reciprocity', headers: {} }) as IncomingMessage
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

function harness(
  service: ReciprocityService,
  auditFile?: string,
  ledger?: { summary(): unknown },
): { handler: Handler; dispose: () => void } {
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
  Object.defineProperty(ctx, 'webServer', {
    value: { register: (route: WebRoute) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
  })
  registerReciprocityRoutes(ctx, service, auditFile, ledger)
  const handler = routes.get('/api/awbotdsh/ecosystem/reciprocity')?.handler
  if (!handler) throw new Error('route missing')
  return { handler, dispose: () => { teardown?.() } }
}

type ServiceMock = ReciprocityService & {
  enable: ReturnType<typeof vi.fn>
  disable: ReturnType<typeof vi.fn>
}

function service(): ServiceMock {
  return {
    status: vi.fn(async () => STATUS),
    enable: vi.fn(async () => STATUS),
    disable: vi.fn(async () => STATUS),
  } as unknown as ServiceMock
}

let root = ''
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'ec-reciprocity-routes-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('互惠路由', () => {
  it('仅 owner 可读状态', async () => {
    const { handler, dispose } = harness(service())
    const denied = reply()
    await handler(request('GET'), denied.res, peer('guest'))
    expect(denied.status()).toBe(403)
    const ok = reply()
    await handler(request('GET'), ok.res, peer('owner'))
    expect(ok.status()).toBe(200)
    expect(ok.json().status).toMatchObject({ state: 'disabled' })
    expect(ok.json().ledger).toBeNull()
    dispose()
  })

  it('返回贡献账本摘要', async () => {
    const { handler, dispose } = harness(service(), undefined, { summary: () => ({ servedBytes: 10 }) })
    const res = reply()
    await handler(request('GET'), res.res, peer('owner'))
    expect(res.json().ledger).toEqual({ servedBytes: 10 })
    dispose()
  })

  it('开通与关闭调用服务并写审计', async () => {
    const svc = service()
    const auditFile = join(root, 'audit.jsonl')
    const { handler, dispose } = harness(svc, auditFile)
    for (const action of ['enable', 'disable']) {
      const res = reply()
      await handler(request('POST', { action }), res.res, peer('owner'))
      expect(res.status()).toBe(200)
    }
    expect(svc.enable.mock.calls).toHaveLength(1)
    expect(svc.disable.mock.calls).toHaveLength(1)
    const lines = (await readFile(auditFile, 'utf8')).trim().split(String.fromCharCode(10))
    expect(lines.map(line => (JSON.parse(line) as { action: string }).action)).toEqual(['p2p-enable', 'p2p-disable'])
    dispose()
  })

  it('未知操作返回 400', async () => {
    const { handler, dispose } = harness(service())
    const res = reply()
    await handler(request('POST', { action: 'nope' }), res.res, peer('owner'))
    expect(res.status()).toBe(400)
    dispose()
  })
})
