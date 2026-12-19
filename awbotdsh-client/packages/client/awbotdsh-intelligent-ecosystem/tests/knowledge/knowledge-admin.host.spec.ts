import { describe, expect, it, vi } from 'vitest'
import { knowledgeAdminNeedsConfirm, knowledgeAdminTools } from '../../src/knowledge/admin-tools.ts'
import type { KnowledgeService } from '../../src/knowledge/service.ts'

/**
 * 桩服务：只实现 knowledge_admin 会调用到的方法，其余字段保持最小形状。
 * 每个动作都记录调用参数，便于断言工具把参数原样转给了真实服务。
 */
function stubService () {
  const calls: Record<string, unknown[]> = {}
  const track = (name: string, value: unknown) => { (calls[name] ??= []).push(value); return value }
  const entries = new Map<string, Record<string, unknown>>()
  const service = {
    imports: {
      busy: false,
      retry: vi.fn(async (id: string) => track('imports.retry', id)),
      cancel: vi.fn((id: string) => track('imports.cancel', id)),
    },
    jobs: [] as Array<{ status: string }>,
    metadataJobs: { status: 'idle', start: vi.fn(() => track('metadata.start', true)), cancel: vi.fn(() => track('metadata.cancel', true)) },
    mutations: { run: async <T>(operation: () => Promise<T>) => operation() },
    store: {
      local: (...parts: string[]) => parts.join('/'),
      rebuild: vi.fn(async () => track('store.rebuild', { count: 3, warnings: [] })),
      edit: vi.fn(async (id: string, body: string, title: string, expected: string, archived?: boolean) => {
        track('store.edit', { id, body, title, expected, archived })
        return { id, title, body, archived: archived ?? false, updatedAt: '2026-01-02T00:00:00.000Z', tags: [], project: '', visibility: 'private' }
      }),
      save: vi.fn(async (entry: Record<string, unknown>) => entries.set(String(entry.id), entry)),
      saveTool: vi.fn(async (input: Record<string, unknown>) => track('store.saveTool', input)),
      removeTool: vi.fn(async (id: string) => track('store.removeTool', id)),
    },
    pending: {} as Record<string, unknown>,
    persistPending: vi.fn(async () => track('persistPending', true)),
    updateSettings: vi.fn(async (input: Record<string, unknown>) => track('updateSettings', input)),
    generate: vi.fn(async (id: string, mode?: string) => { track('generate', { id, mode }); return { id: 'job-1', status: 'queued', stage: '排队', sessionId: id } }),
    cancel: vi.fn((id: string) => track('cancel', id)),
    detect: vi.fn(async (id: string) => track('detect', id)),
  }
  return { service, calls }
}

const exec = { signal: new AbortController().signal } as never

function toolOf (service: unknown) {
  const tools = knowledgeAdminTools(service as KnowledgeService)
  expect(tools).toHaveLength(1)
  return tools[0]!
}

