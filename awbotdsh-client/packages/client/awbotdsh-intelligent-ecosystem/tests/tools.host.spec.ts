import { describe, expect, it, vi } from 'vitest'
import { InsightService } from '../src/service.ts'
import { insightTools } from '../src/tools.ts'

function stubService (): InsightService {
  const service = {
    overview: vi.fn(async () => ({ ok: true })),
    listSources: vi.fn(() => [{ id: 1 }]),
    listSubscriptions: vi.fn(() => []),
    listRuns: vi.fn(() => []),
    removeSubscription: vi.fn(async () => ({ removed: 1 })),
    saveSource: vi.fn(async (body: unknown) => body),
    removeSource: vi.fn(async () => ({ removed: 1 })),
    saveSubscription: vi.fn(async (body: unknown) => body),
    collectNow: vi.fn(async () => ({ inserted: 2, failed: 0 })),
    importText: vi.fn(async () => ({ inserted: 1, skipped: 0 })),
    importUrl: vi.fn(async () => ({ inserted: 1, skipped: 0 })),
    analysis: vi.fn(async () => ({
      days: 7,
      products: 0,
      avgPrice: 0,
      elements: [],
      colors: [],
      priceBands: [],
      quadrant: [],
      topProducts: [],
      hotspots: [{ name: '热点', hotScore: 1 }],
    })),
    hotspotDetail: vi.fn(async () => ({ name: '热点' })),
    listItems: vi.fn(async () => ({ total: 0, items: [] })),
    generateReport: vi.fn(async () => ({
      id: 1,
      title: '报告',
      model: 'rules',
      createdAt: '2026-12-02T00:00:00.000Z',
      content: '# 报告',
    })),
  }
  return Object.assign(Object.create(InsightService.prototype), service) as InsightService
}

describe('insight agent tools', () => {
  it('registers the full tool surface', () => {
    const tools = insightTools(stubService())
    expect(tools).toHaveLength(16)
    const names = tools.map(tool => tool.name)
    expect(names).toContain('intelligent_work_overview')
    expect(names).toContain('intelligent_work_collect')
    expect(names).toContain('intelligent_work_list_runs')
    expect(names).toContain('intelligent_work_remove_subscription')
    expect(names).toContain('intelligent_work_generate_report')
  })

  it('dispatches overview with the requested scope and window', async () => {
    const service = stubService()
    const tool = insightTools(service).find(item => item.name === 'intelligent_work_overview')
    if (!tool) throw new Error('tool missing')
    await tool.execute({ scope: 'trend', days: 30 }, { signal: new AbortController().signal } as never)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.overview).toHaveBeenCalledWith('trend', 30)
  })

  it('normalizes subscription source ids before saving', async () => {
    const service = stubService()
    const tool = insightTools(service).find(item => item.name === 'intelligent_work_save_subscription')
    if (!tool) throw new Error('tool missing')
    await tool.execute({
      scope: 'hotspot',
      purpose: 'hotspot',
      sourceIds: [1, 2, 2, 0, -1],
      frequency: 'daily',
    }, { signal: new AbortController().signal } as never)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.saveSubscription).toHaveBeenCalledWith(expect.objectContaining({
      scope: 'hotspot',
      purpose: 'hotspot',
      sourceIds: [1, 2],
    }))
  })

  it('reports hotspots without leaking unbounded lists', async () => {
    const service = stubService()
    const tool = insightTools(service).find(item => item.name === 'intelligent_work_list_hotspots')
    if (!tool) throw new Error('tool missing')
    const value = await tool.execute({ days: 7, limit: 5 }, { signal: new AbortController().signal } as never)
    expect(value).toEqual({ total: 1, hotspots: [{ name: '热点', hotScore: 1 }] })
  })
})
