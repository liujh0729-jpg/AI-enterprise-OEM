/**
 * 退出登录的宿主侧行为：先带主机令牌让平台把本机置为离线，再清空 link.json 的账号与配对凭据；
 * 平台不可达时本机仍然完成退出，不会把凭据留在盘上。
 */
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, inject, name } from '../src/compose.ts'

type Transport = (input: unknown, init?: { method?: string; headers?: Headers }) => Promise<Response>
interface RouteResult { status: number; body: Record<string, unknown> }

let root = ''
let home = ''
let previousHome: string | undefined

async function seedLink(overrides: Record<string, unknown> = {}): Promise<void> {
  const profile = {
    baseUrl: 'https://platform.test', username: '张三', avatar: '', siteName: '测试站',
    userToken: 'user-token', token: 'bot-token', hostId: 7, hostName: 'PC · AWBotDSH', pairedAt: '2026-12-09T00:00:00Z',
    ...overrides,
  }
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify({
    ...profile,
    servers: { 'https://platform.test': profile },
    active: profile.baseUrl,
  }), 'utf8')
}

async function readSaved(): Promise<Record<string, unknown>> {
  const saved: unknown = JSON.parse(await readFile(join(home, 'awbotdsh-link', 'link.json'), 'utf8'))
  return typeof saved === 'object' && saved !== null ? saved as Record<string, unknown> : {}
}

/** 启动本插件的宿主半，返回按 action 调用 /api/platform/link 的驱动器。 */
async function boot(
  transport: Transport,
  remoteControl?: Record<string, unknown>,
): Promise<(action: string, payload?: Record<string, unknown>) => Promise<RouteResult>> {
  vi.stubGlobal('fetch', vi.fn(transport))
  const ctx = new Context()
  if (remoteControl) ctx.provide('dshRemoteControl', remoteControl)
  let handler: ((req: IncomingMessage, res: ServerResponse, peer?: unknown) => Promise<void>) | null = null
  ctx.provide('webServer', {
    register: (route: { path: string; handler: typeof handler }) => {
      if (route.path === '/api/platform/link') handler = route.handler
      return () => {}
    },
  } as never)
  ctx.provide('settings', { mutate: async () => undefined } as never)
  ctx.provide('credentials', {
    resolve: async () => undefined, describe: async () => ({ configured: false, writable: true }), unset: async () => undefined,
  } as never)
  await ctx.plugin({ name, inject, apply }).await()
  if (!handler) throw new Error('设备绑定宿主路由未注册')
  const active = handler as (req: IncomingMessage, res: ServerResponse, peer?: unknown) => Promise<void>
  return async (action: string, payload: Record<string, unknown> = {}) => {
    const req = Readable.from([JSON.stringify({ method: action, ...payload })]) as unknown as IncomingMessage
    ;(req as unknown as { url: string }).url = `/api/platform/link/${action}`
    ;(req as unknown as { method: string }).method = 'POST'
    let status = 0
    let raw = ''
    const res = {
      writeHead: (code: number) => { status = code },
      end: (chunk?: string) => { raw = chunk ?? '' },
    } as unknown as ServerResponse
    await active(req, res, { principal: { kind: 'owner' } })
    const body: unknown = JSON.parse(raw || '{}')
    return { status, body: typeof body === 'object' && body !== null ? body as Record<string, unknown> : {} }
  }
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-link-logout-'))
  previousHome = process.env.DSH_HOME
})

afterAll(async () => {
  // 还原而非删除：同进程里后续 spec 依赖测试专用目录，绝不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(root, { recursive: true, force: true })
})

beforeEach(async () => {
  // 每个用例独占一份 DSH_HOME：上一个用例遗留的异步写（refreshProfile、心跳）不会与这里的目录清理竞争。
  home = await mkdtemp(join(root, 'case-'))
  process.env.DSH_HOME = home
  await seedLink()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('设备绑定退出登录', () => {
  it('退出前用主机令牌通知平台置离线，并清空本机凭据', async () => {
    const calls: Array<{ url: string; method: string; token: string }> = []
    const invoke = await boot(async (input, init) => {
      const headers = new Headers(init?.headers)
      calls.push({ url: String(input), method: (init?.method || 'GET').toUpperCase(), token: headers.get('x-bot-token') || '' })
      return new Response(JSON.stringify({ ok: true, code: 0, data: {} }), { status: 200 })
    })
    const response = await invoke('logout')
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ loggedIn: false, paired: false, baseUrl: '' })
    const offline = calls.find(call => call.url === 'https://platform.test/api/public/awbotdsh/logout')
    expect(offline).toMatchObject({ method: 'POST', token: 'bot-token' })
    expect(await readSaved()).toMatchObject({ baseUrl: '', userToken: '', token: '', servers: {}, active: '' })
  })

  it('平台不可达时仍然完成本机退出', async () => {
    const invoke = await boot(async (input) => {
      if (String(input).endsWith('/logout')) throw new Error('网络不可达')
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    const response = await invoke('logout')
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ loggedIn: false, paired: false })
    expect(await readSaved()).toMatchObject({ baseUrl: '', userToken: '', token: '' })
  })
})

