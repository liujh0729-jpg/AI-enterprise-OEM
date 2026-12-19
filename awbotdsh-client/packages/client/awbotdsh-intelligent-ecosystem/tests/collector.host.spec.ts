import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InsightCollector, subscriptionDue } from '../src/collector.ts'
import type { LlmRunner } from '../src/llm.ts'
import { InsightStore } from '../src/store.ts'
import type { InsightSettings, InsightSubscription } from '../src/types.ts'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const settings: InsightSettings = {
  parserSelection: null,
  collectionEnabled: true,
  autoCollectEnabled: true,
  maxItemsPerRun: 10,
  mediaApiEnabled: false,
}

let root = ''
let store: InsightStore | null = null

function llmStub (): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'test', model: 'test' }),
    complete: async () => '',
    json: async () => [{
      title: '针织开衫',
      url: 'https://shop.example/1',
      platform: 'custom',
      price: '199',
      sales: '1.2万',
      elementTags: ['针织', '秋冬'],
      colors: ['黑色'],
    }],
  }
}

function collector (): InsightCollector {
  if (!store) throw new Error('store missing')
  return new InsightCollector({
    web: {
      fetch: async () => ({
        statusCode: 200,
        truncated: false,
        body: { kind: 'html', content: `<html><body>${'公开商品列表内容 '.repeat(10)}</body></html>` },
      }),
      search: async () => ({ sources: [] }),
    },
    llm: llmStub(),
    store,
    readSettings: () => settings,
  })
}

async function seed (): Promise<void> {
  if (!store) throw new Error('store missing')
  const now = new Date(NOW).toISOString()
  await store.mutate((db) => {
    db.sources.push({
      id: 1,
      name: '示例列表页',
      scope: 'trend',
      purpose: 'trend-element',
      kind: 'customSite',
      platform: 'custom',
      keyword: '',
      urlTemplate: 'https://example.com/list',
      siteUrl: '',
      pageObject: 'custom',
      loginRequired: false,
      status: 'active',
      note: '',
      createdAt: now,
      updatedAt: now,
    })
  })
}

function subscription (overrides: Partial<InsightSubscription> = {}): InsightSubscription {
  return {
    id: 1,
    name: '每日趋势',
    scope: 'trend',
    purpose: 'trend-element',
    sourceIds: [1],
    frequency: 'daily',
    status: 'active',
    lastRunAt: null,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    ...overrides,
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-insight-collector-'))
  store = new InsightStore(join(root, 'store.json'))
  await store.init()
  await seed()
})

afterEach(async () => {
  store = null
  await rm(root, { recursive: true, force: true })
})

