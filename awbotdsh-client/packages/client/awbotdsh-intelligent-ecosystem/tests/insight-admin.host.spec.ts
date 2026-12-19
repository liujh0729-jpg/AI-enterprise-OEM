import { describe, expect, it, vi } from 'vitest'
import { InsightService } from '../src/service.ts'
import { IntelService } from '../src/intel/service.ts'
import { CorpusService } from '../src/corpus/service.ts'
import { InsightAnalysisService } from '../src/analysis-service.ts'
import { INSIGHT_ADMIN_ACTIONS, INSIGHT_ADMIN_TOOL, insightAdminTools } from '../src/insight-admin-tools.ts'

const exec = { signal: new AbortController().signal } as unknown as Parameters<ReturnType<typeof insightAdminTools>[number]['execute']>[1]

/** 用原型挂载假方法，保持服务的类型契约，不构造真实存储。 */
function stubService (over: Record<string, unknown> = {}): InsightService {
  return Object.assign(Object.create(InsightService.prototype), {
    saveSource: vi.fn(async (body: unknown) => ({ id: 1, ...(body as object) })),
    removeSource: vi.fn(async () => ({ removed: 1, pausedSubscriptions: 0 })),
    saveSubscription: vi.fn(async (body: unknown) => ({ id: 2, ...(body as object) })),
    toggleSubscription: vi.fn(async () => ({ id: 2, status: 'paused' })),
    removeSubscription: vi.fn(async () => ({ removed: 2 })),
    collectNow: vi.fn(async () => ({ inserted: 2, failed: 0 })),
    importText: vi.fn(async () => ({ inserted: 1, skipped: 0 })),
    importUrl: vi.fn(async () => ({ inserted: 1, skipped: 0 })),
    generateReport: vi.fn(async () => ({
      id: 3,
      scope: 'hotspot',
      title: '快报',
      periodDays: 7,
      model: 'rules',
      createdAt: '2026-12-02T00:00:00.000Z',
      content: '# 快报',
    })),
    listReports: vi.fn(() => [{ id: 3, title: '快报' }]),
    getReport: vi.fn(() => ({ id: 3, title: '快报', content: '# 快报' })),
    exportData: vi.fn(() => ({ filename: 'insight-hotspot-contents.csv', type: 'text/csv', body: 'id,title\n1,a\n' })),
    ...over,
  }) as InsightService
}

function stubIntel (over: Record<string, unknown> = {}): IntelService {
  return Object.assign(Object.create(IntelService.prototype), {
    toggleFavorite: vi.fn(async () => [{ kind: 'content', id: '7', createdAt: '2026-12-02T00:00:00.000Z' }]),
    ...over,
  }) as IntelService
}

function stubCorpus (over: Record<string, unknown> = {}): CorpusService {
  return Object.assign(Object.create(CorpusService.prototype), {
    contribute: vi.fn(async (scope: string) => ({ scope, queued: 1, message: '已入队 1 条' })),
    sync: vi.fn(async (scope: string) => ({ scope, imported: 2, message: '已导入 2 条' })),
    ...over,
  }) as CorpusService
}

function stubAnalyses (over: Record<string, unknown> = {}): InsightAnalysisService {
  return Object.assign(Object.create(InsightAnalysisService.prototype), {
    fdeAnalyze: vi.fn(async (body: Record<string, unknown>) => ({ id: 11, kind: 'fde', prompt: body.prompt })),
    consultingAnalyze: vi.fn(async (body: Record<string, unknown>) => ({ id: 12, kind: 'consulting', frameworks: body.frameworks })),
    list: vi.fn((kind: string) => [{ id: 11, kind }]),
    detail: vi.fn((id: number) => ({ id, result: {} })),
    remove: vi.fn(async (id: number) => ({ id, deleted: true })),
    ...over,
  }) as InsightAnalysisService
}

function deps (over: {
  service?: InsightService
  intel?: IntelService | undefined
  corpus?: CorpusService | undefined
  analyses?: InsightAnalysisService | undefined
} = {}) {
  return {
    service: over.service ?? stubService(),
    intel: 'intel' in over ? over.intel : stubIntel(),
    corpus: 'corpus' in over ? over.corpus : stubCorpus(),
    analyses: 'analyses' in over ? over.analyses : stubAnalyses(),
  } as Parameters<typeof insightAdminTools>[0]
}

function adminTool (d = deps()) {
  const tools = insightAdminTools(d)
  const tool = tools.find(item => item.name === INSIGHT_ADMIN_TOOL)
  if (!tool) throw new Error(`tool missing: ${INSIGHT_ADMIN_TOOL}`)
  return tool
}

