import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SupplyService } from '../../src/supply/service.ts'

const KEY = `sk-${'b'.repeat(48)}`

let root = ''
let stored: string | undefined
let fetchCalls: Array<{ url: string; authorization: string; body: string }>

function makeCtx (): Context {
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async () => (stored === undefined ? undefined : { value: stored }),
    describe: async () => ({ configured: stored !== undefined, source: 'test', writable: true, masked: '' }),
  } as never)
  return ctx
}

/** 按平台真实形态回应：MCP 走 JSON-RPC，公开市场走 `{ code, data }` 信封。 */
function stubFetch (mode: 'ok' | 'unauthorized' | 'off' | 'authority-down' | 'supply-503'): void {
  fetchCalls = []
  const collect = (input: string, init?: RequestInit): string => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    const body = typeof init?.body === 'string' ? init.body : ''
    fetchCalls.push({ url: input, authorization: headers.Authorization ?? '', body })
    return body
  }
  if (mode === 'off') {
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      collect(input, init)
      throw new TypeError('network disabled in test')
    })
    return
  }
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const body = collect(input, init)
    const reply = (payload: unknown, session = ''): Response => new Response(JSON.stringify(payload), {
      status: mode === 'unauthorized' && input.endsWith('/mcp') ? 401 : 200,
      headers: { 'Content-Type': 'application/json', ...(session ? { 'mcp-session-id': session } : {}) },
    })
    if (input.includes('/market/listings')) {
      if (mode === 'supply-503') {
        return new Response(JSON.stringify({ code: 503, message: 'service unavailable', data: null }), { status: 503 })
      }
      return reply({ code: 0, data: { list: [{ id: 'listing-1', direction: 'DEMAND', title: '本地探店需求' }], total: 1, page: 1, pageSize: 12 } })
    }
    if (input.includes('/market/categories')) {
      return reply({ code: 0, data: [{ id: 'cat-1', key: 'influencer_distribution', nameZh: '找达人 / 找分销', nameEn: 'Influencer', enabled: true, children: [{ id: 'cat-2', key: 'influencer_distribution.store_visits', nameZh: '达人探店', nameEn: 'Store Visits', level: 2, enabled: true }] }] })
    }
    const message = JSON.parse(body || '{}') as { id?: number; method?: string }
    if (message.method === 'initialize') return reply({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }, 'session-1')
    if (message.method === 'notifications/initialized') return new Response('', { status: 202 })
    if (mode === 'authority-down') {
      return new Response(JSON.stringify({ code: 503, message: 'service unavailable', data: { error: 'MCP_AUTHORITY_UNAVAILABLE' } }), { status: 503 })
    }
    return reply({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ code: 'OK', data: { listing: { id: 'listing-9', status: 'DRAFT' }, candidates: [{ serviceListingId: 'svc-1', score: 0.9 }] } }) }],
        isError: false,
      },
    })
  })
}

let service: SupplyService

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-supply-'))
  process.env.DSH_HOME = root
  delete process.env.AIWORKIN_BASE_URL
  stored = undefined
  service = await SupplyService.create(makeCtx())
})