describe('insight collector', () => {
  it('collects a public page, extracts products, and dedupes the next run', async () => {
    const service = collector()
    const first = await service.collectNow({ scope: 'trend' })
    expect(first.inserted).toBe(1)
    expect(first.failed).toBe(0)
    const second = await service.collectNow({ scope: 'trend' })
    expect(second.inserted).toBe(0)
    const snapshot = store?.snapshot()
    const runs = snapshot?.runs ?? []
    expect(snapshot?.products).toHaveLength(1)
    expect(snapshot?.products[0]?.colors).toEqual(['黑色'])
    expect(runs[runs.length - 1]?.skipped).toBe(1)
  })

  it('runs due subscriptions on tick and records lastRunAt', async () => {
    if (!store) throw new Error('store missing')
    await store.mutate((db) => { db.subscriptions.push(subscription()) })
    const service = collector()
    await service.tick(NOW)
    const snapshot = store.snapshot()
    expect(snapshot.products).toHaveLength(1)
    expect(snapshot.subscriptions[0]?.lastRunAt).toBe(new Date(NOW).toISOString())
    expect(snapshot.runs[0]?.mode).toBe('manual')
  })

  it('dispose 清掉启动定时器，卸载后不再触发采集', async () => {
    if (!store) throw new Error('store missing')
    await store.mutate((db) => { db.subscriptions.push(subscription()) })
    vi.useFakeTimers()
    try {
      const service = collector()
      service.start()
      service.dispose()
      // 5 秒后的首次 tick 与每分钟的定时 tick 都不应再跑
      await vi.advanceTimersByTimeAsync(65_000)
      expect(store.snapshot().runs).toHaveLength(0)
      expect(store.snapshot().subscriptions[0]?.lastRunAt).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts in-flight collection when the plugin is disposed', async () => {
    if (!store) throw new Error('store missing')
    let aborted = false
    let markStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const pending = new InsightCollector({
      web: {
        fetch: async (_request, signal) => new Promise((resolve) => {
          markStarted?.()
          const finish = (): void => {
            aborted = true
            resolve({ statusCode: 200, truncated: false, body: { kind: 'text', content: '' } })
          }
          if (signal?.aborted) finish()
          else signal?.addEventListener('abort', finish, { once: true })
        }),
        search: async () => ({ sources: [] }),
      },
      llm: llmStub(),
      store,
      readSettings: () => settings,
    })
    const running = pending.collectNow({ scope: 'trend' })
    await started
    pending.dispose()
    const result = await running
    expect(aborted).toBe(true)
    expect(result.runs[0]?.status).toBe('FAILED')
  })

  it('定时采集写库失败时只记录告警，不把拒绝变成宿主未处理拒绝', async () => {
    vi.useFakeTimers()
    const warnings: string[] = []
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    try {
      const locked = {
        snapshot: () => { throw new Error('database is locked') },
        mutate: async () => { throw new Error('database is locked') },
      }
      const service = new InsightCollector({
        web: {
          fetch: async () => ({ statusCode: 200, truncated: false, body: { kind: 'text', content: '' } }),
          search: async () => ({ sources: [] }),
        },
        llm: llmStub(),
        store: locked as unknown as InsightStore,
        readSettings: () => settings,
        logger: { info: () => {}, warn: (message) => { warnings.push(message) } },
      })
      process.on('unhandledRejection', onUnhandled)
      service.start()
      // 启动后 5 秒的首次 tick 会撞上写库失败
      await vi.advanceTimersByTimeAsync(5000)
      await vi.advanceTimersByTimeAsync(0)
      process.off('unhandledRejection', onUnhandled)
      expect(unhandled).toHaveLength(0)
      expect(warnings.join('\n')).toContain('智慧分析定时采集异常')
      expect(warnings.join('\n')).toContain('database is locked')
      service.dispose()
    } finally {
      process.off('unhandledRejection', onUnhandled)
      vi.useRealTimers()
    }
  })

  it('显式调用 tick 仍把写库失败抛给调用方，不吞掉需要用户看到的错误', async () => {
    const locked = {
      snapshot: () => { throw new Error('database is locked') },
      mutate: async () => { throw new Error('database is locked') },
    }
    const service = new InsightCollector({
      web: {
        fetch: async () => ({ statusCode: 200, truncated: false, body: { kind: 'text', content: '' } }),
        search: async () => ({ sources: [] }),
      },
      llm: llmStub(),
      store: locked as unknown as InsightStore,
      readSettings: () => settings,
    })
    await expect(service.tick(NOW)).rejects.toThrow('database is locked')
    service.dispose()
  })

  it('computes subscription due windows without running manual or paused plans', () => {
    expect(subscriptionDue(subscription({ frequency: 'daily', lastRunAt: new Date(NOW - 25 * 3_600_000).toISOString() }), NOW)).toBe(true)
    expect(subscriptionDue(subscription({ frequency: 'daily', lastRunAt: new Date(NOW - 3_600_000).toISOString() }), NOW)).toBe(false)
    expect(subscriptionDue(subscription({ frequency: 'weekly', lastRunAt: new Date(NOW - 6 * 86_400_000).toISOString() }), NOW)).toBe(false)
    expect(subscriptionDue(subscription({ frequency: 'manual' }), NOW)).toBe(false)
    expect(subscriptionDue(subscription({ status: 'paused' }), NOW)).toBe(false)
  })

  it('uses the media API for covered hotspot sources when enabled', async () => {
    if (!store) throw new Error('store missing')
    const now = new Date(NOW).toISOString()
    await store.mutate((db) => {
      db.sources.push({
        id: 9,
        name: '小红书护肤',
        scope: 'hotspot',
        purpose: 'hotspot',
        kind: 'platformSearch',
        platform: 'xiaohongshu',
        keyword: '护肤',
        urlTemplate: '',
        siteUrl: '',
        pageObject: 'search',
        loginRequired: false,
        status: 'active',
        note: '',
        createdAt: now,
        updatedAt: now,
      })
    })
    const calls: string[] = []
    const service = new InsightCollector({
      web: {
        fetch: async () => { throw new Error('web fetch must not run when media is enabled') },
        search: async () => { throw new Error('web search must not run when media is enabled') },
      },
      llm: llmStub(),
      store,
      readSettings: () => ({ ...settings, mediaApiEnabled: true }),
      media: () => ({
        call: async (tool, platform) => {
          calls.push(`${tool}:${String(platform)}`)
          return {
            items: [{
              note_id: 'abc123',
              note_card: { display_title: '秋冬护肤步骤', user: { nickname: '小A' }, interact_info: { liked_count: '1.2万' } },
            }],
            cost_note: '本次消耗 1 次调用积分',
          }
        },
      }),
    })
    const result = await service.collectNow({ scope: 'hotspot' })
    expect(result.inserted).toBe(1)
    expect(calls).toEqual(['media_search:xhs'])
    const content = store.snapshot().contents[0]
    expect(content?.title).toBe('秋冬护肤步骤')
    expect(content?.likes).toBe(12_000)
    expect(content?.url).toBe('https://www.xiaohongshu.com/explore/abc123')
  })

  it('falls back to web search when media is enabled but the API plugin is absent', async () => {
    if (!store) throw new Error('store missing')
    const now = new Date(NOW).toISOString()
    await store.mutate((db) => {
      db.sources.push({
        id: 10,
        name: '抖音话题',
        scope: 'hotspot',
        purpose: 'hotspot',
        kind: 'platformSearch',
        platform: 'douyin',
        keyword: '穿搭',
        urlTemplate: '',
        siteUrl: '',
        pageObject: 'search',
        loginRequired: false,
        status: 'active',
        note: '',
        createdAt: now,
        updatedAt: now,
      })
    })
    let searched = ''
    const service = new InsightCollector({
      web: {
        fetch: async () => ({ statusCode: 200, truncated: false, body: { kind: 'text', content: '' } }),
        search: async (request) => {
          searched = request.query
          return { sources: [{ url: 'https://example.com/dy-1', title: '穿搭合集', snippet: '1.2万赞' }] }
        },
      },
      llm: llmStub(),
      store,
      readSettings: () => ({ ...settings, mediaApiEnabled: true }),
      media: () => null,
    })
    const result = await service.collectNow({ scope: 'hotspot' })
    expect(searched).toContain('穿搭')
    expect(result.inserted).toBe(1)
  })
})
