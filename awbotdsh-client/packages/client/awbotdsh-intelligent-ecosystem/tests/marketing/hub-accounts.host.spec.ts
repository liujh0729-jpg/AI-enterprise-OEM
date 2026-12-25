import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'
import { detectAccountFromPage, homeUrlOf, PLATFORM_LOGIN, PLATFORM_STUDIO } from '../../src/awb-marketing/hub/hub-accounts.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME
const secrets = new Map<string, string>()

function fakeContext (): Context {
  const ctx = new Context()
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    prepareCall: async () => ({
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      stream: async function * () {
        yield { type: 'text-delta', index: 0, text: 'ok' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } as never)
  ctx.provide('credentials', {
    describe: async () => ({ configured: false, writable: true, masked: '' }),
    resolve: async () => undefined,
    set: async (ref: unknown, value: string) => { secrets.set(JSON.stringify(ref), value) },
    unset: async () => undefined,
  } as never)
  return ctx
}

async function service (): Promise<MarketingService> {
  const home = await mkdtemp(join(tmpdir(), 'marketing-accounts-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext())
}

afterEach(async () => {
  secrets.clear()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('platform capabilities', () => {
  it('all supported platforms have login, home and studio entries', () => {
    expect(Object.keys(PLATFORM_LOGIN)).toHaveLength(20)
    for (const key of Object.keys(PLATFORM_LOGIN)) {
      expect(PLATFORM_LOGIN[key]?.home).toMatch(/^https:\/\//u)
      expect(PLATFORM_LOGIN[key]?.name.length).toBeGreaterThan(0)
      expect(PLATFORM_STUDIO[key]).toMatch(/^https:\/\//u)
    }
    expect(PLATFORM_LOGIN.kuaishou?.name).toBe('快手')
  })

  it('homeUrl falls back to platform home', () => {
    expect(homeUrlOf({ platform: 'douyin', homeUrl: '' })).toBe('https://www.douyin.com')
    expect(homeUrlOf({ platform: 'xhs', homeUrl: 'https://www.xiaohongshu.com/user/profile/abc' })).toBe('https://www.xiaohongshu.com/user/profile/abc')
  })
})

describe('detect account from page', () => {
  it('reads nickname from page JSON and profile URL from the address', () => {
    const html = '<title>首页 - 小红书</title><script>{"nickname":"小红书小助手","user_id":"abc123"}</script>'
    const result = detectAccountFromPage(html, 'https://www.xiaohongshu.com/user/profile/abc123', 'xhs')
    expect(result).toMatchObject({ detected: true, name: '小红书小助手', handle: 'abc123', homeUrl: 'https://www.xiaohongshu.com/user/profile/abc123' })
  })

  it('cleans platform suffixes in titles and rejects generic home titles', () => {
    expect(detectAccountFromPage('<title>阿哲数码 - 抖音</title>', 'https://www.douyin.com', 'douyin').name).toBe('阿哲数码')
    const generic = detectAccountFromPage('<title>抖音-记录美好生活</title>', 'https://www.douyin.com', 'douyin')
    expect(generic.detected).toBe(false)
    expect(generic.hint).toContain('手动')
  })

  it('reads og:title and @handle style URL', () => {
    const result = detectAccountFromPage('<meta property="og:title" content="Mia Studio">', 'https://www.instagram.com/@mia.studio', 'instagram')
    expect(result).toMatchObject({ detected: true, name: 'Mia Studio', handle: 'mia.studio', homeUrl: 'https://www.instagram.com/@mia.studio' })
  })
})

describe('accounts module multi-platform hosting', () => {
  it('imports a cookie, saves the secret to host credentials, and never leaks it', async () => {
    const app = await service()
    try {
      const hub = app.hubApi()
      const imported = await hub.write('accounts/import', {
        platform: 'kuaishou', kind: 'cookie', secret: 'sessionid=SECRET-COOKIE', name: '快手主号', handle: 'ks-main',
      }) as { id: number, account: Record<string, unknown>, saved: string }
      expect(imported.saved).toBe('host-credentials')
      expect(imported.account).toMatchObject({ platform: 'kuaishou', name: '快手主号', credentialKind: 'cookie', status: 'ACTIVE' })
      expect(JSON.stringify(imported)).not.toContain('SECRET-COOKIE')
      expect([...secrets.values()]).toContain('sessionid=SECRET-COOKIE')

      const list = await hub.read('accounts', new URLSearchParams()) as { accounts: Array<Record<string, unknown>>, platforms: Record<string, unknown>, studio: Record<string, unknown> }
      expect(list.accounts[0]?.name).toBe('快手主号')
      expect(JSON.stringify(list)).not.toContain('SECRET-COOKIE')
      expect(Object.keys(list.platforms)).toHaveLength(20)
      expect(Object.keys(list.studio)).toHaveLength(20)

      await expect(hub.write('accounts/import', { platform: 'kuaishou', kind: 'cookie', secret: ' ' })).rejects.toThrow('请粘贴')
      await expect(hub.write('accounts/import', { platform: 'unknown', kind: 'cookie', secret: 'x' })).rejects.toThrow('未知的平台')
    } finally {
      app.dispose()
    }
  })

  it('adds accounts, saves groups, and stores tags / pinned through meta', async () => {
    const app = await service()
    try {
      const hub = app.hubApi()
      const saved = await hub.write('accounts/group/save', { name: '华东矩阵', color: '#1677ff', region: 'CN' }) as { name: string, created: boolean }
      expect(saved).toMatchObject({ name: '华东矩阵', created: true })
      const created = await hub.write('accounts/add', { platform: 'bilibili', name: 'B站主号', handle: '12345', group: '华东矩阵', role: 'MAIN' }) as { id: number }
      expect(created.id).toBeGreaterThan(0)
      await hub.write('accounts/meta', { id: created.id, tags: ['测评', '主号'], pinned: true })
      const list = await hub.read('accounts', new URLSearchParams()) as { accounts: Array<Record<string, unknown>>, groups: Array<{ name: string, count: number }> }
      expect(list.accounts[0]).toMatchObject({ tags: ['测评', '主号'], pinned: true, group: '华东矩阵' })
      expect(list.groups).toEqual(expect.arrayContaining([expect.objectContaining({ name: '华东矩阵', count: 1 })]))
      await hub.write('accounts/group/delete', { name: '华东矩阵' })
      const after = await hub.read('accounts', new URLSearchParams()) as { groups: Array<{ name: string, count: number }> }
      // 组元数据删掉后，账号仍归属该组，仍会出现在分组列表里。
      expect(after.groups).toEqual(expect.arrayContaining([expect.objectContaining({ name: '华东矩阵', count: 1 })]))
      await expect(hub.write('accounts/group/delete', { id: 99 })).rejects.toThrow('分组不存在')
    } finally {
      app.dispose()
    }
  })

  it('filters accounts by platform query and overview by platform', async () => {
    const app = await service()
    try {
      const hub = app.hubApi()
      await hub.write('accounts/add', { platform: 'douyin', name: '抖音号' })
      await hub.write('accounts/add', { platform: 'xhs', name: '小红书号' })
      const onlyXhs = await hub.read('accounts', new URLSearchParams({ platform: 'xhs' })) as { accounts: Array<{ platform: string }> }
      expect(onlyXhs.accounts.map(item => item.platform)).toEqual(['xhs'])
      const overview = await hub.read('overview', new URLSearchParams({ platform: 'xhs' })) as { totalAccounts: number, platforms: Array<{ key: string }> }
      expect(overview.totalAccounts).toBe(1)
      expect(overview.platforms.map(item => item.key)).toEqual(['xhs'])
    } finally {
      app.dispose()
    }
  })
})