import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InsightService } from '../src/service.ts'

let root = ''
let service: InsightService

function makeCtx (): Context {
  const ctx = new Context()
  ctx.provide('web', {
    fetch: async () => ({ statusCode: 200, truncated: false, body: { kind: 'text', content: '' } }),
    search: async () => ({ sources: [], truncated: false }),
  } as never)
  ctx.provide('llm', {
    listProviders: () => [],
    listModels: async () => [],
    prepareCall: async () => { throw new Error('no model in tests') },
  } as never)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }),
  } as never)
  return ctx
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-insight-'))
  process.env.DSH_HOME = root
  service = await InsightService.create(makeCtx())
})

afterEach(async () => {
  service.dispose()
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

describe('insight service', () => {
  it('keeps hotspot and trend source scopes separate', async () => {
    const source = await service.saveSource({
      scope: 'hotspot',
      kind: 'platformSearch',
      platform: 'xiaohongshu',
      keyword: '护肤',
    })
    expect(source.purpose).toBe('hotspot')
    await expect(service.saveSource({
      scope: 'trend',
      kind: 'platformSearch',
      platform: 'xiaohongshu',
      keyword: '护肤',
    })).rejects.toThrow('不能配在')
    await expect(service.saveSource({
      scope: 'trend',
      kind: 'ecomList',
      platform: 'taobao',
      keyword: '针织',
      urlTemplate: 'ftp://example.com/{keyword}',
    })).rejects.toThrow('http')
  })

  it('imports rows, dedupes by URL, and recomputes analysis', async () => {
    const csv = [
      'title,url,platform,likes,comments,keywords',
      '早C晚A讨论,https://example.com/1,xiaohongshu,100,10,早C晚A',
      '早C晚A测评,https://example.com/2,xiaohongshu,80,8,早C晚A',
    ].join('\n')
    const first = await service.importText('hotspot', { content: csv, format: 'csv' })
    expect(first.inserted).toBe(2)
    expect(first.status).toBe('SUCCESS')
    const second = await service.importText('hotspot', { content: csv, format: 'csv' })
    expect(second.inserted).toBe(0)
    expect(second.skipped).toBe(2)
    const state = await service.state('hotspot', 7) as { analysis: { contents: number; hotspots: Array<{ name: string }> } }
    expect(state.analysis.contents).toBe(2)
    expect(state.analysis.hotspots[0]?.name).toBe('早C晚A')
  })

  it('rejects mismatched subscription purposes and pauses empty subscriptions', async () => {
    const source = await service.saveSource({
      scope: 'trend',
      kind: 'ecomList',
      platform: 'taobao',
      keyword: '针织',
      urlTemplate: 'https://example.com/search?q={keyword}',
    })
    await expect(service.saveSubscription({
      scope: 'trend',
      purpose: 'trend-color',
      sourceIds: [source.id],
    })).rejects.toThrow('采集目的')
    const subscription = await service.saveSubscription({
      scope: 'trend',
      purpose: 'trend-element',
      sourceIds: [source.id],
      frequency: 'daily',
    })
    expect(subscription.frequency).toBe('daily')
    const removed = await service.removeSource('trend', source.id)
    expect(removed.pausedSubscriptions).toBe(1)
    const state = await service.state('trend', 30) as { subscriptions: Array<{ status: string }> }
    expect(state.subscriptions[0]?.status).toBe('paused')
  })

  it('falls back to a rule-based report when the host model is unavailable', async () => {
    const report = await service.generateReport('hotspot', { days: 7 })
    expect(report.model).toBe('rules')
    expect(report.content).toContain('数据口径')
    expect(service.getReport(report.id).title).toBe(report.title)
  })

  it('refuses to move a source or subscription to another scope', async () => {
    const source = await service.saveSource({
      scope: 'hotspot',
      kind: 'platformSearch',
      platform: 'xiaohongshu',
      keyword: '护肤',
    })
    await expect(service.saveSource({
      scope: 'trend',
      kind: 'ecomList',
      platform: 'taobao',
      urlTemplate: 'https://example.com/list',
      id: source.id,
    })).rejects.toThrow('不能把数据源改到另一个工具')
    const subscription = await service.saveSubscription({
      scope: 'hotspot',
      purpose: 'hotspot',
      sourceIds: [source.id],
    })
    await expect(service.saveSubscription({
      scope: 'trend',
      purpose: 'trend-element',
      sourceIds: [source.id],
      id: subscription.id,
    })).rejects.toThrow('不属于当前工具')
  })

  it('drops removed sources from subscriptions and pauses emptied ones', async () => {
    const first = await service.saveSource({ scope: 'hotspot', kind: 'platformSearch', platform: 'xiaohongshu', keyword: '护肤' })
    const second = await service.saveSource({ scope: 'hotspot', kind: 'topic', platform: 'weibo', keyword: '通勤' })
    const subscription = await service.saveSubscription({
      scope: 'hotspot',
      purpose: 'hotspot',
      sourceIds: [first.id, second.id],
      frequency: 'daily',
    })
    expect((await service.removeSource('hotspot', first.id)).pausedSubscriptions).toBe(0)
    const kept = service.listSubscriptions('hotspot').find(item => item.id === subscription.id)
    expect(kept?.sourceIds).toEqual([second.id])
    expect(kept?.status).toBe('active')
    expect((await service.removeSource('hotspot', second.id)).pausedSubscriptions).toBe(1)
    expect(service.listSubscriptions('hotspot').find(item => item.id === subscription.id)?.status).toBe('paused')
  })

  it('clamps the report window and keeps working on empty data', async () => {
    const report = await service.generateReport('trend', { days: 99_999 })
    expect(report.periodDays).toBe(365)
    expect(report.content).toContain('价格带')
    const tiny = await service.generateReport('hotspot', { days: -5 })
    expect(tiny.periodDays).toBe(1)
    expect(tiny.content).toContain('当前窗口没有可分析的内容')
    // 0 或未提交表示“没选窗口”，用该工具默认值，而不是被钳成 1 天。
    expect((await service.generateReport('hotspot', { days: 0 })).periodDays).toBe(7)
    expect((await service.generateReport('trend', {})).periodDays).toBe(30)
  })

  it('persists the appearance choice sent by the panel', async () => {
    const result = await service.updateSettings({ appearance: 'dark' }) as { settings: { appearance: string } }
    expect(result.settings.appearance).toBe('dark')
    expect(service.getSettings().appearance).toBe('dark')
    // 非法值回落为当前值；未提交的字段保持原样。
    const fallback = await service.updateSettings({ appearance: 'purple' }) as { settings: { appearance: string } }
    expect(fallback.settings.appearance).toBe('dark')
    const kept = await service.updateSettings({ maxItemsPerRun: 5 }) as { settings: { maxItemsPerRun: number } }
    expect(kept.settings.maxItemsPerRun).toBe(5)
  })

  it('keeps the stored status when an edit omits it', async () => {
    const source = await service.saveSource({
      scope: 'hotspot',
      kind: 'platformSearch',
      platform: 'xiaohongshu',
      keyword: '护肤',
      status: 'paused',
    })
    const edited = await service.saveSource({
      scope: 'hotspot',
      kind: 'platformSearch',
      platform: 'xiaohongshu',
      keyword: '护肤',
      name: '改个名字',
      id: source.id,
    })
    expect(edited.status).toBe('paused')
    // 显式提交时才改变状态。
    const resumed = await service.saveSource({
      scope: 'hotspot',
      kind: 'platformSearch',
      platform: 'xiaohongshu',
      keyword: '护肤',
      status: 'active',
      id: source.id,
    })
    expect(resumed.status).toBe('active')
  })

  it('refuses to enable a subscription that lost all of its sources', async () => {
    const source = await service.saveSource({ scope: 'hotspot', kind: 'platformSearch', platform: 'xiaohongshu', keyword: '护肤' })
    const subscription = await service.saveSubscription({ scope: 'hotspot', purpose: 'hotspot', sourceIds: [source.id] })
    await service.removeSource('hotspot', source.id)
    await expect(service.toggleSubscription('hotspot', subscription.id, true)).rejects.toThrow('没有数据源')
    await expect(service.toggleSubscription('hotspot', subscription.id, false)).resolves.toMatchObject({ status: 'paused' })
  })

  it('uses the default window when hotspot detail is asked without days', async () => {
    await service.importText('hotspot', {
      content: JSON.stringify([{ title: '早C晚A讨论', url: 'https://example.com/1', keywords: '早C晚A' }]),
      format: 'json',
    })
    // 把采集时间挪到 3 天前：默认 7 天窗口应仍能看到，1 天窗口则会漏掉。
    await service.storeHandle.mutate((db) => {
      for (const item of db.contents) item.collectedAt = new Date(Date.now() - 3 * 86_400_000).toISOString()
    })
    expect(service.hotspotDetail('hotspot', '早C晚A', 0)).toMatchObject({ name: '早C晚A' })
    // 显式 1 天窗口仍然按请求生效，不会偷偷放大。
    expect(() => service.hotspotDetail('hotspot', '早C晚A', 1)).toThrow('不存在或已超出统计窗口')
  })

  it('exports collected rows as CSV and JSON', async () => {
    await service.importText('trend', {
      content: JSON.stringify([{ title: '针织衫', url: 'https://shop.example/1', price: 299, sales: 100, elementTags: ['针织'], colors: ['#aabbcc'] }]),
      format: 'json',
    })
    const csv = service.exportData('trend', 'csv')
    expect(csv.filename).toContain('products')
    expect(csv.body).toContain('针织衫')
    const json = service.exportData('trend', 'json')
    expect(JSON.parse(json.body)).toHaveLength(1)
  })
})
