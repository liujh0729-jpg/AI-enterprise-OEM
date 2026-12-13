import { describe, expect, it, vi } from 'vitest'
import { SupplyService } from '../../src/supply/service.ts'
import { supplyTools } from '../../src/supply/tools.ts'

function stubService (): SupplyService {
  const service = {
    status: vi.fn(async () => ({ configured: true })),
    categories: vi.fn(async () => ({ list: [] })),
    market: vi.fn(async () => ({ list: [], total: 0, page: 1, pageSize: 12 })),
    marketDetail: vi.fn(async () => ({ listing: {} })),
    records: vi.fn(() => []),
    createDemand: vi.fn(async () => ({ listingId: 'demand-1', record: {} })),
    discover: vi.fn(async () => ({ listingId: 'demand-1', candidates: [] })),
    startMatch: vi.fn(async () => ({ listingId: 'demand-1', matchRunId: 'match-1', status: 'ONLINE' })),
    matchStatus: vi.fn(async () => ({ status: 'RUNNING' })),
    createSupply: vi.fn(async () => ({ listingId: 'supply-1', title: '服务' })),
    publishSupply: vi.fn(async () => ({ listingId: 'supply-1', status: 'ONLINE' })),
    mySupplies: vi.fn(async () => ({ items: [] })),
    conversations: vi.fn(async () => ({ items: [] })),
    conversation: vi.fn(async () => ({ messages: [] })),
    reply: vi.fn(async () => ({ id: 'msg-1' })),
    preview: vi.fn(async () => ({ previewVersion: 1 })),
    createPreview: vi.fn(async () => ({ previewVersion: 2 })),
    confirmPreview: vi.fn(async () => ({ confirmed: true })),
    talents: vi.fn(async () => ({ items: [] })),
    socialProfile: vi.fn(async () => ({ posts: 0 })),
  }
  return Object.assign(Object.create(SupplyService.prototype), service) as SupplyService
}

/** 对外可见的写操作：发布、匹配、发消息必须带 confirmed=true。 */
const GATED: Array<{ tool: string; method: keyof SupplyService; args: Record<string, unknown> }> = [
  { tool: 'supply_start_match', method: 'startMatch', args: { listingId: 'demand-1', selectedServiceListingIds: ['svc-1'] } },
  { tool: 'supply_publish_service', method: 'publishSupply', args: { listingId: 'supply-1' } },
  { tool: 'supply_reply_conversation', method: 'reply', args: { conversationId: 'conv-1', content: '原文' } },
  { tool: 'supply_confirm_communication', method: 'confirmPreview', args: { matchRunId: 'match-1', previewVersion: 1 } },
]

/** 只写本机可见的私有草稿/预览，不对外发送，因此不需要确认即可执行。 */
const DRAFT: Array<{ tool: string; method: keyof SupplyService; args: Record<string, unknown> }> = [
  { tool: 'supply_create_demand', method: 'createDemand', args: { title: '需求', description: '描述', subcategoryId: 'cat', contactPhone: '13800000000' } },
  { tool: 'supply_create_service', method: 'createSupply', args: { title: '服务', description: '描述', subcategoryId: 'cat', priceDescription: '5 元/篇', serviceAreaMode: 'REMOTE', contactPhone: '13800000000' } },
  { tool: 'supply_create_communication_preview', method: 'createPreview', args: { matchRunId: 'match-1' } },
]

const callCtx = { signal: new AbortController().signal } as never

function toolOf (service: SupplyService, name: string) {
  const found = supplyTools(service).find(item => item.name === name)
  if (!found) throw new Error(`tool missing: ${name}`)
  return found
}

function mocked (service: SupplyService, method: keyof SupplyService) {
  return service[method]
}

describe('supply agent tools', () => {
  it('registers the full tool surface', () => {
    const names = supplyTools(stubService()).map(item => item.name)
    expect(new Set(names).size).toBe(names.length)
    for (const name of ['supply_status', 'supply_search_market', 'supply_find_suppliers', 'supply_my_services', 'supply_conversations']) {
      expect(names).toContain(name)
    }
    expect(names).toHaveLength(19)
  })

  it.each(GATED)('refuses $tool until the model passes confirmed=true', async ({ tool, method, args }) => {
    const service = stubService()
    const parameters = toolOf(service, tool).parameters as { properties?: Record<string, unknown> }
    expect(parameters.properties?.confirmed).toBeTruthy()
    await expect(toolOf(service, tool).execute(args, callCtx)).rejects.toMatchObject({ code: 'CONFIRM_REQUIRED', status: 409 })
    expect(mocked(service, method)).not.toHaveBeenCalled()
  })

  it.each(GATED)('dispatches $tool once confirmed', async ({ tool, method, args }) => {
    const service = stubService()
    await toolOf(service, tool).execute({ ...args, confirmed: true }, callCtx)
    expect(mocked(service, method)).toHaveBeenCalled()
  })

  it.each(DRAFT)('dispatches the private draft tool $tool without confirmation', async ({ tool, method, args }) => {
    const service = stubService()
    await toolOf(service, tool).execute(args, callCtx)
    expect(mocked(service, method)).toHaveBeenCalled()
  })

  it('keeps read tools available without confirmation', async () => {
    const service = stubService()
    await toolOf(service, 'supply_search_market').execute({ direction: 'DEMAND' }, callCtx)
    expect(mocked(service, 'market')).toHaveBeenCalledWith({ direction: 'DEMAND' })
    await toolOf(service, 'supply_social_profile').execute({ platform: 'xhs', accountId: 'u1' }, callCtx)
    expect(mocked(service, 'socialProfile')).toHaveBeenCalledWith({
      platform: 'xhs',
      accountId: 'u1',
      signal: expect.any(AbortSignal) as AbortSignal,
    })
  })
})
