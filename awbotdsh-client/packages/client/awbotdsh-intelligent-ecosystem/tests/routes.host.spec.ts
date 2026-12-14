import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { registerRoutes } from '../src/routes.ts'
import { InsightService } from '../src/service.ts'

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

function reply (): { res: ServerResponse; status: () => number; text: () => string; type: () => string } {
  let status = 0
  let body = ''
  let type = ''
  const res = {
    headersSent: false,
    writeHead (code: number, headers?: Record<string, string>) {
      status = code
      type = headers?.['content-type'] ?? ''
      return this
    },
    end (chunk?: string) {
      body += chunk ?? ''
      return this
    },
  } as ServerResponse
  return { res, status: () => status, text: () => body, type: () => type }
}

function stubService (): InsightService {
  return Object.create(InsightService.prototype) as InsightService
}

function routes (service: InsightService): CapturedRoute[] {
  const ctx = new Context()
  const captured: CapturedRoute[] = []
  Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
  ctx.provide('webServer', {
    register (route: CapturedRoute) {
      captured.push(route)
      return () => {}
    },
  } as never)
  registerRoutes(ctx, service)
  return captured
}

describe('insight routes', () => {
  it('serves the panel and static assets only to the owner', async () => {
    const captured = routes(stubService())
    const panel = captured.find(route => route.path === '/intelligent-work')
    if (!panel) throw new Error('panel route missing')
    expect(panel.auth).toBe('required')
    // 日常工作是左侧独立菜单，面板由同一条 panel 处理程序服务。
    const daily = captured.find(route => route.path === '/intelligent-work/daily')
    if (!daily) throw new Error('daily panel route missing')
    expect(daily.auth).toBe('required')
    for (const deniedPeer of [undefined, peer('guest')]) {
      const denied = reply()
      await daily.handler(request('GET', '/intelligent-work/daily'), denied.res, deniedPeer)
      expect(denied.status()).toBe(403)
    }
    const dailyReply = reply()
    await daily.handler(request('GET', '/intelligent-work/daily'), dailyReply.res, peer())
    expect(dailyReply.status()).toBe(200)
    expect(dailyReply.text()).toContain('/intelligent-work/dist/daily-views.js')
    for (const deniedPeer of [undefined, peer('guest')]) {
      const denied = reply()
      await panel.handler(request('GET', '/intelligent-work'), denied.res, deniedPeer)
      expect(denied.status()).toBe(403)
    }
    const allowed = reply()
    await panel.handler(request('GET', '/intelligent-work'), allowed.res, peer())
    expect(allowed.status()).toBe(200)
    // 面板加载的每个脚本都必须是 dist 产物、在白名单内且以 JS 媒体类型返回；浏览器会拒绝错误 MIME 的脚本。
    for (const name of ['locales.js', 'analysis-views.js', 'daily-views.js', 'asset-views.js', 'app.js']) {
      expect(allowed.text(), name).toContain(`/intelligent-work/dist/${name}`)
      const asset = captured.find(route => route.path === `/intelligent-work/dist/${name}`)
      if (!asset) throw new Error(`panel build output route missing: ${name}`)
      const assetReply = reply()
      await asset.handler(request('GET', `/intelligent-work/dist/${name}`), assetReply.res, peer())
      expect(assetReply.status(), name).toBe(200)
      expect(assetReply.type(), name).toContain('text/javascript')
      expect(assetReply.text(), name).toContain('window')
    }
    if (captured.some(route => route.path === '/intelligent-work/app.ts')) throw new Error('panel TypeScript source must not be routable')
  })

  it('dispatches scoped service actions', async () => {
    const service = stubService()
    const saveSource = vi.fn(async () => ({ id: 1 }))
    const state = vi.fn(async () => ({ scope: 'trend' }))
    service.saveSource = saveSource as never
    service.state = state
    const api = routes(service).find(route => route.path === '/api/intelligent-work')
    if (!api) throw new Error('api route missing')

    const saved = reply()
    await api.handler(request('POST', '/api/intelligent-work/source/save', { scope: 'trend', kind: 'ecomList' }), saved.res, peer())
    expect(saved.status()).toBe(200)
    expect(saveSource).toHaveBeenCalledWith({ scope: 'trend', kind: 'ecomList' })

    const loaded = reply()
    await api.handler(request('GET', '/api/intelligent-work/state?scope=trend&days=30'), loaded.res, peer())
    expect(loaded.status()).toBe(200)
    expect(state).toHaveBeenCalledWith('trend', 30)
  })

  it('computes asset actions statelessly', async () => {
    const api = routes(stubService()).find(route => route.path === '/api/intelligent-work')
    if (!api) throw new Error('api route missing')
    const metrics = reply()
    await api.handler(request('POST', '/api/intelligent-work/asset/metrics', { prices: [10, 11, 12, 11, 13] }), metrics.res, peer())
    expect(metrics.status()).toBe(200)
    const body = JSON.parse(metrics.text()) as { metrics: unknown; indicators: { sma20: unknown } }
    expect(body.metrics).toBeTruthy()
    expect(Array.isArray(body.indicators.sma20)).toBe(true)

    const relative = reply()
    await api.handler(request('POST', '/api/intelligent-work/asset/metrics', { prices: [10, 11, 12, 11, 13, 12], benchmark: [10, 10.5, 11, 10.8, 11.5, 11.2] }), relative.res, peer())
    expect(relative.status()).toBe(200)
    const rel = JSON.parse(relative.text()) as { relative: { beta: unknown } }
    expect(rel.relative).toBeTruthy()
    expect(typeof rel.relative.beta).toBe('number')

    const concentration = reply()
    await api.handler(request('POST', '/api/intelligent-work/asset/concentration', { weights: [0.5, 0.3, 0.2] }), concentration.res, peer())
    expect(concentration.status()).toBe(200)
    expect((JSON.parse(concentration.text()) as { indices: { hhi: number } }).indices.hhi).toBeGreaterThan(0)

    const unknown = reply()
    await api.handler(request('POST', '/api/intelligent-work/asset/nope', {}), unknown.res, peer())
    expect(unknown.status()).toBe(400)

    const rebalance = reply()
    await api.handler(request('POST', '/api/intelligent-work/asset/portfolio/rebalance', { targetWeights: [0.5, 0.5], currentValues: [40, 60] }), rebalance.res, peer())
    expect(rebalance.status()).toBe(200)
    const plan = JSON.parse(rebalance.text()) as { total: number; rows: Array<{ side: string }> }
    expect(plan.total).toBe(100)
    expect(plan.rows[0]!.side).toBe('buy')
    expect(plan.rows[1]!.side).toBe('sell')

    const monitor = reply()
    await api.handler(request('POST', '/api/intelligent-work/asset/scorecard/monitor', {
      samples: [
        { age: 35, income: 8000, hist: 2, label: 0 }, { age: 22, income: 4000, hist: 1, label: 1 },
        { age: 48, income: 12000, hist: 3, label: 0 }, { age: 27, income: 5000, hist: 0, label: 1 },
        { age: 41, income: 9000, hist: 2, label: 0 }, { age: 30, income: 6000, hist: 1, label: 1 },
      ],
      features: ['age', 'income', 'hist'], label: 'label',
    }), monitor.res, peer())
    expect(monitor.status()).toBe(200)
    const mon = JSON.parse(monitor.text()) as { metrics: unknown; scoreSummary: { count: number }; psi?: unknown }
    expect(mon.metrics).toBeTruthy()
    expect(mon.scoreSummary.count).toBe(6)
    expect('psi' in mon).toBe(true)
  })

  it('returns an actionable error for unknown actions and non-owner calls', async () => {
    const api = routes(stubService()).find(route => route.path === '/api/intelligent-work')
    if (!api) throw new Error('api route missing')
    const missing = reply()
    await api.handler(request('GET', '/api/intelligent-work/nope'), missing.res, peer())
    expect(missing.status()).toBe(404)
    expect(JSON.parse(missing.text())).toEqual({ error: '接口不存在' })

    const denied = reply()
    await api.handler(request('GET', '/api/intelligent-work/state'), denied.res, peer('guest'))
    expect(denied.status()).toBe(403)
  })
})
