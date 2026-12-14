import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleSupplyAction } from '../../src/supply/routes.ts'
import type { SupplyService } from '../../src/supply/service.ts'

/** 世界路由以 `supply:api` 转发过来的正文：动作 + 读接口查询参数 + 写接口字段。 */
function stubService () {
  return {
    market: vi.fn(async (query: Record<string, unknown>) => ({ echoed: query })),
    createDemand: vi.fn(async (input: Record<string, unknown>) => ({ title: input.title, body: input })),
    status: vi.fn(async () => ({ configured: true })),
  }
}

/** 入口只接受完整 SupplyService；断言仍读 stubbed 的 vi.fn 句柄。 */
function asService (mocks: ReturnType<typeof stubService>): SupplyService {
  return mocks as unknown as SupplyService
}

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-supply-action-'))
  process.env.DSH_HOME = root
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

describe('supply:api action entry', () => {
  it('normalizes a bare path and merges the query field into read parameters', async () => {
    const mocks = stubService()
    const result = await handleSupplyAction({
      service: asService(mocks),
      supplyAction: 'api/supply/market?page=2',
      query: { direction: 'SUPPLY', keyword: '探店' },
    })
    expect(result).toMatchObject({ echoed: { direction: 'SUPPLY', keyword: '探店', page: '2' } })
    expect(mocks.market).toHaveBeenCalledTimes(1)
  })

  it('passes write parameters from the body and never forwards the routing fields', async () => {
    const service = asService(stubService())
    const result = await handleSupplyAction({
      service,
      supplyAction: 'demand/draft',
      title: '探店需求',
      query: { ignored: 'x' },
    }) as { title: string; body: Record<string, unknown> }
    expect(result.title).toBe('探店需求')
    expect(result.body).toEqual({ title: '探店需求' })
  })

  it('builds the service from the host context, and refuses to run with neither context nor service', async () => {
    const status = await handleSupplyAction({ ctx: new Context(), supplyAction: 'status' }) as { configured: boolean }
    expect(status.configured).toBe(false)
    await expect(handleSupplyAction({ supplyAction: 'status' })).rejects.toMatchObject({ code: 'CONFIG_INVALID', status: 500 })
  })
})
