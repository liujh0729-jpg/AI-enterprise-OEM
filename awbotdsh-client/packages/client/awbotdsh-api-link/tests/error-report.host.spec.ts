/**
 * 客户端的错误自动上报与自动修复请求：
 * - 未绑定时上报进本地队列；绑定后 POST /enterprise/client-errors 并带用户令牌；
 * - 路由 error-report / error-report-status / error-fix-request 的行为，状态接口不泄漏令牌与平台地址；
 * - 自动修复通道未注入时返回可操作提示，注入后透传模块/内容/详情。
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformCommands } from '../src/account/commands.ts'
import { acceptHostClaim } from '../src/account/claim.ts'
import { LinkStore } from '../src/account/facade.ts'
import { AccountStore } from '../src/account/store.ts'
import { runAsJob } from '../src/core/jobs.ts'
import { EnvironmentMonitor } from '../src/environment/monitor.ts'
import { ErrorReportClient } from '../src/inbox/error-report.ts'
import { PhoneMessageBridge } from '../src/mobile/bridge.ts'
import { DirectLink } from '../src/mobile/direct-link.ts'
import { PluginPackageService } from '../src/network/plugin-packages.ts'
import { inboxRoutes } from '../src/routes/inbox.ts'
import type { RouteHandler, RouteDeps } from '../src/routes/types.ts'
import { TaskBoard } from '../src/tasks/board.ts'

const TOKEN = 'secret-user-token'
const BASE = 'https://platform.example.com'
const ENDPOINT = `${BASE}/api/backend/enterprise/client-errors`

let root = ''
let home = ''
let previousHome: string | undefined

async function seedLink(profile?: { baseUrl: string; userToken: string }): Promise<void> {
  if (!profile) return
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify({
    baseUrl: profile.baseUrl, username: '张三', avatar: '', siteName: '测试站',
    userToken: profile.userToken, token: 'bot-token', hostId: 7, hostName: 'PC · AWBotDSH',
    pairedAt: '2026-12-09T00:00:00Z', servers: {}, active: profile.baseUrl,
  }), 'utf8')
}

interface FetchCall { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> }

/** 统一桩：记录每次 fetch，按需返回企业信封 `{code:0}`。 */
function stubFetch(): FetchCall[] {
  const calls: FetchCall[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const url = String(input)
    const method = (init?.method || 'GET').toUpperCase()
    const headers = Object.fromEntries(new Headers(init?.headers))
    const body: unknown = init?.body ? JSON.parse(init.body) : {}
    calls.push({ url, method, headers, body: typeof body === 'object' && body !== null ? body as Record<string, unknown> : {} })
    return new Response(JSON.stringify({ code: 0, message: 'ok', data: {} }), { status: 200 })
  }))
  return calls
}

/** 与 compose.ts 相同的 RouteDeps 装配，只保留路由用到的真实对象。 */
function depsOf(ctx: Context, store: LinkStore): RouteDeps {
  const board = new TaskBoard()
  const directLink = new DirectLink()
  return {
    ctx,
    store,
    board,
    directLink,
    phoneBridge: new PhoneMessageBridge({ link: directLink, control: () => undefined }),
    envMonitor: new EnvironmentMonitor(ctx),
    assetsService: undefined,
    pluginPackages: new PluginPackageService(ctx, { p2pEnabled: () => false, seedEndpoint: () => '' }),
    commands: new PlatformCommands({
      account: store.account, models: store.models, board, ctx: () => null,
      logger: { info: () => undefined, warn: () => undefined },
    }),
    servicesCtx: () => null,
    closeUserTask: () => undefined,
    settleUserTask: () => undefined,
    watchPhoneTask: () => undefined,
    acceptHostClaim,
    runAsJob,
  }
}

function actionOf(routes: Record<string, RouteHandler>, name: string): RouteHandler {
  const handler = routes[name]
  if (!handler) throw new Error(`缺少路由 ${name}`)
  return handler
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-error-report-'))
  previousHome = process.env.DSH_HOME
})

afterAll(async () => {
  // 还原而非删除：同进程里后续 spec 不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(root, { recursive: true, force: true })
})

