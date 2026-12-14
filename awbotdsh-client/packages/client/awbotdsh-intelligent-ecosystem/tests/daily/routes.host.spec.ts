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
  }
  return {
    local,
    cloud,
    bid,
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

  it('rejects unknown actions and normalizes invalid ids to zero', async () => {
    const mocks = fakeService()
    const service = asService(mocks)
    await expect(dailyAction(service, 'GET', 'nope', {}, new URLSearchParams())).rejects.toThrow('接口不存在')
    mocks.local.remove.mockRejectedValueOnce(new Error('本地多维表格 #0 不存在'))
    await expect(dailyAction(service, 'POST', 'table/local/remove', { id: 'abc' }, new URLSearchParams())).rejects.toThrow('不存在')
    expect(mocks.local.remove).toHaveBeenCalledWith(0)
  })
})