afterEach(async () => {
  service.dispose()
  delete process.env.DSH_HOME
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

describe('aipdd key gate', () => {
  it('reports an unconfigured client without touching the network', async () => {
    stubFetch('off')
    const status = await service.status()
    expect(status).toMatchObject({ configured: false, maskedKey: '', source: '', baseUrl: 'https://api.aiworkin.com' })
    expect(fetchCalls).toHaveLength(0)
  })

  it('blocks every platform read until the key is filled in', async () => {
    stubFetch('off')
    const reads = [() => service.market({ direction: 'DEMAND' }), () => service.categories('DEMAND'), () => service.talents({ keyword: '探店' })]
    for (const call of reads) {
      await expect(call()).rejects.toMatchObject({ code: 'AIPDD_KEY_REQUIRED', status: 428 })
    }
    expect(fetchCalls).toHaveLength(0)
  })

  it('reports the shared key masked with its source and never echoes it', async () => {
    stored = KEY
    stubFetch('off')
    const status = await service.status()
    expect(status).toMatchObject({ configured: true, maskedKey: 'sk-****bbbb', source: 'test' })
    expect(JSON.stringify(status)).not.toContain(KEY)
    expect(fetchCalls).toHaveLength(0)
  })
})

describe('platform channels', () => {
  beforeEach(() => {
    stored = KEY
    stubFetch('ok')
  })

  it('reads the public market over REST with the bearer key', async () => {
    const page = await service.market({ direction: 'DEMAND', keyword: '探店', pageSize: 999 })
    expect(page.list[0]).toMatchObject({ id: 'listing-1' })
    expect(fetchCalls[0]?.url).toContain('/market/listings?direction=DEMAND')
    expect(fetchCalls[0]?.url).toContain('pageSize=50')
    expect(fetchCalls[0]?.authorization).toBe(`Bearer ${KEY}`)
  })

  it('writes through MCP with a session and returns the inner payload', async () => {
    const result = await service.startMatch('listing-1', ['svc-1', 'svc-1', ' '])
    expect(result).toMatchObject({ listingId: 'listing-1', status: 'DRAFT' })
    const call = fetchCalls.at(-1)
    expect(call?.url).toBe('https://api.aiworkin.com/mcp')
    expect(call?.authorization).toBe(`Bearer ${KEY}`)
    expect(call?.body).toContain('"name":"start_match"')
    expect(call?.body).toContain('"selectedServiceListingIds":["svc-1"]')
    expect(service.records().map(item => item.listingId)).toEqual(['listing-1'])
  })

  it('reuses one idempotency key per demand when matching is retried', async () => {
    const first = await service.startMatch('listing-1', ['svc-1'])
    const body = fetchCalls.at(-1)?.body ?? ''
    const key = /"idempotencyKey":"([^"]+)"/.exec(body)?.[1] ?? ''
    expect(key).toMatch(/^sm_/)
    expect(first.matchRunId).toBe('')
    await service.startMatch('listing-1', ['svc-1'])
    expect(fetchCalls.at(-1)?.body).toContain(`"idempotencyKey":"${key}"`)
  })

})

describe('平台故障的退路与提示', () => {
  beforeEach(() => {
    stored = KEY
  })

  it('MCP 权限服务 503 时类目退回 REST，仍能按一级类目筛选', async () => {
    stubFetch('authority-down')
    const categories = await service.categories('SUPPLY') as { categories: Array<{ key: string; children: Array<{ key: string }> }> }
    expect(categories.categories[0]).toMatchObject({ key: 'influencer_distribution' })
    expect(categories.categories[0]?.children[0]).toMatchObject({ key: 'influencer_distribution.store_visits' })
    expect(fetchCalls.some(call => call.url.includes('/market/categories?direction=SUPPLY'))).toBe(true)
  })

  it('服务池 503 给出可行动的错误码与说明，而不是原样 JSON', async () => {
    stubFetch('supply-503')
    await expect(service.market({ direction: 'SUPPLY' })).rejects.toMatchObject({
      code: 'AIWORKIN_UNAVAILABLE',
      status: 503,
      message: expect.stringContaining('公开服务池') as string,
    })
  })

  it('发布类 MCP 调用遇到 MCP_AUTHORITY_UNAVAILABLE 时提示稍后重试', async () => {
    stubFetch('authority-down')
    await expect(service.categories('DEMAND')).resolves.toBeDefined()
    await expect(service.talents({ keyword: '探店' })).rejects.toMatchObject({
      code: 'AIWORKIN_UNAVAILABLE',
      message: expect.stringContaining('MCP_AUTHORITY_UNAVAILABLE') as string,
    })
  })
})