beforeEach(async () => {
  home = await mkdtemp(join(root, 'case-'))
  process.env.DSH_HOME = home
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ErrorReportClient 上报', () => {
  it('未绑定时进入本地队列', async () => {
    const account = new AccountStore({ remote: () => undefined })
    await account.init()
    const client = new ErrorReportClient(account)
    const result = await client.report({ module: 'chat', content: '发送消息失败' })
    expect(result).toEqual({ delivered: false, queued: true, pending: 1 })
    expect(client.pending()[0]?.module).toBe('chat')
    expect(client.pendingCount()).toBe(1)
  })

  it('已绑定时 POST /enterprise/client-errors 并带用户令牌', async () => {
    await seedLink({ baseUrl: BASE, userToken: TOKEN })
    const calls = stubFetch()
    const account = new AccountStore({ remote: () => undefined })
    await account.init()
    const client = new ErrorReportClient(account)
    const result = await client.report({ module: 'chat', content: '发送消息失败' })
    expect(result).toEqual({ delivered: true, queued: false, pending: 0 })
    const call = calls.find(item => item.url === ENDPOINT)
    expect(call).toBeDefined()
    expect(call?.method).toBe('POST')
    expect(call?.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(call?.body).toEqual({ module: 'chat', content: '发送消息失败' })
  })
})

describe('LinkStore 绑定后自动补发队列', () => {
  it('claim 成功后自动补发未绑定期间缓存的报告', async () => {
    const store = new LinkStore(new TaskBoard(), {
      remote: () => ({
        claimBinding: async () => ({
          account: '张三', displayName: '张三', platformToken: TOKEN, siteName: '测试站',
          bot: { token: 'bot-token', hostId: 7, hostName: 'PC · AWBotDSH' },
        }),
      }),
    })
    await store.init()
    expect(await store.reportError({ module: '模块', content: '错误' })).toEqual({ delivered: false, queued: true, pending: 1 })
    // 模拟设备刚完成绑定：账号状态变为已绑定，但尚未触发补发。
    await seedLink({ baseUrl: BASE, userToken: TOKEN })
    await store.account.reload()
    const calls = stubFetch()
    await store.claim(BASE, 'ABCD-1234')
    await vi.waitFor(() => {
      expect(calls.some(call => call.url === ENDPOINT)).toBe(true)
    })
    const call = calls.find(item => item.url === ENDPOINT)
    expect(call?.method).toBe('POST')
    expect(call?.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(call?.body).toEqual({ module: '模块', content: '错误' })
    await vi.waitFor(() => {
      expect(store.errorReporter.pendingCount()).toBe(0)
    })
  })

  it('refreshProfile 完成后自动补发未绑定期间缓存的报告', async () => {
    const store = new LinkStore(new TaskBoard())
    await store.init()
    expect(await store.reportError({ module: '模块', content: '错误' })).toEqual({ delivered: false, queued: true, pending: 1 })
    await seedLink({ baseUrl: BASE, userToken: TOKEN })
    await store.account.reload()
    const calls = stubFetch()
    await store.refreshProfile()
    await vi.waitFor(() => {
      expect(calls.some(call => call.url === ENDPOINT)).toBe(true)
    })
    expect(calls.find(item => item.url === ENDPOINT)?.body).toEqual({ module: '模块', content: '错误' })
    await vi.waitFor(() => {
      expect(store.errorReporter.pendingCount()).toBe(0)
    })
  })
})

describe('inboxRoutes 错误上报与修复动作', () => {
  it('error-report 与 error-report-status 不泄漏令牌与平台地址', async () => {
    await seedLink({ baseUrl: BASE, userToken: TOKEN })
    stubFetch()
    const ctx = new Context()
    const store = new LinkStore(new TaskBoard())
    await store.init()
    const routes = inboxRoutes(depsOf(ctx, store))
    const report = await actionOf(routes, 'error-report')({
      url: new URL('http://local/api/platform/link/error-report'),
      body: { module: 'chat', content: '发送消息失败' },
    })
    expect(report).toEqual({ delivered: true, queued: false, pending: 0 })
    const status = await actionOf(routes, 'error-report-status')({
      url: new URL('http://local/api/platform/link/error-report-status'),
      body: {},
    })
    expect(status).toEqual({ bound: true, pending: 0, queued: [] })
    const text = JSON.stringify(status)
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain(BASE)
  })

  it('error-fix-request 未注入通道时返回提示，注入后透传模块/内容/详情', async () => {
    const ctx = new Context()
    const store = new LinkStore(new TaskBoard())
    await store.init()
    const routes = inboxRoutes(depsOf(ctx, store))
    const request = actionOf(routes, 'error-fix-request')
    const call = (body: Record<string, unknown>) => ({ url: new URL('http://local/api/platform/link/error-fix-request'), body })

    const without = await request(call({ module: 'chat', content: '发送消息失败' }))
    expect(without).toEqual({ ok: false, message: '自动修复服务尚未就绪，请稍后在 Agent 对话框里手动描述问题' })

    const received: Array<{ module: string; content: string; detail?: string }> = []
    store.setFixRequester(async (input) => {
      received.push(input)
      return { ok: true, message: '已开始修复' }
    })
    const withFix = await request(call({ module: 'chat', content: '发送消息失败', detail: '{"status":500}' }))
    expect(withFix).toEqual({ ok: true, message: '已开始修复' })
    expect(received).toEqual([{ module: 'chat', content: '发送消息失败', detail: '{"status":500}' }])
  })
})