describe('knowledge_admin tool', () => {
  it('registers one uniquely named tool with a bilingual description', () => {
    const { service } = stubService()
    const tools = knowledgeAdminTools(service as never)
    expect(tools.map(tool => tool.name)).toEqual(['knowledge_admin'])
    expect(new Set(tools.map(tool => tool.name)).size).toBe(tools.length)
    const description = tools[0]!.description
    expect(description).toMatch(/[\u4e00-\u9fff]/)
    expect(description).toMatch(/英文[:：]\s*[A-Za-z]/)
    // 动作、参数与示例都写进了说明。
    for (const word of ['action', 'payloadJson', 'import_retry', 'rebuild', 'storage_rollback', 'tool_remove', '{"action":"import_retry"']) {
      expect(description).toContain(word)
    }
    expect(description).toContain('明确授权')
  })

  it('declares action as the only required parameter', () => {
    const tool = toolOf(stubService().service)
    const parameters = tool.parameters as { required?: string[]; properties: Record<string, { enum?: string[] }> }
    expect(parameters.required).toEqual(['action'])
    expect(parameters.properties.action!.enum).toContain('edit')
    expect(parameters.properties.action!.enum).toContain('pending_dismiss')
  })

  it('rejects a call without action before touching the service', async () => {
    const { service, calls } = stubService()
    await expect(toolOf(service).execute({}, exec)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    expect(Object.keys(calls)).toEqual([])
  })

  it('rejects an unknown action', async () => {
    const { service, calls } = stubService()
    // 枚举在 schema 层先拒绝；动作分发本体对未知值同样报错（防绕过）。
    await expect(toolOf(service).execute({ action: 'drop_everything' }, exec)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    expect(Object.keys(calls)).toEqual([])
  })

  it('dispatches import retry and cancel by id', async () => {
    const { service, calls } = stubService()
    const tool = toolOf(service)
    await tool.execute({ action: 'import_retry', id: 'imp-1' }, exec)
    await tool.execute({ action: 'import_cancel', id: 'imp-2' }, exec)
    expect(calls['imports.retry']).toEqual(['imp-1'])
    expect(calls['imports.cancel']).toEqual(['imp-2'])
  })

  it('edits an entry and applies the optional tag/project patch', async () => {
    const { service, calls } = stubService()
    const raw = await toolOf(service).execute({
      action: 'edit', id: 'k-1', title: '新标题', body: '新正文', expected: '2026-01-01T00:00:00.000Z', archived: true,
      payloadJson: '{"tags":["甲","乙"],"project":"项目A","visibility":"public"}',
    }, exec)
    expect(calls['store.edit']).toEqual([{ id: 'k-1', body: '新正文', title: '新标题', expected: '2026-01-01T00:00:00.000Z', archived: true }])
    expect(JSON.parse(String(raw))).toMatchObject({ id: 'k-1', title: '新标题' })
  })

  it('requires confirm=true for rebuild, rollback, tool removal and non-preview reorganize', async () => {
    const { service, calls } = stubService()
    const tool = toolOf(service)
    for (const action of ['rebuild', 'storage_rollback', 'tool_remove']) {
      await expect(tool.execute({ action, id: 'x' }, exec)).rejects.toThrow(/明确授权/)
    }
    await expect(tool.execute({ action: 'storage_reorganize', payloadJson: '{"preview":false}' }, exec)).rejects.toThrow(/明确授权/)
    expect(calls['store.rebuild']).toBeUndefined()
    expect(calls['store.removeTool']).toBeUndefined()
    await tool.execute({ action: 'rebuild', payloadJson: '{"confirm":true}' }, exec)
    expect(calls['store.rebuild']).toHaveLength(1)
    await tool.execute({ action: 'tool_remove', id: 't-1', payloadJson: '{"confirm":true}' }, exec)
    expect(calls['store.removeTool']).toEqual(['t-1'])
  })

  it('starts and cancels the metadata job', async () => {
    const { service, calls } = stubService()
    const tool = toolOf(service)
    await tool.execute({ action: 'metadata_start' }, exec)
    await tool.execute({ action: 'metadata_cancel' }, exec)
    expect(calls['metadata.start']).toBeDefined()
    expect(calls['metadata.cancel']).toBeDefined()
  })

  it('saves aliases only after validation', async () => {
    const { service } = stubService()
    const tool = toolOf(service)
    const raw = await tool.execute({ action: 'aliases_save', payloadJson: '{"错误码":["error code"]}' }, exec)
    expect(JSON.parse(String(raw))).toEqual({ ok: true, groups: 1 })
    await expect(tool.execute({ action: 'aliases_save', payloadJson: '{"":["x"]}' }, exec)).rejects.toThrow('别名表字段无效')
  })

  it('updates settings from payloadJson', async () => {
    const { service, calls } = stubService()
    await toolOf(service).execute({ action: 'settings_update', payloadJson: '{"mode":"export"}' }, exec)
    expect(calls.updateSettings).toEqual([{ mode: 'export' }])
  })

  it('generates for a session and cancels by job id', async () => {
    const { service, calls } = stubService()
    const tool = toolOf(service)
    const raw = await tool.execute({ action: 'generate', id: 'sess-1', payloadJson: '{"mode":"export"}' }, exec)
    expect(calls.generate).toEqual([{ id: 'sess-1', mode: 'export' }])
    expect(JSON.parse(String(raw))).toMatchObject({ id: 'job-1', status: 'queued' })
    await tool.execute({ action: 'generate_cancel', id: 'job-1' }, exec)
    expect(calls.cancel).toEqual(['job-1'])
  })

  it('saves, detects and dismisses catalog and pending records', async () => {
    const { service, calls } = stubService()
    service.pending['p-1'] = { title: '待落库' }
    const tool = toolOf(service)
    await tool.execute({ action: 'tool_save', payloadJson: '{"name":"Node.js","category":"运行环境"}' }, exec)
    await tool.execute({ action: 'tool_detect', id: 't-1' }, exec)
    await tool.execute({ action: 'pending_dismiss', id: 'p-1' }, exec)
    expect(calls['store.saveTool']).toEqual([{ name: 'Node.js', category: '运行环境' }])
    expect(calls.detect).toEqual(['t-1'])
    expect(service.pending['p-1']).toBeUndefined()
    expect(calls.persistPending).toBeDefined()
  })

  it('rejects malformed payloadJson', async () => {
    const { service } = stubService()
    await expect(toolOf(service).execute({ action: 'settings_update', payloadJson: '[1]' }, exec)).rejects.toThrow('payloadJson 必须是 JSON 对象')
  })

  it('marks only destructive actions as needing confirmation', () => {
    expect(knowledgeAdminNeedsConfirm('rebuild')).toBe(true)
    expect(knowledgeAdminNeedsConfirm('storage_rollback')).toBe(true)
    expect(knowledgeAdminNeedsConfirm('tool_remove')).toBe(true)
    expect(knowledgeAdminNeedsConfirm('edit')).toBe(false)
    expect(knowledgeAdminNeedsConfirm('storage_reorganize')).toBe(false)
    expect(knowledgeAdminNeedsConfirm('storage_reorganize', { preview: true })).toBe(false)
    expect(knowledgeAdminNeedsConfirm('storage_reorganize', { preview: false })).toBe(true)
  })
})
