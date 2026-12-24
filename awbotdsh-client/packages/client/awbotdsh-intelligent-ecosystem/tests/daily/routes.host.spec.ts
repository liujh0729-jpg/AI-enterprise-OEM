import { describe, expect, it, vi } from 'vitest'
import { dailyAction } from '../../src/daily/routes.ts'
import type { DailyService } from '../../src/daily/service.ts'

function fakeService () {
  const local = {
    list: vi.fn(() => [{ id: 1, name: '本地表' }]),
    get: vi.fn((_id: number) => ({ id: 1, name: '本地表', fields: [] })),
    rows: vi.fn(() => ({ list: [], total: 0, page: 1, pageSize: 50 })),
    exportCsv: vi.fn(() => ({ filename: 'a.csv', body: 'x' })),
    create: vi.fn(async (name: string) => ({ id: 2, name })),
    update: vi.fn(),
    remove: vi.fn(),
    addField: vi.fn(async () => ({ id: 9 })),
    updateField: vi.fn(),
    removeField: vi.fn(),
    addRow: vi.fn(),
    updateRow: vi.fn(),
    removeRow: vi.fn(),
    landRows: vi.fn(async () => ({ created: 1 })),
  }
  const cloud = {
    list: vi.fn(async () => [{ id: 5, name: '云端表' }]),
    get: vi.fn<(id: number) => unknown>(),
    rows: vi.fn(async () => ({ list: [], total: 0 })),
    create: vi.fn(async (body: Record<string, unknown>) => ({ id: 6, name: body.name })),
    update: vi.fn(),
    remove: vi.fn(),
    addField: vi.fn(),
    updateField: vi.fn(),
    removeField: vi.fn(),
    addRow: vi.fn(),
    updateRow: vi.fn(),
    removeRow: vi.fn(),
    landRows: vi.fn(async () => ({ created: 2 })),
  }
  const bid = {
    list: vi.fn(() => [{ id: 1, title: '标书' }]),
    get: vi.fn(() => ({ id: 1, title: '标书', sections: [] })),
    create: vi.fn(async () => ({ id: 1 })),
    update: vi.fn(),
    remove: vi.fn(),
    outline: vi.fn(async () => ({ id: 1 })),
    saveOutline: vi.fn(),
    generateSection: vi.fn(async () => ({ id: 1 })),
    generateAll: vi.fn(async () => ({ project: { id: 1 }, failures: [] })),
    review: vi.fn(async () => ({ id: 1, review: { score: 80 } })),
    exportReview: vi.fn(() => ({ filename: 'r.md', type: 'text/markdown', body: '# r' })),
    export: vi.fn(() => ({ filename: 'b.md', type: 'text/markdown', body: '# b' })),
  }
  const tenderReview = {
    list: vi.fn(() => [{ id: 2, title: '招标解析', hasReview: false }]),
    get: vi.fn(() => ({ id: 2, title: '招标解析', review: null })),
    create: vi.fn(async () => ({ id: 2 })),
    update: vi.fn(),
    remove: vi.fn(async () => ({ id: 2, deleted: true })),
    analyze: vi.fn(async () => ({ id: 2, review: { findings: [] } })),
    export: vi.fn(() => ({ filename: 't.md', type: 'text/markdown', body: '# t' })),
  }
  return {
    local,
    cloud,
    bid,
    tenderReview,
    matchRows: vi.fn((body: Record<string, unknown>) => ({ profile: {}, rows: body.rows })),
    code: {
      reverseState: vi.fn(async () => ({ serverName: 'rea', ready: true })),
      reverseProbe: vi.fn(async () => ({ ok: true })),
      reverseRestart: vi.fn(async () => ({ ok: true })),
      reversePrompt: vi.fn((input: Record<string, unknown>) => ({ prompt: 'reverse task', ...input })),
      selfHeal: {
        diagnose: vi.fn(async (input: Record<string, unknown>) => ({ summary: `问题：${String(input.module)}：${String(input.error)}`, ...input })),
        report: vi.fn(async (input: Record<string, unknown>) => ({ reported: false, queued: true, message: '已暂存', endpoint: '/api/backend/enterprise/client-errors', ...input })),
      },
      apiTest: {
        list: vi.fn(async () => [{ path: 'demo.json', name: 'demo.json', size: 10, updatedAt: '2026-01-01T00:00:00.000Z' }]),
        read: vi.fn(async (_projectId: number, path: string) => ({ path, text: '{"config":{}}' })),
        save: vi.fn(async (_projectId: number, path: string, text: string) => ({ path, name: '示例 API 测试', text })),
        remove: vi.fn(async () => ({ removed: true })),
        run: vi.fn(async (projectId: number, input: Record<string, unknown>) => ({
          id: 1, projectId, name: '示例 API 测试', success: true, source: 'inline', summary: { success: true, passed: 1, total: 1, details: [] }, ...input,
        })),
        runs: vi.fn(async () => [{ id: 1, name: '示例 API 测试', success: true, summary: { success: true, passed: 1, total: 1, details: [] } }]),
        runDetail: vi.fn(async (id: number) => ({ id, name: '示例 API 测试', success: true, summary: { success: true, passed: 1, total: 1, details: [] } })),
        clearRuns: vi.fn(async () => ({ cleared: 1 })),
        template: vi.fn((format: string) => ({ format, text: `# ${format}` })),
      },
    },
    state: vi.fn(async () => ({ sources: [] })),
    account: vi.fn(async () => ({ connected: true })),
    listSkills: vi.fn(async () => []),
    listKnowledgeProjects: vi.fn(() => []),
    tenderSearch: vi.fn(async () => ({ rows: [] })),
    addTenderSource: vi.fn(async () => ({ key: 'x' })),
    removeTenderSource: vi.fn(async () => ({ key: 'x', removed: true })),
    setTenderSources: vi.fn(async (body: Record<string, unknown>) => ({ enabled: body.keys })),
    saveRows: vi.fn(async () => ({ created: 1 })),
    localTables: () => local.list(),
    localTable: (id: number) => local.get(id),
    cloudTables: () => cloud.list(),
    cloudTable: (id: number) => cloud.get(id),
  }
}