describe('insight_admin tool surface', () => {
  it('registers exactly one uniquely named tool', () => {
    const tools = insightAdminTools(deps())
    const names = tools.map(tool => tool.name)
    expect(names).toEqual([INSIGHT_ADMIN_TOOL])
    expect(new Set(names).size).toBe(names.length)
  })

  it('declares every action in the description and parameter text', () => {
    const tool = adminTool()
    for (const action of INSIGHT_ADMIN_ACTIONS) expect(tool.description).toContain(action)
    const parameters = tool.parameters as { properties: Record<string, { description?: string }> }
    expect(parameters.properties.action).toBeDefined()
  })

  it('describes the tool in both Chinese and English', () => {
    const description = adminTool().description
    expect(/[\u4e00-\u9fff]/.test(description)).toBe(true)
    expect(description).toMatch(/英文[:：]\s*[A-Za-z]/)
    expect(description).toContain('examples')
  })

  it('is deferred because it carries the whole admin surface', () => {
    expect(adminTool().deferLoading).toBe(true)
  })
})

describe('insight_admin argument guards', () => {
  it('requires action', async () => {
    await expect(adminTool().execute({}, exec)).rejects.toThrow(/action/)
  })

  it('rejects an unknown action with the available list', async () => {
    const service = stubService()
    await expect(adminTool(deps({ service })).execute({ action: 'drop_everything' }, exec))
      .rejects.toThrow(/未知 action「drop_everything」[\s\S]*source_save/)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.saveSource).not.toHaveBeenCalled()
  })

  it('requires a positive id for removals', async () => {
    const service = stubService()
    const tool = adminTool(deps({ service }))
    await expect(tool.execute({ action: 'source_remove', scope: 'hotspot' }, exec)).rejects.toThrow(/source_remove.*id/)
    await expect(tool.execute({ action: 'subscription_remove', scope: 'trend', id: 0 }, exec)).rejects.toThrow(/id/)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.removeSource).not.toHaveBeenCalled()
  })

  it('guards subscription_toggle on enabled and a boolean', async () => {
    const service = stubService()
    const tool = adminTool(deps({ service }))
    await expect(tool.execute({ action: 'subscription_toggle', scope: 'hotspot', id: 2 }, exec)).rejects.toThrow(/enabled/)
    await expect(tool.execute({ action: 'subscription_toggle', scope: 'hotspot', id: 2, enabled: 'yes' }, exec)).rejects.toThrow(/enabled/)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.toggleSubscription).not.toHaveBeenCalled()
  })

  it('guards import_items on content and import_url on url', async () => {
    const service = stubService()
    const tool = adminTool(deps({ service }))
    await expect(tool.execute({ action: 'import_items', scope: 'hotspot' }, exec)).rejects.toThrow(/content/)
    await expect(tool.execute({ action: 'import_url', scope: 'hotspot', url: '   ' }, exec)).rejects.toThrow(/url/)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.importText).not.toHaveBeenCalled()
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.importUrl).not.toHaveBeenCalled()
  })

  it('rejects a non-integer sourceId instead of silently dropping it', async () => {
    const service = stubService()
    await expect(adminTool(deps({ service })).execute({ action: 'collect', scope: 'hotspot', sourceId: 'abc' }, exec))
      .rejects.toThrow(/sourceId/)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.collectNow).not.toHaveBeenCalled()
  })

  it('requires at least one framework for consulting analyses', async () => {
    const analyses = stubAnalyses()
    await expect(adminTool(deps({ analyses })).execute({ action: 'analysis_consulting', frameworks: [] }, exec))
      .rejects.toThrow(/frameworks/)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(analyses.consultingAnalyze).not.toHaveBeenCalled()
  })
})

