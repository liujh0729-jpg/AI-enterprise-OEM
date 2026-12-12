import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { SmallWorldSession } from '../../src/bridge.ts'
import type { SupplyService } from '../../src/supply/service.ts'

function session (service: SupplyService): SmallWorldSession {
  const stub = Object.create(SmallWorldSession.prototype) as SmallWorldSession & { context: Context }
  Object.defineProperty(stub, 'supplyService', { value: async () => service })
  return stub
}

function service (): SupplyService {
  return {
    market: vi.fn(async (query: Record<string, unknown>) => ({ echoed: query })),
    createDemand: vi.fn(async (input: Record<string, unknown>) => ({ title: input.title })),
  } as unknown as SupplyService
}

describe('small-world session supply action', () => {
  it('normalizes a bare path and merges the query field into read parameters', async () => {
    const result = await session(service()).supplyAction({
      action: 'supply:api',
      supplyAction: 'api/supply/market',
      query: { direction: 'SUPPLY', keyword: '探店' },
    })
    expect(result).toMatchObject({ echoed: { direction: 'SUPPLY', keyword: '探店' } })
  })

  it('passes write parameters from the body', async () => {
    await expect(session(service()).supplyAction({
      action: 'supply:api',
      supplyAction: 'demand/draft',
      title: '探店需求',
    })).resolves.toEqual({ title: '探店需求' })
  })
})