describe('设备绑定解绑', () => {
  it('解绑时一并清理本机 Remote 凭据', async () => {
    const cleared: number[] = []
    const invoke = await boot(
      async () => new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 }),
      { logout: async () => { cleared.push(1) } },
    )
    const response = await invoke('unbind')
    expect(response.status).toBe(200)
    expect(cleared).toHaveLength(1)
  })
})

describe('重新提交绑定', () => {
  it('账号冲突时解除旧绑定且不重复使用已消费的绑定码', async () => {
    let attempts = 0
    const cleared: number[] = []
    const invoke = await boot(async () => new Response(JSON.stringify({ ok: true, code: 0, data: {} }), { status: 200 }), {
      logout: async () => { cleared.push(1) },
      claimBinding: async () => {
        attempts += 1
        throw new Error('PAIRING_ACCOUNT_CONFLICT')
      },
    })
    const response = await invoke('claim', { baseUrl: 'https://platform.test', code: 'AB12-CD34' })
    expect(attempts).toBe(1)
    expect(cleared).toHaveLength(1)
    expect(String(response.body.error)).toContain('已解除本机旧绑定')
    expect(String(response.body.error)).toContain('重新生成配对码')
    expect(await readSaved()).toMatchObject({ baseUrl: '', userToken: '', token: '', servers: {}, active: '' })
  })

  it('平台返回绑定码已使用时给出可操作的中文提示，不显示原始错误码', async () => {
    const invoke = await boot(async () => new Response(JSON.stringify({ ok: true, code: 0, data: {} }), { status: 200 }), {
      claimBinding: async () => { throw new Error('BIND_CODE_USED') },
    })
    const response = await invoke('claim', { baseUrl: 'https://platform.test', code: 'AB12-CD34' })
    const error = String(response.body.error)
    expect(error).toContain('绑定码已被使用')
    expect(error).toContain('重新生成配对码')
    expect(error).not.toContain('BIND_CODE_USED')
  })
})

describe('退出与重新绑定的凭据闭环', () => {
  it('退出时也清理本机 Remote 凭据，换账号再绑不再被旧凭据拦成冲突', async () => {
    const cleared: number[] = []
    const invoke = await boot(
      async () => new Response(JSON.stringify({ ok: true, code: 0, data: {} }), { status: 200 }),
      { logout: async () => { cleared.push(1) } },
    )
    const response = await invoke('logout')
    expect(response.status).toBe(200)
    expect(cleared).toHaveLength(1)
  })

  it('登录成功但主机登记失败时，平台会话仍落盘并给出可重试的报错', async () => {
    const invoke = await boot(async (input) => {
      const url = String(input)
      if (url.includes('/api/public/awbotdsh/login')) {
        return new Response(JSON.stringify({
          ok: true, token: 'pt-1', user: { username: '李四' }, site: { name: '正式站' },
        }), { status: 200 })
      }
      if (url.includes('/enterprise/bot-hosts/pair')) {
        return new Response(JSON.stringify({ ok: false, message: '登记不上' }), { status: 500 })
      }
      return new Response(JSON.stringify({ ok: true, data: { list: [] } }), { status: 200 })
    })
    const response = await invoke('login', { baseUrl: 'https://platform.test', username: 'lisi', password: 'pw' })
    expect(String(response.body.error)).toContain('平台账号已登录，桌面主机登记失败')
    expect(String(response.body.error)).toContain('再点一次「登录」')
    const saved = await readSaved()
    expect(saved).toMatchObject({ baseUrl: 'https://platform.test', userToken: 'pt-1', token: '', username: '李四', siteName: '正式站' })
  })

  it('平台调用遇到 401 时整份档案清空，界面上的旧身份不再滞留', async () => {
    const invoke = await boot(async () => new Response('{}', { status: 401 }))
    const response = await invoke('qr')
    expect(String(response.body.error)).toContain('身份已清除')
    expect(await readSaved()).toMatchObject({ baseUrl: '', username: '', userToken: '', token: '', servers: {}, active: '' })
  })
})

