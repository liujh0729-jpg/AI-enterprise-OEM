/**
 * 主机 → 手机的平台下发：/AWBot 指令走契约路径 /enterprise/bot-hosts/:hostId/messages，
 * 并接受企业面 `{code:0,…}` 信封；删除设备行按编号校验。
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LinkStore } from '../src/platform/index.ts'
import { TaskBoard } from '../src/platform/task-board.ts'

let home = ''
let previousHome: string | undefined

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-phone-task-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterAll(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

beforeEach(async () => {
  await rm(join(home, 'awbotdsh-link'), { recursive: true, force: true })
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify({
    baseUrl: 'https://platform.test', username: '张三', avatar: '', siteName: '测试站',
    userToken: 'user-token', token: 'bot-token', hostId: 7, hostName: 'PC · AWBotDSH', pairedAt: '2026-12-09T00:00:00Z',
    servers: {}, active: 'https://platform.test',
  }), 'utf8')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('主机下发到手机', () => {
  it('/AWBot 指令走契约 /messages 路径，企业信封 code:0 视为成功', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('/enterprise/bot-hosts?kind=AWBOT')) {
        return new Response(JSON.stringify({ code: 0, message: 'ok', data: { list: [{ id: 5, name: 'Pixel 8', online: true }] } }), { status: 200 })
      }
      if (url.endsWith('/enterprise/bot-hosts/5/messages')) {
        return new Response(JSON.stringify({ code: 0, message: 'ok', data: { command: { commandCode: 'cmd-9' } } }), { status: 200 })
      }
      if (url.endsWith('/enterprise/bot-hosts/5/conversation')) {
        return new Response(JSON.stringify({ code: 0, message: 'ok', data: { commands: [{ commandCode: 'cmd-9', status: 'DONE', resultText: '已汇总 12 份报表' }] } }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: false, message: `unexpected: ${url}` }), { status: 500 })
    }))
    const store = new LinkStore(new TaskBoard())
    await store.init()
    const result = await store.sendPhoneTask('把本周的 xlsx 汇总成一张总表')
    expect(urls.some(url => url.endsWith('/enterprise/bot-hosts/5/messages'))).toBe(true)
    expect(urls.some(url => url.endsWith('/send'))).toBe(false)
    expect(result).toMatchObject({ hostName: 'Pixel 8', text: '已汇总 12 份报表' })
  })

  it('手机设备行缺少有效编号时报可操作错误而不是拼 NaN 地址', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = String(input)
      if (url.includes('/enterprise/bot-hosts?kind=AWBOT')) {
        return new Response(JSON.stringify({ code: 0, message: 'ok', data: { list: [{ name: '无编号手机', online: true }] } }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: false, message: `unexpected: ${url}` }), { status: 500 })
    }))
    const store = new LinkStore(new TaskBoard())
    await store.init()
    await expect(store.sendPhoneTask('测试')).rejects.toThrow('缺少有效编号')
  })

  it('删除手机设备走 DELETE 且按编号校验', async () => {
    const calls: Array<{ url: string; method: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { method?: string }) => {
      calls.push({ url: String(input), method: (init?.method || 'GET').toUpperCase() })
      return new Response(JSON.stringify({ code: 0, message: 'ok', data: { removed: true } }), { status: 200 })
    }))
    const store = new LinkStore(new TaskBoard())
    await store.init()
    await expect(store.deletePhone(5)).resolves.toMatchObject({ code: 0 })
    expect(calls.find(call => call.method === 'DELETE')).toMatchObject({ url: 'https://platform.test/api/backend/enterprise/bot-hosts/5' })
    await expect(store.deletePhone(0)).rejects.toThrow('编号无效')
    await expect(store.deletePhone('abc')).rejects.toThrow('编号无效')
  })
})
