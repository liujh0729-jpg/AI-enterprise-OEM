import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'
import { extractLinks, readWorkInfo } from '../../src/awb-marketing/hub/hub-download.ts'
import { normalizeRisk, RISK_SCENARIOS } from '../../src/awb-marketing/hub/hub-risk.ts'
import { normalizeHubSettings, DEFAULT_HUB_SETTINGS } from '../../src/awb-marketing/hub/hub-settings.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

function fakeContext (): Context {
  const ctx = new Context()
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    prepareCall: async () => ({
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      stream: async function * () {
        yield { type: 'text-delta', index: 0, text: '好的，我可以帮你规划。' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } as never)
  ctx.provide('credentials', {
    describe: async () => ({ configured: false, writable: true, masked: '' }),
    resolve: async () => undefined,
    set: async () => undefined,
    unset: async () => undefined,
  } as never)
  return ctx
}

async function service (): Promise<MarketingService> {
  const home = await mkdtemp(join(tmpdir(), 'marketing-hub-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext())
}

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('hub backend', () => {
  it('extracts platform links from a whole share message', () => {
    const links = extractLinks('看看这个 https://www.xiaohongshu.com/explore/abc123?xsec_token=1 复制打开&nbsp;https://v.douyin.com/iABC/ 好喜欢')
    expect(links).toEqual(['https://www.xiaohongshu.com/explore/abc123?xsec_token=1', 'https://v.douyin.com/iABC/'])
  })

  it('reads title, cover and author from page metadata', () => {
    const info = readWorkInfo('<html><head><title>美妆教程</title><meta property="og:image" content="https://x/c.jpg"><meta property="og:site_name" content="小红书"></head></html>')
    expect(info).toEqual({ title: '美妆教程', cover: 'https://x/c.jpg', author: '小红书' })
  })

  it('normalizes risk config and settings with defaults', () => {
    expect(normalizeRisk(undefined)).toMatchObject({ enabled: false, writePerMinute: 6 })
    expect(normalizeRisk({ enabled: true, writePerMinute: '3' })).toMatchObject({ enabled: true, writePerMinute: 3 })
    expect(RISK_SCENARIOS.map(item => item.key)).toEqual(['off', 'light', 'safe', 'strict'])
    expect(normalizeHubSettings({ theme: 'day', density: 'compact' })).toMatchObject({ theme: 'day', density: 'compact', saveCover: DEFAULT_HUB_SETTINGS.saveCover })
  })

  it('serves hub meta, settings, risk and MCP tools through the hub route surface', async () => {
    const app = await service()
    try {
      const hub = app.hubApi()
      const meta = await app.hubApi().meta() as { modules: Array<{ name: string }> }
      expect(meta.modules.map(item => item.name)).toEqual(expect.arrayContaining(['accounts', 'settings', 'risk', 'mcp', 'talent', 'download']))

      const settings = await hub.read('settings', new URLSearchParams()) as { settings: { theme: string }, models: unknown, mcp: { tools: Array<{ name: string }> } }
      expect(settings.settings.theme).toBe('system')
      expect(settings.mcp.tools.map(item => item.name)).toContain('hub.overview')

      const saved = await hub.write('settings/save', { theme: 'night', defaultModel: 'deepseek::deepseek-chat' }) as { theme: string, defaultModel: string }
      expect(saved).toMatchObject({ theme: 'night', defaultModel: 'deepseek::deepseek-chat' })
      expect((await hub.read('settings', new URLSearchParams()) as { settings: { theme: string } }).settings.theme).toBe('night')

      const risk = await hub.write('risk/scenario', { key: 'safe' }) as { enabled: boolean, writePerMinute: number }
      expect(risk).toMatchObject({ enabled: true, writePerMinute: 4 })

      const download = await hub.read('download', new URLSearchParams()) as { records: unknown[], assetRoot: string }
      expect(download.records).toEqual([])

      await expect(hub.read('nope', new URLSearchParams())).rejects.toThrow('接口不存在')
    } finally {
      app.dispose()
    }
  })

  it('runs the AI assistant through the model gateway and keeps conversations', async () => {
    const app = await service()
    try {
      const hub = app.hubApi()
      const chat = await hub.write('ai/chat', { prompt: '帮我规划小红书采集', model: 'deepseek::deepseek-chat' }) as { conversationId: number, reply: string }
      expect(chat.conversationId).toBeGreaterThan(0)
      expect(chat.reply).toContain('规划')
      const state = await hub.read('ai', new URLSearchParams()) as { conversations: Array<{ id: number, messages: Array<{ role: string }> }> }
      expect(state.conversations[0]?.id).toBe(chat.conversationId)
      expect(state.conversations[0]?.messages.map(item => item.role)).toEqual(['user', 'assistant'])
      await expect(hub.write('ai/chat', { prompt: '  ' })).rejects.toThrow('请先输入')
    } finally {
      app.dispose()
    }
  })
})