describe('撤销后换账号重绑，前后端与数据必须统一', () => {
  const refuseSession = async (input: unknown) => {
    const url = String(input)
    if (url.includes('/api/public/awbotdsh/session') || url.includes('/api/public/awbotdsh/heartbeat')) {
      return new Response(JSON.stringify({ ok: false }), { status: 403 })
    }
    if (url.includes('/api/public/awbotdsh/login')) {
      return new Response(JSON.stringify({
        ok: true, token: 'pt-2', user: { username: '李四', avatar: 'https://platform.test/li.png' }, site: { name: '新站' },
      }), { status: 200 })
    }
    if (url.includes('/enterprise/bot-hosts/pair')) {
      return new Response(JSON.stringify({ ok: true, code: 0, data: { token: 'bot-2', host: { id: 9, name: 'PC · AWBotDSH' } } }), { status: 200 })
    }
    return new Response(JSON.stringify({ ok: true, code: 0, data: {} }), { status: 200 })
  }

  it('退出后重新登录另一账号：状态与 link.json 只剩新账号', async () => {
    const invoke = await boot(refuseSession)
    expect((await invoke('logout')).status).toBe(200)
    const response = await invoke('login', { baseUrl: 'https://platform.test', username: 'lisi', password: 'pw' })
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ username: '李四', loggedIn: true, paired: true, active: 'https://platform.test' })
    const saved = await readSaved()
    const text = JSON.stringify(saved)
    expect(text).not.toContain('张三')
    expect(text).not.toContain('user-token')
    expect(text).not.toContain('bot-token')
    expect(saved).toMatchObject({ username: '李四', userToken: 'pt-2', token: 'bot-2', hostId: 9, avatar: 'https://platform.test/li.png' })
    const servers = saved.servers as Record<string, Record<string, unknown>>
    expect(Object.keys(servers)).toEqual(['https://platform.test'])
    // 顶层字段必须与 active 档案一致（投影不变量）。
    expect(servers[String(saved.active)]).toMatchObject({ username: '李四', userToken: 'pt-2', token: 'bot-2' })
  })

  it('解绑后用绑定码换账号：新档案不带着旧账号的头像', async () => {
    await seedLink({ avatar: 'https://platform.test/old.png' })
    const invoke = await boot(refuseSession, {
      claimBinding: async () => ({
        displayName: '王五', platformToken: 'pt-3', siteName: '新站',
        bot: { token: 'bot-3', hostId: 12, hostName: 'PC · AWBotDSH' },
      }),
    })
    expect((await invoke('unbind')).status).toBe(200)
    expect(await readSaved()).toMatchObject({ baseUrl: '', username: '', servers: {}, active: '' })
    const response = await invoke('claim', { baseUrl: 'https://platform.test', code: 'AB12-CD34' })
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ username: '王五', loggedIn: true, paired: true })
    const saved = await readSaved()
    expect(saved).toMatchObject({ username: '王五', avatar: '', userToken: 'pt-3', token: 'bot-3', hostId: 12 })
    const text = JSON.stringify(saved)
    expect(text).not.toContain('张三')
    expect(text).not.toContain('old.png')
    expect(text).not.toContain('user-token')
  })

  it('重绑后模拟客户端重启：界面身份与磁盘档案一致', async () => {
    const invoke = await boot(refuseSession, {
      claimBinding: async () => ({
        displayName: '王五', platformToken: 'pt-3', bot: { token: 'bot-3', hostId: 12, hostName: 'PC · AWBotDSH' },
      }),
    })
    await invoke('logout')
    await invoke('claim', { baseUrl: 'https://platform.test', code: 'AB12-CD34' })
    const reboot = await boot(refuseSession)
    const status = await reboot('status')
    const saved = await readSaved()
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({
      username: String(saved.username), baseUrl: String(saved.baseUrl),
      loggedIn: true, paired: true, active: String(saved.active),
    })
    const listed = status.body.servers as Array<Record<string, unknown>>
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ baseUrl: 'https://platform.test', username: '王五', active: true })
  })

  it('迟到的旧会话应答不能复活已退出的身份', async () => {
    const gate: { release: ((value: Response) => void) | null } = { release: null }
    const invoke = await boot(async (input) => {
      if (String(input).includes('/api/public/awbotdsh/session')) {
        return new Promise<Response>((resolve) => { gate.release = resolve })
      }
      return new Response(JSON.stringify({ ok: true, code: 0, data: {} }), { status: 200 })
    })
    await invoke('logout')
    // 退出前挂起的会话应答现在才落地：令牌已换，整次作废，不能把张三写回去。
    gate.release?.(new Response(JSON.stringify({
      ok: true, user: { username: '张三', avatar: 'https://platform.test/old.png' }, site: { name: '测试站' },
    }), { status: 200 }))
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    const saved = await readSaved()
    expect(JSON.stringify(saved)).not.toContain('张三')
    expect(saved).toMatchObject({ baseUrl: '', username: '', userToken: '' })
  })
})