describe('insight_admin dispatch', () => {
  it('saves a source with only the declared fields', async () => {
    const service = stubService()
    await adminTool(deps({ service })).execute({
      action: 'source_save',
      scope: 'trend',
      kind: 'customSite',
      siteUrl: 'https://example.com/shop',
      unrelated: 'drop me',
    }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.saveSource).toHaveBeenCalledWith({ scope: 'trend', kind: 'customSite', siteUrl: 'https://example.com/shop' })
  })

  it('deduplicates subscription source ids', async () => {
    const service = stubService()
    await adminTool(deps({ service })).execute({
      action: 'subscription_save',
      scope: 'hotspot',
      purpose: 'hotspot',
      sourceIds: [1, 2, 2, 0, -3],
      frequency: 'daily',
    }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.saveSubscription).toHaveBeenCalledWith({
      scope: 'hotspot',
      purpose: 'hotspot',
      sourceIds: [1, 2],
      frequency: 'daily',
    })
  })

  it('toggles a subscription with the parsed scope and boolean', async () => {
    const service = stubService()
    await adminTool(deps({ service })).execute({ action: 'subscription_toggle', scope: 'trend', id: 4, enabled: false }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.toggleSubscription).toHaveBeenCalledWith('trend', 4, false)
  })

  it('collects through the service with the abort signal', async () => {
    const service = stubService()
    await adminTool(deps({ service })).execute({ action: 'collect', scope: 'hotspot', subscriptionId: 9 }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.collectNow).toHaveBeenCalledWith('hotspot', undefined, 9, exec.signal)
  })

  it('imports text and urls with their format and purpose', async () => {
    const service = stubService()
    const tool = adminTool(deps({ service }))
    await tool.execute({ action: 'import_items', scope: 'trend', content: 'title,price', format: 'csv', purpose: 'trend-element' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.importText).toHaveBeenCalledWith('trend', {
      content: 'title,price',
      format: 'csv',
      sourceId: undefined,
      purpose: 'trend-element',
    })
    await tool.execute({ action: 'import_url', scope: 'hotspot', url: 'https://example.com/a' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.importUrl).toHaveBeenCalledWith('hotspot', { url: 'https://example.com/a', sourceId: undefined, purpose: undefined }, exec.signal)
  })

  it('generates and lists reports, and exports the local store', async () => {
    const service = stubService()
    const tool = adminTool(deps({ service }))
    const generated = await tool.execute({ action: 'report_generate', scope: 'trend', days: 30 }, exec) as Record<string, unknown>
    expect(generated).toMatchObject({ id: 3, title: '快报', truncated: false })
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.generateReport).toHaveBeenCalledWith('trend', { days: 30 }, exec.signal)
    await tool.execute({ action: 'report_list', scope: 'hotspot' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.listReports).toHaveBeenCalledWith('hotspot')
    const exported = await tool.execute({ action: 'export', scope: 'hotspot' }, exec) as Record<string, unknown>
    expect(exported).toMatchObject({ filename: 'insight-hotspot-contents.csv' })
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(service.exportData).toHaveBeenCalledWith('hotspot', 'csv')
  })

  it('keeps export output bounded for a huge store', async () => {
    const body = 'x'.repeat(20_000)
    const service = stubService({ exportData: vi.fn(() => ({ filename: 'big.json', type: 'application/json', body })) })
    const value = await adminTool(deps({ service })).execute({ action: 'export', scope: 'trend', format: 'json' }, exec) as Record<string, unknown>
    expect(value.truncated).toBe(true)
    expect(value.totalChars).toBeGreaterThan(12_000)
    expect(String(value.preview)).toHaveLength(12_000)
  })

  it('toggles intel favorites with a string id', async () => {
    const intel = stubIntel()
    await adminTool(deps({ intel })).execute({ action: 'intel_favorite', kind: 'creator', id: 7, favorite: true }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(intel.toggleFavorite).toHaveBeenCalledWith('creator', '7', true)
  })

  it('routes corpus actions by scope and action', async () => {
    const corpus = stubCorpus()
    const tool = adminTool(deps({ corpus }))
    await tool.execute({ action: 'corpus_contribute', scope: 'trend' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(corpus.contribute).toHaveBeenCalledWith('trend')
    await tool.execute({ action: 'corpus_sync', scope: 'hotspot' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(corpus.sync).toHaveBeenCalledWith('hotspot')
    await expect(tool.execute({ action: 'corpus_sync' }, exec)).rejects.toThrow(/scope/)
  })

  it('submits FDE and consulting analyses with fields and frameworks', async () => {
    const analyses = stubAnalyses()
    const tool = adminTool(deps({ analyses }))
    await tool.execute({ action: 'analysis_fde', fields: { companyName: '甲公司' }, prompt: '做数字化诊断' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(analyses.fdeAnalyze).toHaveBeenCalledWith({ companyName: '甲公司', prompt: '做数字化诊断' }, exec.signal)
    await tool.execute({ action: 'analysis_consulting', fields: { companyName: '甲公司' }, frameworks: ['pest', 'pest', 'swot'] }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(analyses.consultingAnalyze).toHaveBeenCalledWith(
      { companyName: '甲公司', prompt: '', frameworks: ['pest', 'swot'] },
      exec.signal,
    )
  })

  it('lists, reads and removes analysis records', async () => {
    const analyses = stubAnalyses()
    const tool = adminTool(deps({ analyses }))
    await tool.execute({ action: 'analysis_list', kind: 'consulting' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(analyses.list).toHaveBeenCalledWith('consulting')
    await tool.execute({ action: 'analysis_get', id: 11 }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(analyses.detail).toHaveBeenCalledWith(11)
    await tool.execute({ action: 'analysis_remove', id: 11 }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(analyses.remove).toHaveBeenCalledWith(11)
  })

  it('returns actionable errors when optional services are missing', async () => {
    const tool = adminTool(deps({ intel: undefined, corpus: undefined, analyses: undefined }))
    await expect(tool.execute({ action: 'intel_favorite', id: '1', favorite: true }, exec)).rejects.toThrow(/未提供电商情报服务/)
    await expect(tool.execute({ action: 'corpus_sync', scope: 'hotspot' }, exec)).rejects.toThrow(/未提供共享数据层/)
    await expect(tool.execute({ action: 'analysis_list' }, exec)).rejects.toThrow(/升级本插件/)
  })

  it('escapes angle brackets and ampersands in rendered output', () => {
    const rendered = adminTool().output.render({}, { html: '<a>&b</a>' })
    expect(rendered).toEqual([{ type: 'text', text: '{"html":"\\u003ca\\u003e\\u0026b\\u003c/a\\u003e"}' }])
  })
})