/** 路由入口只接受完整 DailyService；断言仍读 stubbed 的 vi.fn 句柄。 */
function asService (mocks: ReturnType<typeof fakeService>): DailyService {
  return mocks as unknown as DailyService
}

describe('daily action dispatch', () => {
  it('routes read actions to the local and cloud table services', async () => {
    const service = asService(fakeService())
    const query = new URLSearchParams('id=1')
    expect(await dailyAction(service, 'GET', 'table/local', {}, query)).toEqual({ id: 1, name: '本地表', fields: [] })
    expect(await dailyAction(service, 'GET', 'table/cloud', {}, new URLSearchParams())).toEqual([{ id: 5, name: '云端表' }])
    expect(await dailyAction(service, 'GET', 'bid/projects', {}, new URLSearchParams())).toEqual([{ id: 1, title: '标书' }])
  })

  it('routes write actions with parsed ids and targets', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    await dailyAction(service, 'POST', 'tender/save', { rows: [{ projectName: 'A' }], target: 'cloud', tableId: '7' }, new URLSearchParams())
    expect(mocks.saveRows).toHaveBeenCalledWith({ rows: [{ projectName: 'A' }], target: 'cloud', tableId: 7, tableName: '' })
    await dailyAction(service, 'POST', 'table/local/create', { name: '新表' }, new URLSearchParams())
    expect(mocks.local.create).toHaveBeenCalledWith('新表', '')
    await dailyAction(service, 'POST', 'bid/section/generate', { id: '3', sectionId: 's1', prompt: '改写' }, new URLSearchParams())
    expect(mocks.bid.generateSection).toHaveBeenCalledWith(3, 's1', { prompt: '改写' })
    // 保存默认启用的招标数据源。
    await dailyAction(service, 'POST', 'tender/source/enabled', { keys: ['ccgp', 'ggzy'] }, new URLSearchParams())
    expect(mocks.setTenderSources).toHaveBeenCalledWith({ keys: ['ccgp', 'ggzy'] })
  })

  it('serves the bundled UI/UX knowledge base through read actions', async () => {
    const service = asService(fakeService())
    const catalog = await dailyAction(service, 'GET', 'ui-ux/catalog', {}, new URLSearchParams()) as { stacks: string[] }
    expect(catalog.stacks).toContain('react')
    const guidance = await dailyAction(service, 'GET', 'ui-ux/guidance', {}, new URLSearchParams({
      query: '茶叶电商管理后台',
      projectName: '茶叶后台',
      stack: 'html-tailwind',
    })) as { query: string; guidance: string }
    expect(guidance.query).toBe('茶叶电商管理后台')
    expect(guidance.guidance).toContain('UI/UX Pro Max 设计规范')
    expect(guidance.guidance).toContain('--color-primary')
    const search = await dailyAction(service, 'GET', 'ui-ux/search', {}, new URLSearchParams({
      query: 'dashboard', domain: 'style', maxResults: '2',
    })) as { count: number }
    expect(search.count).toBeGreaterThan(0)
    await expect(dailyAction(service, 'GET', 'ui-ux/search', {}, new URLSearchParams())).rejects.toThrow(/query/)
  })

  it('routes reverse engineering MCP actions to the coding service', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    await expect(dailyAction(service, 'GET', 'code/reverse/state', {}, new URLSearchParams())).resolves.toMatchObject({ serverName: 'rea', ready: true })
    await expect(dailyAction(service, 'POST', 'code/reverse/probe', {}, new URLSearchParams())).resolves.toEqual({ ok: true })
    await expect(dailyAction(service, 'POST', 'code/reverse/restart', {}, new URLSearchParams())).resolves.toEqual({ ok: true })
    const prompt = await dailyAction(service, 'POST', 'code/reverse/prompt', {
      projectId: '3',
      targetPath: 'C:/app/demo.apk',
      question: '登录流程',
      mode: 'android',
    }, new URLSearchParams())
    expect(prompt).toMatchObject({ prompt: 'reverse task', targetPath: 'C:/app/demo.apk', question: '登录流程', mode: 'android' })
    expect(mocks.code.reversePrompt).toHaveBeenCalledWith({
      projectId: 3,
      targetPath: 'C:/app/demo.apk',
      question: '登录流程',
      mode: 'android',
    })
  })

  it('routes API/UI test framework actions (list/read/save/run/runs/detail/template/remove/clear)', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    const apiTest = mocks.code.apiTest
    await expect(dailyAction(service, 'GET', 'code/apitest/list', {}, new URLSearchParams('projectId=3'))).resolves.toEqual([
      { path: 'demo.json', name: 'demo.json', size: 10, updatedAt: '2026-01-01T00:00:00.000Z' },
    ])
    await expect(dailyAction(service, 'GET', 'code/apitest/read', {}, new URLSearchParams('projectId=3&path=demo.json'))).resolves.toMatchObject({ path: 'demo.json' })
    await expect(dailyAction(service, 'GET', 'code/apitest/runs', {}, new URLSearchParams('projectId=3'))).resolves.toHaveLength(1)
    await expect(dailyAction(service, 'GET', 'code/apitest/run-detail', {}, new URLSearchParams('id=1'))).resolves.toMatchObject({ id: 1 })
    await expect(dailyAction(service, 'GET', 'code/apitest/template', {}, new URLSearchParams('format=yaml'))).resolves.toEqual({ format: 'yaml', text: '# yaml' })
    await dailyAction(service, 'POST', 'code/apitest/save', { projectId: '3', path: 'demo.json', text: '{}' }, new URLSearchParams())
    expect(apiTest.save).toHaveBeenCalledWith(3, 'demo.json', '{}')
    const run = await dailyAction(service, 'POST', 'code/apitest/run', {
      projectId: '3', path: 'demo.json', variables: { a: 1 },
    }, new URLSearchParams()) as { projectId: number; path: string; variables: Record<string, unknown> }
    expect(run).toMatchObject({ projectId: 3, path: 'demo.json', variables: { a: 1 } })
    expect(apiTest.run).toHaveBeenCalledWith(3, { path: 'demo.json', variables: { a: 1 } })
    await dailyAction(service, 'POST', 'code/apitest/run', { projectId: '3', text: '{"config":{}}', format: 'json' }, new URLSearchParams())
    expect(apiTest.run).toHaveBeenLastCalledWith(3, { text: '{"config":{}}', format: 'json' })
    await expect(dailyAction(service, 'POST', 'code/apitest/remove', { projectId: '3', path: 'demo.json' }, new URLSearchParams())).resolves.toEqual({ removed: true })
    await expect(dailyAction(service, 'POST', 'code/apitest/clear-runs', { projectId: '3' }, new URLSearchParams())).resolves.toEqual({ cleared: 1 })
    expect(apiTest.clearRuns).toHaveBeenCalledWith(3)
  })

  it('serves the coding principles (ub-mode + UX/IxD) for the panel', async () => {
    const service = asService(fakeService())
    const payload = await dailyAction(service, 'GET', 'code/principles', {}, new URLSearchParams()) as {
      ubMode: string
      uxIxd: string
      ubModeSkill: string
      uxIxdSkill: string
    }
    expect(payload.ubMode).toContain('First Make it Work')
    expect(payload.uxIxd).toContain('P1 以用户为中心')
    expect(payload.ubModeSkill).toBe('ub-mode')
    expect(payload.uxIxdSkill).toBe('ux-ixd-design')
  })

  it('routes code/self-heal diagnose and report actions', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    const diagnosis = await dailyAction(service, 'POST', 'code/self-heal', {
      action: 'diagnose', module: '模型设置', error: '连接失败', detail: 'stack', projectId: '7',
    }, new URLSearchParams())
    expect(diagnosis).toMatchObject({ summary: '问题：模型设置：连接失败', module: '模型设置', error: '连接失败', detail: 'stack', projectId: 7 })
    expect(mocks.code.selfHeal.diagnose).toHaveBeenCalledWith({ module: '模型设置', error: '连接失败', detail: 'stack', projectId: 7 })
    const report = await dailyAction(service, 'POST', 'code/self-heal', {
      action: 'report', module: '模型设置', error: '连接失败',
    }, new URLSearchParams())
    expect(report).toMatchObject({ reported: false, queued: true })
    expect(mocks.code.selfHeal.report).toHaveBeenCalledWith({ module: '模型设置', error: '连接失败', detail: '', projectId: 0 })
  })

  it('routes tender review, matching and bid review actions', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    expect(await dailyAction(service, 'GET', 'tender/reviews', {}, new URLSearchParams())).toEqual([{ id: 2, title: '招标解析', hasReview: false }])
    expect(await dailyAction(service, 'GET', 'tender/review', {}, new URLSearchParams('id=2'))).toMatchObject({ id: 2 })
    expect(await dailyAction(service, 'GET', 'tender/review/export', {}, new URLSearchParams('id=2&format=word'))).toMatchObject({ filename: 't.md' })
    expect(mocks.tenderReview.export).toHaveBeenCalledWith(2, 'word')
    await dailyAction(service, 'POST', 'tender/match', { rows: [{ projectName: 'A' }], business: '软件' }, new URLSearchParams())
    expect(mocks.matchRows).toHaveBeenCalledWith({ rows: [{ projectName: 'A' }], business: '软件' })
    await dailyAction(service, 'POST', 'tender/review/analyze', { id: '2' }, new URLSearchParams())
    expect(mocks.tenderReview.analyze).toHaveBeenCalledWith(2)
    await dailyAction(service, 'POST', 'bid/review', { id: '1' }, new URLSearchParams())
    expect(mocks.bid.review).toHaveBeenCalledWith(1)
  })

  it('routes PPT style import/remove and gongwen apply', async () => {
    const ppt = {
      importStyleFromPptx: vi.fn(async (input: { bytes: Uint8Array; name?: unknown; filename?: unknown }) => ({
        style: { id: 'custom-demo' }, extracted: { bytes: Buffer.from(input.bytes).toString('utf8'), name: input.name, filename: input.filename },
      })),
      removeStyle: vi.fn(async (id: string) => ({ id, removed: true })),
      styles: vi.fn(() => []),
    }
    const service = {
      ppt,
      applyGongwen: vi.fn(async (id: number) => ({ doc: { id }, layout: { standard: 'GB/T 9704-2012' } })),
    } as unknown as DailyService
    const body = { base64: Buffer.from('zip-bytes').toString('base64'), name: '模板', filename: '模板.pptx' }
    const imported = await dailyAction(service, 'POST', 'ppt/style/import', body, new URLSearchParams()) as { extracted: { bytes: string; name: string; filename: string } }
    expect(imported.extracted).toEqual({ bytes: 'zip-bytes', name: '模板', filename: '模板.pptx' })
    await expect(dailyAction(service, 'POST', 'ppt/style/import', {}, new URLSearchParams())).rejects.toThrow('base64')
    await expect(dailyAction(service, 'POST', 'ppt/style/remove', { id: 'custom-demo' }, new URLSearchParams())).resolves.toEqual({ id: 'custom-demo', removed: true })
    await expect(dailyAction(service, 'POST', 'office/gongwen/apply', { id: '5' }, new URLSearchParams())).resolves.toMatchObject({ doc: { id: 5 } })
    expect(service.applyGongwen).toHaveBeenCalledWith(5)
  })

  it('rejects unknown actions and normalizes invalid ids to zero', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    await expect(dailyAction(service, 'GET', 'nope', {}, new URLSearchParams())).rejects.toThrow('接口不存在')
    mocks.local.remove.mockRejectedValueOnce(new Error('本地多维表格 #0 不存在'))
    await expect(dailyAction(service, 'POST', 'table/local/remove', { id: 'abc' }, new URLSearchParams())).rejects.toThrow('不存在')
    expect(mocks.local.remove).toHaveBeenCalledWith(0)
  })
})
