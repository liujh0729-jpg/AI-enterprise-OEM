/**
 * 设备绑定服务契约（awbotdshLink）：
 * - current() 返回 link.json 里当前激活档案的地址与令牌（主机令牌按语义命名）；
 * - 未绑定时返回 null，而不是抛错或给一份空壳；
 * - refresh() 重新读档，平台离线也只保留旧资料，不让调用方失败。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, inject, name } from '../src/compose.ts'
import { createLinkService, type AWBotDSHLinkService } from '../src/account/link-service.ts'

type Transport = (input: unknown, init?: { method?: string; headers?: Headers }) => Promise<Response>

let root = ''
let home = ''
let previousHome: string | undefined

/** 一份已绑定档案：顶层字段是 active 档案的投影，与写方格式一致。 */
function profile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    baseUrl: 'https://platform.test',
    username: '张三',
    avatar: '',
    siteName: '测试站',
    userToken: 'user-token',
    token: 'bot-token',
    hostId: 7,
    hostName: 'PC · AWBotDSH',
    pairedAt: '2026-12-09T00:00:00Z',
    ...overrides,
  }
}

async function seedLink(value: Record<string, unknown>): Promise<void> {
  const row = profile(value)
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify({
    ...row,
    servers: { [String(row.baseUrl)]: row },
    active: row.baseUrl,
  }), 'utf8')
}

/** 默认传输：什么都不做，只让平台的会话/心跳请求有应答。 */
const quiet: Transport = async () => new Response(JSON.stringify({ ok: true, code: 0, data: {} }), { status: 200 })

/** 启动本插件的宿主半（不注册路由，只要服务），返回登记后的设备绑定服务。 */
async function boot(transport: Transport = quiet): Promise<AWBotDSHLinkService> {
  vi.stubGlobal('fetch', vi.fn(transport))
  const ctx = new Context()
  ctx.provide('webServer', { register: () => () => {} } as never)
  ctx.provide('settings', { mutate: async () => undefined } as never)
  ctx.provide('credentials', {
    resolve: async () => undefined, describe: async () => ({ configured: false, writable: true }), unset: async () => undefined,
  } as never)
  await ctx.plugin({ name, inject, apply }).await()
  const service = ctx.get('awbotdshLink')
  if (!service) throw new Error('设备绑定服务未提供')
  return service
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-link-service-'))
  previousHome = process.env.DSH_HOME
})

afterAll(async () => {
  // 还原而非删除：同进程里后续 spec 依赖测试专用目录，绝不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(root, { recursive: true, force: true })
})

beforeEach(async () => {
  // 每个用例独占一份 DSH_HOME：上一个用例遗留的异步写不会与这里的目录清理竞争。
  home = await mkdtemp(join(root, 'case-'))
  process.env.DSH_HOME = home
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('设备绑定服务', () => {
  it('current() 返回当前激活档案的地址与两个令牌', async () => {
    await seedLink({})
    const service = await boot()
    expect(service.current()).toEqual({
      baseUrl: 'https://platform.test',
      username: '张三',
      userToken: 'user-token',
      hostToken: 'bot-token',
      hostId: 7,
      hostName: 'PC · AWBotDSH',
      siteName: '测试站',
    })
  })

  it('未绑定时 current() 返回 null', async () => {
    const service = await boot()
    expect(service.current()).toBeNull()
  })

  it('refresh() 重新读档，外部改写的新档案立即生效', async () => {
    // 无令牌档案：既不起心跳也不补资料，这份文件不会被本插件自己改写，重读结果才是确定的。
    await seedLink({ userToken: '', token: '' })
    const service = await boot()
    await seedLink({ baseUrl: 'https://next.test', username: '李四', userToken: '', token: '', hostId: 9 })
    await service.refresh()
    expect(service.current()).toMatchObject({ baseUrl: 'https://next.test', username: '李四', hostId: 9, userToken: '', hostToken: '' })
  })

  it('平台离线时 refresh() 不抛错，档案保持原样', async () => {
    await seedLink({ token: '' })
    const service = await boot(async () => { throw new Error('网络不可达') })
    await expect(service.refresh()).resolves.toBeUndefined()
    expect(service.current()).toMatchObject({ baseUrl: 'https://platform.test', userToken: 'user-token' })
  })

  it('档案被删掉后 current() 保持原样，不凭空变成另一份', async () => {
    await seedLink({ userToken: '', token: '' })
    const service = await boot()
    await rm(join(home, 'awbotdsh-link', 'link.json'), { force: true })
    await service.refresh()
    expect(service.current()).toMatchObject({ baseUrl: 'https://platform.test', username: '张三' })
  })

  it('档案内容不是对象时也保留现有档案', async () => {
    await seedLink({ userToken: '', token: '' })
    const service = await boot()
    await writeFile(join(home, 'awbotdsh-link', 'link.json'), 'null', 'utf8')
    await service.refresh()
    expect(service.current()).toMatchObject({ baseUrl: 'https://platform.test', username: '张三' })
  })
})

describe('createLinkService 的委托关系', () => {
  it('current 直接投影来源档案，refresh 先重读再补平台资料', async () => {
    const calls: string[] = []
    const source = {
      currentBinding: () => ({
        baseUrl: 'https://platform.test', username: 'u', userToken: 'u-t', hostToken: 'h-t', hostId: 1, hostName: 'h', siteName: 's',
      }),
      reload: async () => { calls.push('reload') },
      refreshProfile: async () => { calls.push('refreshProfile') },
    }
    const service = createLinkService(source)
    expect(service.current()).toMatchObject({ userToken: 'u-t', hostToken: 'h-t' })
    await service.refresh()
    expect(calls).toEqual(['reload', 'refreshProfile'])
  })

  it('补资料失败不外溢：refresh 只抛出重读本身的失败', async () => {
    const service = createLinkService({
      currentBinding: () => null,
      reload: async () => undefined,
      refreshProfile: async () => { throw new Error('平台不可达') },
    })
    await expect(service.refresh()).resolves.toBeUndefined()
    expect(service.current()).toBeNull()
  })
})
