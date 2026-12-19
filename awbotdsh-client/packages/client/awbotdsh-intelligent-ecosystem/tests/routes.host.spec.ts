import type { IncomingMessage, ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { registerRoutes } from '../src/routes.ts'
import { InsightService } from '../src/service.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

const warnings: string[] = []

/** 面板目录：从包根或仓库根运行测试都能定位。 */
function panelDir (): string {
  const candidate = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find((item) => existsSync(join(item, 'panel.html')))
  if (!candidate) throw new Error('panel directory not found')
  return candidate
}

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

function routes (
  service: InsightService,
  extra?: { feishu?: unknown; feishuProducts?: unknown; daily?: unknown; workspaceFiles?: unknown },
): CapturedRoute[] {
  const ctx = new Context()
  const captured: CapturedRoute[] = []
  Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
  ctx.logger.warn = (message: unknown) => { warnings.push(String(message)) }
  if (extra?.workspaceFiles) ctx.provide('workspaceFiles', extra.workspaceFiles as never)
  ctx.provide('webServer', {
    register (route: CapturedRoute) {
      captured.push(route)
      return () => {}
    },
  } as never)
  registerRoutes(
    ctx, service, undefined, undefined, undefined, undefined, extra?.daily as never, undefined, undefined, undefined,
    extra?.feishu as never, extra?.feishuProducts as never,
  )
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
    // 从 panel.html 实际引用的脚本推导清单，并断言它们全部有对应静态路由（防止 HTML 与白名单漂移）。
    const html = await readFile(join(panelDir(), 'panel.html'), 'utf8')
    const referenced = [...html.matchAll(/(?:src|href)="\/intelligent-work\/([^"]+)"/g)].map(match => match[1] ?? '')
    expect(referenced.length).toBeGreaterThan(0)
    for (const name of referenced) {
      expect(allowed.text(), name).toContain(`/intelligent-work/${name}`)
      const asset = captured.find(route => route.path === `/intelligent-work/${name}`)
      if (!asset) throw new Error(`panel referenced file has no static route: ${name}`)
      const assetReply = reply()
      await asset.handler(request('GET', `/intelligent-work/${name}`), assetReply.res, peer())
      expect(assetReply.status(), name).toBe(200)
      if (name.endsWith('.js')) {
        expect(assetReply.type(), name).toContain('text/javascript')
        expect(assetReply.text(), name).toContain('window')
      }
    }
    if (captured.some(route => route.path === '/intelligent-work/app.ts')) throw new Error('panel TypeScript source must not be routable')
  })

  it('dispatches Feishu actions and product publishing through the owner API', async () => {
    const feishu = {
      status: vi.fn(async () => ({ configured: false, appId: '', brand: 'feishu', auditCount: 0 })),
      sendTextMessage: vi.fn(async () => ({ ok: true, dryRun: false, confirmationRequired: false, code: '', data: { message_id: 'om_1' }, error: '', hint: '', missingScopes: [] })),
    }
    const feishuProducts = {
      publish: vi.fn(async () => ({ ok: true, kind: 'doc', url: 'https://feishu.test/doc/1' })),
    }
    const api = routes(stubService(), { feishu, feishuProducts }).find(route => route.path === '/api/intelligent-work')
    if (!api) throw new Error('api route missing')

    const statusReply = reply()
    await api.handler(request('GET', '/api/intelligent-work/feishu/status'), statusReply.res, peer())
    expect(statusReply.status()).toBe(200)
    expect(statusReply.text()).toContain('configured')
    expect(feishu.status).toHaveBeenCalled()

    const sendReply = reply()
    await api.handler(request('POST', '/api/intelligent-work/feishu/publish/message', {
      chatId: 'oc_123', text: '通知', confirm: true,
    }), sendReply.res, peer())
    expect(sendReply.status()).toBe(200)
    expect(feishu.sendTextMessage).toHaveBeenCalledWith({ chatId: 'oc_123', text: '通知', confirm: true })

    const publishReply = reply()
    await api.handler(request('POST', '/api/intelligent-work/feishu/product/publish', {
      what: 'word', id: 7, title: '周报',
    }), publishReply.res, peer())
    expect(publishReply.status()).toBe(200)
    expect(feishuProducts.publish).toHaveBeenCalledWith({ what: 'word', id: 7, title: '周报' })

    // 非所有者访问飞书动作同样被拒绝。
    const denied = reply()
    await api.handler(request('GET', '/api/intelligent-work/feishu/status'), denied.res, peer('guest'))
    expect(denied.status()).toBe(403)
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

  it('covers every remaining asset action with key fields and invalid input', async () => {
    const api = routes(stubService()).find(route => route.path === '/api/intelligent-work')
    if (!api) throw new Error('api route missing')
    const post = async (action: string, body: Record<string, unknown>): Promise<{ status: number; text: string }> => {
      const out = reply()
      await api.handler(request('POST', `/api/intelligent-work/asset/${action}`, body), out.res, peer())
      return { status: out.status(), text: out.text() }
    }

    const correlation = await post('correlation', { series: [[1, 2, 3], [2, 4, 6]] })
    expect(correlation.status).toBe(200)
    expect((JSON.parse(correlation.text) as { matrix: number[][] }).matrix[0]?.[1]).toBeCloseTo(1)

    const risk = await post('risk-contributions', { weights: [0.5, 0.5], covariances: [[0.04, 0.01], [0.01, 0.09]] })
    expect(risk.status).toBe(200)
    const contributions = (JSON.parse(risk.text) as { contributions: number[] }).contributions
    expect(contributions.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1)

    const preview = await post('import-preview', { kind: 'quotes', columns: ['代码', '日期', '收盘价'], rows: [{ 代码: '600000', 日期: '2026-01-02', 收盘价: '10.5' }] })
    expect(preview.status).toBe(200)
    expect((JSON.parse(preview.text) as { rows: unknown[] }).rows).toHaveLength(1)

    const optimize = await post('portfolio/optimize', { weights: [0.5, 0.5], expectedReturns: [0.1, 0.12], covariances: [[0.04, 0.01], [0.01, 0.09]], method: 'minVariance' })
    expect(optimize.status).toBe(200)
    const weights = (JSON.parse(optimize.text) as { weights: number[] }).weights
    expect(weights.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1)

    const frontier = await post('portfolio/frontier', { expectedReturns: [0.1, 0.12], covariances: [[0.04, 0.01], [0.01, 0.09]], count: 4 })
    expect(frontier.status).toBe(200)
    expect((JSON.parse(frontier.text) as { points: unknown[] }).points.length).toBeGreaterThan(0)

    const creditLoans = [{ loanId: 'a', balance: 100, dpd: 0, stage: '1' }, { loanId: 'b', balance: 50, dpd: 200, stage: '3' }]
    const credit = await post('credit/profile', { loans: creditLoans })
    expect(credit.status).toBe(200)
    expect((JSON.parse(credit.text) as { profile: { totalBalance: number } }).profile.totalBalance).toBe(150)

    const transition = await post('credit/transition', { previous: creditLoans, current: [{ loanId: 'a', balance: 90, dpd: 30, stage: '2' }] })
    expect(transition.status).toBe(200)
    expect((JSON.parse(transition.text) as { matrix: { matched: number } }).matrix.matched).toBe(1)

    expect((JSON.parse((await post('credit/lgd', { recovery: 50, ead: 100 })).text) as { lgd: number }).lgd).toBeCloseTo(0.5)
    expect((JSON.parse((await post('credit/ecl', { pd: 0.1, lgd: 0.5, ead: 1000 })).text) as { ecl: number }).ecl).toBeCloseTo(50)

    const samples = Array.from({ length: 30 }, (_, index) => ({ x: index % 5, y: index % 2, label: index % 3 === 0 ? 1 : 0 }))
    const card = await post('scorecard/build', { samples, features: ['x', 'y'], label: 'label' })
    expect(card.status).toBe(200)
    expect((JSON.parse(card.text) as { bins: unknown[] }).bins).toHaveLength(2)

    const abs = await post('abs/waterfall', {
      poolBalance: 1000, poolRate: 0.06, periods: 6, amortization: 'amortizing', defaultRate: 0.01,
      prepaymentRate: 0.02, recoveryRate: 0.4,
      tranches: [{ name: 'Senior', balance: 700, rate: 0.04, seniority: 1 }, { name: 'Equity', balance: 300, rate: 0, seniority: 2 }],
    })
    expect(abs.status).toBe(200)
    expect((JSON.parse(abs.text) as { periods: unknown[] }).periods).toHaveLength(6)

    const rwa = await post('rwa/profile', {
      assets: [{ assetId: 'A1', referencePrice: 100 }],
      valuations: [{ assetId: 'A1', source: 's1', value: 100, valuedAt: '2026-01-01' }],
      quotes: [], settlements: [], asOf: '2026-01-05',
    })
    expect(rwa.status).toBe(200)
    expect((JSON.parse(rwa.text) as { assetCount: number }).assetCount).toBe(1)

    // 非法入参：信贷 LGD 超范围、ABS 负余额都应 400（由纯函数抛 RangeError 转成）。
    expect((await post('credit/ecl', { pd: 2, lgd: 0.5, ead: 100 })).status).toBe(400)
    const badAbs = await post('abs/waterfall', {
      poolBalance: -1, poolRate: 0, periods: 1, amortization: 'bullet', defaultRate: 0,
      prepaymentRate: 0, recoveryRate: 0, tranches: [],
    })
    expect(badAbs.status).toBe(400)
    expect(badAbs.text).toContain('error')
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

  it('maps filesystem failures to short hints and hides unknown errors', async () => {
    const service = stubService()
    service.getReport = () => { throw Object.assign(new Error('ENOENT: no such file or directory, open \'E:\\secret\\report.json\''), { code: 'ENOENT' }) }
    const api = routes(service).find(route => route.path === '/api/intelligent-work')
    if (!api) throw new Error('api route missing')
    const missing = reply()
    await api.handler(request('GET', '/api/intelligent-work/report?id=1'), missing.res, peer())
    expect(missing.status()).toBe(400)
    expect(JSON.parse(missing.text())).toEqual({ error: '文件不存在或不可读' })

    warnings.length = 0
    service.getReport = () => { throw new Error('connect ECONNREFUSED 127.0.0.1:5432') }
    const unknown = reply()
    await api.handler(request('GET', '/api/intelligent-work/report?id=1'), unknown.res, peer())
    expect(unknown.status()).toBe(400)
    expect(JSON.parse(unknown.text())).toEqual({ error: '请求处理失败，请稍后重试' })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('ECONNREFUSED')
  })
})
