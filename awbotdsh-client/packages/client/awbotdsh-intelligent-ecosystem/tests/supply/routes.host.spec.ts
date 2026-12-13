import { describe, expect, it, vi } from 'vitest'
import { dispatchSupplyAction } from '../../src/supply/routes.ts'
import { SupplyError } from '../../src/supply/errors.ts'
import type { SupplyService } from '../../src/supply/service.ts'

// 并入生态后不再单独注册 HTTP 路由（世界域统一持有 webServer），这里只覆盖面板动作分派：
// 动作语义与原来 `/api/supply/<action>` 一致，独立 `/supply` 页面由生态面板承载。

describe('supply action dispatch', () => {
  const service = (): SupplyService => ({
    market: vi.fn(async (query: Record<string, unknown>) => ({ echoed: query })),
    createDemand: vi.fn(async (input: Record<string, unknown>) => ({ title: input.title })),
  }) as unknown as SupplyService

  it('routes a read action with its query parameters', async () => {
    const stub = service()
    const result = await dispatchSupplyAction(stub, 'market', new URLSearchParams('direction=SUPPLY&page=2'), {})
    expect(result).toEqual({ echoed: { direction: 'SUPPLY', keyword: null, province: null, city: null, category: null, page: '2', pageSize: null } })
  })

  it('routes a write action with the request body', async () => {
    const stub = service()
    await expect(dispatchSupplyAction(stub, 'demand/draft', new URLSearchParams(), { title: '探店需求' }))
      .resolves.toEqual({ title: '探店需求' })
  })

  it('rejects unknown actions with a 404-coded error', async () => {
    await expect(dispatchSupplyAction(service(), 'nope', new URLSearchParams(), {})).rejects.toBeInstanceOf(SupplyError)
    await expect(dispatchSupplyAction(service(), 'nope', new URLSearchParams(), {})).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })
})
