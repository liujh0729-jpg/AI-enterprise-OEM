/**
 * 全局消息小铃铛的聚合与已读回写：
 *  - 平台（绑定后的站内通知，含 AIworkin 社交转发行）与 AIPDD 消息中心合并；
 *  - AIworkin 经两条通道重复到达时按上游编号去重；
 *  - 未绑定 / Key 无效 / 上游失败都只影响各自来源，不拖垮铃铛；
 *  - 已读按消息 id 前缀路由回原来源。
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { markAllMessagesRead, markMessageRead, readMessageCenter } from '../src/inbox/messages.ts'

const KEY = `sk-${'b'.repeat(48)}`
let home = ''
let previousHome: string | undefined

function contextWith(key?: string): Context {
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async () => key === undefined ? undefined : { value: key, source: 'file' },
    describe: async () => ({ configured: key !== undefined, writable: true }),
  } as never)
  return ctx
}

async function seedLink(profile: { baseUrl: string; userToken: string; token?: string }): Promise<void> {
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify({
    baseUrl: profile.baseUrl, userToken: profile.userToken, token: profile.token ?? 'bot-token', siteName: '测试站',
  }), 'utf8')
}

interface Route { match: (url: string, method: string) => boolean; status?: number; body: unknown }
interface Call { url: string; method: string; headers: Record<string, string> }

function stubRoutes(routes: Route[]): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: { method?: string; headers?: Record<string, string> }) => {
    const url = input
    const method = (init?.method || 'GET').toUpperCase()
    calls.push({ url, method, headers: { ...init?.headers } })
    const route = routes.find(candidate => candidate.match(url, method))
    const status = route?.status ?? (route ? 200 : 404)
    return new Response(JSON.stringify(route?.body ?? {}), { status })
  }))
  return calls
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-message-center-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterAll(async () => {
  // 还原而非删除：同一进程里后续 spec 不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

beforeEach(async () => {
  await rm(join(home, 'awbotdsh-link'), { recursive: true, force: true })
  delete process.env.AIPDD_NOTIFY_BASE_URL
  process.env.AIWORKIN_BASE_URL = 'https://aiworkin.test'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('全局消息小铃铛聚合', () => {
  it('未绑定且未配 Key：两个来源都未配置，空消息', async () => {
    stubRoutes([])
    const snapshot = await readMessageCenter(contextWith())
    expect(snapshot.items).toEqual([])
    expect(snapshot.unread).toBe(0)
    expect(snapshot.sources.platform.configured).toBe(false)
    expect(snapshot.sources.aipdd.configured).toBe(false)
  })

  it('绑定平台后显示平台消息，AIworkin 社交行归到 aiworkin 来源', async () => {
    await seedLink({ baseUrl: 'https://platform.test', userToken: 'user-token' })
    stubRoutes([{
      match: url => url.startsWith('https://platform.test/enterprise/notifications?'),
      body: { code: 0, message: '', data: { list: [
        { id: 7, category: 'platform', categoryLabel: '平台公告', level: 'info', title: '平台维护', body: '今晚维护', link: '', read: false, createdAt: '2026-12-08T10:00:00Z', source: 'local', externalId: '' },
        { id: 0, category: 'sns', categoryLabel: 'AIworkin 社交', level: 'info', title: '新私信', body: '你好', link: '', read: false, createdAt: '2026-12-08T11:00:00Z', source: 'sns', externalId: '3:88' },
      ] } },
    }])
    const snapshot = await readMessageCenter(contextWith())
    expect(snapshot.sources.platform).toMatchObject({ configured: true, available: true, unread: 2 })
    expect(snapshot.items.map(item => item.source)).toEqual(['aiworkin', 'platform'])
    expect(snapshot.items[0]?.id).toBe('aiworkin:3:88')
    expect(snapshot.items[1]?.id).toBe('platform:7')
  })

  it('绑定 AIPDD Key 后合并 AIPDD 消息，并与平台转发的 AIworkin 行去重', async () => {
    await seedLink({ baseUrl: 'https://platform.test', userToken: 'user-token' })
    stubRoutes([
      {
        match: url => url.startsWith('https://platform.test/enterprise/notifications?'),
        body: { code: 0, message: '', data: { list: [
          { id: 0, category: 'sns', categoryLabel: 'AIworkin 社交', level: 'info', title: '新私信', body: '你好', link: '', read: false, createdAt: '2026-12-08T11:00:00Z', source: 'sns', externalId: '3:88' },
        ] } },
      },
      {
        match: url => url.startsWith('https://aiworkin.test/api/v1/notifications?'),
        body: { code: 0, message: '', data: { list: [
          { id: '88', title: '新私信', content: '你好', read: false, createdAt: '2026-12-08T11:00:00Z' },
          { id: '90', title: '系统消息', content: '算力到账', read: false, createdAt: '2026-12-08T12:00:00Z' },
        ] } },
      },
      {
        match: url => url.endsWith('/api/v1/notifications/unread-count'),
        body: { code: 0, message: '', data: { count: 2 } },
      },
    ])
    const snapshot = await readMessageCenter(contextWith(KEY))
    expect(snapshot.sources.aipdd).toMatchObject({ configured: true, available: true, unread: 2 })
    // 平台转发的 AIworkin 88 与 AIPDD 直连 88 去重，只留 AIPDD 直连那条。
    expect(snapshot.items.map(item => item.id)).toEqual(['aipdd:90', 'aipdd:88'])
    expect(snapshot.unread).toBe(2)
  })

  it('消息链接归一：相对路径补全，非 http(s) 或无效地址视为无链接', async () => {
    await seedLink({ baseUrl: 'https://platform.test', userToken: 'user-token' })
    stubRoutes([
      {
        match: url => url.startsWith('https://platform.test/enterprise/notifications?'),
        body: { code: 0, message: '', data: { list: [
          { id: 1, title: '相对路径', body: '', link: '/docs/notice', read: true, createdAt: '2026-12-08T10:00:00Z', source: 'local', externalId: '' },
          { id: 2, title: '绝对地址', body: '', link: 'https://example.com/a?b=1', read: true, createdAt: '2026-12-08T10:01:00Z', source: 'local', externalId: '' },
        ] } },
      },
      {
        match: url => url.startsWith('https://aiworkin.test/api/v1/notifications?'),
        body: { code: 0, message: '', data: { list: [
          { id: '91', title: 'A2A 匹配已完成', content: '已找到候选', link: '/a2a/match/1', read: false, createdAt: '2026-12-08T12:00:00Z' },
          { id: '92', title: '自定义协议', content: '', link: 'qoder://resource/a2a', read: false, createdAt: '2026-12-08T12:01:00Z' },
          { id: '93', title: '无效地址', content: '', link: 'http://user:pass@bad.test/x', read: false, createdAt: '2026-12-08T12:02:00Z' },
          { id: '94', title: '无链接', content: '', read: false, createdAt: '2026-12-08T12:03:00Z' },
        ] } },
      },
      {
        match: url => url.endsWith('/api/v1/notifications/unread-count'),
        body: { code: 0, message: '', data: { count: 4 } },
      },
    ])
    const snapshot = await readMessageCenter(contextWith(KEY))
    const linkOf = (id: string): string => snapshot.items.find(item => item.id === id)?.link ?? '<missing>'
    expect(linkOf('platform:1')).toBe('https://platform.test/docs/notice')
    expect(linkOf('platform:2')).toBe('https://example.com/a?b=1')
    expect(linkOf('aipdd:91')).toBe('https://aiworkin.test/a2a/match/1')
    expect(linkOf('aipdd:92')).toBe('')
    expect(linkOf('aipdd:93')).toBe('')
    expect(linkOf('aipdd:94')).toBe('')
  })

  it('AIPDD Key 无效时只标记该来源不可用，平台消息照常', async () => {
    await seedLink({ baseUrl: 'https://platform.test', userToken: 'user-token' })
    stubRoutes([
      {
        match: url => url.startsWith('https://platform.test/enterprise/notifications?'),
        body: { code: 0, message: '', data: { list: [
          { id: 1, category: 'account', categoryLabel: '账号', level: 'info', title: '登录提醒', body: '', link: '', read: false, createdAt: '2026-12-08T09:00:00Z', source: 'local', externalId: '' },
        ] } },
      },
      { match: url => url.startsWith('https://aiworkin.test/api/v1/notifications?'), status: 401, body: { code: 401, message: 'unauthorized', data: null } },
    ])
    const snapshot = await readMessageCenter(contextWith(KEY))
    expect(snapshot.sources.platform.available).toBe(true)
    expect(snapshot.sources.aipdd.available).toBe(false)
    expect(snapshot.sources.aipdd.error).toContain('AIPDD API Key')
    expect(snapshot.items.map(item => item.id)).toEqual(['platform:1'])
  })

  it('平台 401 时提示重新绑定，AIPDD 不受影响', async () => {
    await seedLink({ baseUrl: 'https://platform.test', userToken: 'user-token' })
    stubRoutes([
      { match: url => url.startsWith('https://platform.test/enterprise/notifications?'), status: 401, body: { code: 401, message: 'expired', data: null } },
      { match: url => url.startsWith('https://aiworkin.test/api/v1/notifications?'), body: { code: 0, message: '', data: { list: [{ id: '5', title: 'AIPDD 消息', content: '', read: false, createdAt: '2026-12-08T08:00:00Z' }] } } },
    ])
    const snapshot = await readMessageCenter(contextWith(KEY))
    expect(snapshot.sources.platform.error).toContain('重新完成设备绑定')
    expect(snapshot.sources.platform.available).toBe(false)
    expect(snapshot.sources.aipdd.available).toBe(true)
  })

  it('已读按前缀路由回原来源', async () => {
    await seedLink({ baseUrl: 'https://platform.test', userToken: 'user-token' })
    const calls = stubRoutes([
      { match: url => url.endsWith('/enterprise/notifications/7/read'), body: { code: 0, message: '', data: null } },
      { match: url => url.endsWith('/enterprise/notifications/sns/3%3A88/read'), body: { code: 0, message: '', data: null } },
      { match: url => url.endsWith('/api/v1/notifications/90/read'), body: { code: 0, message: '', data: null } },
    ])
    const ctx = contextWith(KEY)
    await markMessageRead(ctx, 'platform:7')
    await markMessageRead(ctx, 'aiworkin:3:88')
    await markMessageRead(ctx, 'aipdd:90')
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([
      'POST https://platform.test/enterprise/notifications/7/read',
      'POST https://platform.test/enterprise/notifications/sns/3%3A88/read',
      'POST https://aiworkin.test/api/v1/notifications/90/read',
    ])
  })

  it('全部已读：两个来源各自尽力，一个失败不影响另一个', async () => {
    await seedLink({ baseUrl: 'https://platform.test', userToken: 'user-token' })
    stubRoutes([
      { match: url => url.endsWith('/enterprise/notifications/read-all'), status: 500, body: { code: 500, message: 'boom', data: null } },
      { match: url => url.endsWith('/api/v1/notifications/read-all'), body: { code: 0, message: '', data: { updated: 3 } } },
    ])
    const result = await markAllMessagesRead(contextWith(KEY))
    expect(result).toEqual({ platform: false, aipdd: true })
  })

  it('已读写请求带合法幂等键：同一消息重试同键，全部已读每次新键', async () => {
    await seedLink({ baseUrl: 'https://platform.test', userToken: 'user-token' })
    const calls = stubRoutes([
      { match: url => url.endsWith('/read'), body: { code: 0, message: '', data: null } },
      { match: url => url.endsWith('/read-all'), body: { code: 0, message: '', data: { updated: 0 } } },
    ])
    const ctx = contextWith(KEY)
    await markMessageRead(ctx, 'aipdd:90')
    await markMessageRead(ctx, 'aipdd:90')
    await markAllMessagesRead(ctx)
    await markAllMessagesRead(ctx)
    const keys = calls.map(call => call.headers['Idempotency-Key'] ?? '')
    for (const key of keys) expect(key).toMatch(/^[A-Za-z0-9_-]{16,100}$/)
    expect(keys[0]).toBe(keys[1])
    // 两次全部已读：平台、AIPDD 各一次，两次之间键必须不同。
    expect(keys[2]).not.toBe(keys[4])
    expect(keys[3]).not.toBe(keys[5])
  })
})
