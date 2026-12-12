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
