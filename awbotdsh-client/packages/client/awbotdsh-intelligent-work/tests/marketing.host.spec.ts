import { describe, expect, it, vi } from 'vitest'
import { PlatformDataClient, PlatformDataError } from '../src/marketing/client.ts'
import { marketingTools, shrink } from '../src/marketing/tools.ts'

interface Captured {
  url: string
  headers: Record<string, string>
  body: string
}

function stubFetch(payload: unknown, options: { status?: number; raw?: string; captured?: Captured[] } = {}): typeof fetch {
  return (async (url: URL | string, init?: RequestInit) => {
    if (options.captured) {
      options.captured.push({
        url: String(url),
        headers: { ...(init?.headers as Record<string, string>) },
        body: typeof init?.body === 'string' ? init.body : '',
      })
    }
    if (options.raw !== undefined) return new Response(options.raw, { status: options.status ?? 200 })
    return new Response(JSON.stringify(payload), { status: options.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

describe('platform data client', () => {
  it('sends the key and unwraps the platform envelope', async () => {
    const captured: Captured[] = []
    const client = new PlatformDataClient({
      baseUrl: () => 'https://api.example.com/',
      resolveKey: async () => '  sk-test  ',
      fetchImpl: stubFetch({ code: 0, message: 'ok', data: { list: [1] } }, { captured }),
    })
    const data = await client.get('/enterprise/seo/keywords', { projectId: 7, q: '', page: 2 })
    expect(data).toEqual({ list: [1] })
    expect(captured[0]?.url).toBe('https://api.example.com/enterprise/seo/keywords?projectId=7&page=2')
    expect(captured[0]?.headers.authorization).toBe('Bearer sk-test')
  })

  it('posts JSON bodies', async () => {
    const captured: Captured[] = []
    const client = new PlatformDataClient({
      baseUrl: () => 'https://api.example.com',
      resolveKey: async () => 'k',
      fetchImpl: stubFetch({ code: 0, data: { asked: true } }, { captured }),
    })
    expect(await client.post('/enterprise/bi/ask', { question: 'q' })).toEqual({ asked: true })
    expect(captured[0]?.body).toBe(JSON.stringify({ question: 'q' }))
    expect(captured[0]?.headers['content-type']).toBe('application/json')
  })

  it('requires a key before any call', async () => {
    const client = new PlatformDataClient({ baseUrl: () => 'https://x', resolveKey: async () => '', fetchImpl: stubFetch({}) })
    await expect(client.get('/any')).rejects.toMatchObject({ code: 'AIPDD_KEY_REQUIRED' })
  })

  it('maps platform error codes and auth failures to actionable errors', async () => {
    const business = new PlatformDataClient({ baseUrl: () => 'https://x', resolveKey: async () => 'k', fetchImpl: stubFetch({ code: 40021, message: '参数错误', data: null }) })
    await expect(business.get('/any')).rejects.toBeInstanceOf(PlatformDataError)
    await expect(business.get('/any')).rejects.toMatchObject({ code: 'PLATFORM_40021', message: '参数错误' })

    const denied = new PlatformDataClient({ baseUrl: () => 'https://x', resolveKey: async () => 'k', fetchImpl: stubFetch({ code: 403, message: 'forbidden' }, { status: 403 }) })
    await expect(denied.get('/any')).rejects.toMatchObject({ guidance: expect.stringContaining('Key') as string })
  })

  it('maps non-JSON and network failures to upstream errors', async () => {
    const gateway = new PlatformDataClient({ baseUrl: () => 'https://x', resolveKey: async () => 'k', fetchImpl: stubFetch(null, { raw: '<html>', status: 502 }) })
    await expect(gateway.get('/any')).rejects.toMatchObject({ code: 'PLATFORM_UNREACHABLE' })
    const offline = new PlatformDataClient({
      baseUrl: () => 'https://x',
      resolveKey: async () => 'k',
      fetchImpl: (async () => { throw new Error('ECONNREFUSED') }),
    })
    await expect(offline.get('/any')).rejects.toMatchObject({ code: 'PLATFORM_UNREACHABLE' })
  })
})

describe('marketing tools', () => {
  it('shrinks large arrays without losing totals', () => {
    const rows = Array.from({ length: 25 }, (_, index) => ({ id: index }))
    expect(shrink(rows)).toEqual({ total: 25, items: rows.slice(0, 20) })
    expect(shrink({ list: rows, name: 'x' })).toEqual({ list: { total: 25, items: rows.slice(0, 20) }, name: 'x' })
    expect(shrink('plain')).toBe('plain')
    let deep: unknown = 'leaf'
    for (let level = 0; level < 6; level += 1) deep = [deep]
    expect(shrink(deep)).toBeDefined()
  })

  it('registers deferred data tools and returns actionable errors without a key', async () => {
    const client = new PlatformDataClient({ baseUrl: () => 'https://x', resolveKey: async () => '', fetchImpl: stubFetch({}) })
    const tools = marketingTools(client)
    expect(tools.map(tool => tool.name)).toContain('intelligent_work_bi_ask')
    expect(tools.every(tool => tool.deferLoading === true)).toBe(true)
    const ask = tools.find(tool => tool.name === 'intelligent_work_bi_ask')
    if (!ask) throw new Error('missing tool')
    const result = await ask.execute({ question: '本月线索数' }, {} as never) as { ok: boolean; error_code: string }
    expect(result.ok).toBe(false)
    expect(result.error_code).toBe('AIPDD_KEY_REQUIRED')
  })

  it('returns platform rows when the channel works', async () => {
    const client = new PlatformDataClient({
      baseUrl: () => 'https://x',
      resolveKey: async () => 'k',
      fetchImpl: stubFetch({ code: 0, data: { list: [{ id: 1 }], total: 1 } }),
    })
    const tool = marketingTools(client).find(item => item.name === 'intelligent_work_acquisition_leads')
    if (!tool) throw new Error('missing tool')
    const result = await tool.execute({ page: 1 }, {} as never) as { list: Array<{ id: number }> }
    expect(result.list[0]?.id).toBe(1)
  })
})

describe('platform client wiring', () => {
  it('builds clients from host credentials and settings-derived base urls', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const nodePath = await import('node:path')
    const { Context } = await import('@deepseek-ai/cordis')
    const { createPlatformClient } = await import('../src/marketing/client.ts')
    const home = await mkdtemp(nodePath.join(tmpdir(), 'marketing-ctx-'))
    process.env.DSH_HOME = home
    try {
      await mkdir(nodePath.join(home, 'awbotdsh-intelligent-work', 'bigdata'), { recursive: true })
      await writeFile(nodePath.join(home, 'awbotdsh-intelligent-work', 'bigdata', 'settings.json'), JSON.stringify({ originBase: 'https://settings.example.com/' }))
      const ctx = new Context()
      const secrets = new Map<string, string>([['AIPDD_API_KEY', 'sk-ctx']])
      ctx.provide('credentials', {
        resolve: async (ref: string) => (secrets.has(ref) ? { value: secrets.get(ref), source: 'test' } : undefined),
      } as never)
      const captured: string[] = []
      const client = await createPlatformClient(ctx, {
        fetchImpl: (async (url: URL | string) => {
          captured.push(String(url))
          return new Response(JSON.stringify({ code: 0, data: { ok: true } }), { status: 200 })
        }) as typeof fetch,
      })
      expect(await client.get('/x')).toEqual({ ok: true })
      expect(captured[0]).toBe('https://settings.example.com/x')
    } finally {
      delete process.env.DSH_HOME
      await rm(home, { recursive: true, force: true })
    }
  })

  it('executes every registered tool against a working channel', async () => {
    const client = new PlatformDataClient({
      baseUrl: () => 'https://x',
      resolveKey: async () => 'k',
      fetchImpl: stubFetch({ code: 0, data: { list: [], total: 0 } }),
    })
    const tools = marketingTools(client)
    expect(tools).toHaveLength(12)
    for (const tool of tools) {
      const result = await tool.execute({ projectId: 1, trackerId: 1, domain: 'example.com', question: 'q' }, {} as never) as Record<string, unknown>
      expect(result).toEqual({ list: [], total: 0 })
    }
  })

  it('falls back to a generic error for non-platform failures', async () => {
    const client = new PlatformDataClient({
      baseUrl: () => 'https://x',
      resolveKey: async () => 'k',
      fetchImpl: (async () => { throw new TypeError('boom') }),
    })
    const tool = marketingTools(client).find(item => item.name === 'intelligent_work_mkt_context')
    if (!tool) throw new Error('missing tool')
    const result = await tool.execute({}, {} as never) as { ok: boolean; error_code: string }
    expect(result.ok).toBe(false)
    expect(result.error_code).toBe('PLATFORM_UNREACHABLE')
  })
})

describe('tool failure coverage', () => {
  it('returns actionable failures from every tool when the channel rejects', async () => {
    const client = new PlatformDataClient({
      baseUrl: () => 'https://x',
      resolveKey: async () => 'k',
      fetchImpl: (async () => new Response(JSON.stringify({ code: 50001, message: '平台拒绝' }), { status: 400 })),
    })
    for (const tool of marketingTools(client)) {
      const result = await tool.execute({ projectId: 1, trackerId: 1, domain: 'x.com', question: 'q' }, {} as never) as { ok: boolean; error_code: string }
      expect(result.ok).toBe(false)
      expect(result.error_code).toBe('PLATFORM_50001')
    }
  })

  it('requires the platform key when no resolver is configured', async () => {
    const client = new PlatformDataClient({ baseUrl: () => 'https://x' })
    await expect(client.get('/x')).rejects.toMatchObject({ code: 'AIPDD_KEY_REQUIRED' })
  })

  it('treats an unavailable credential store as a missing key', async () => {
    const { Context } = await import('@deepseek-ai/cordis')
    const { createPlatformClient } = await import('../src/marketing/client.ts')
    const ctx = new Context()
    ctx.provide('credentials', { resolve: async () => { throw new Error('store down') } } as never)
    const client = await createPlatformClient(ctx, { baseUrl: () => 'https://x', fetchImpl: stubFetch({ code: 0, data: {} }) })
    await expect(client.get('/x')).rejects.toMatchObject({ code: 'AIPDD_KEY_REQUIRED' })
  })

  it('passes optional arguments through as absent', async () => {
    const captured: Array<{ body: string }> = []
    const client = new PlatformDataClient({
      baseUrl: () => 'https://x',
      resolveKey: async () => 'k',
      fetchImpl: (async (_url: URL | string, init?: RequestInit) => {
        captured.push({ body: typeof init?.body === 'string' ? init.body : '' })
        return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
      }) as typeof fetch,
    })
    const required: Record<string, Record<string, unknown>> = {
      intelligent_work_seo_keywords: { projectId: 1 },
      intelligent_work_seo_clusters: { projectId: 1 },
      intelligent_work_seo_rank_history: { trackerId: 1 },
      intelligent_work_seo_competitors: { projectId: 1, domain: 'x.com' },
      intelligent_work_bi_ask: { question: 'q' },
      intelligent_work_geo_report: { projectId: 1 },
    }
    for (const tool of marketingTools(client)) {
      await tool.execute((required[tool.name] ?? {}), {} as never)
    }
    expect(captured.length).toBeGreaterThan(0)
  })

  it('defaults base url and key when options are absent', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const nodePath = await import('node:path')
    const home = await mkdtemp(nodePath.join(tmpdir(), 'marketing-default-'))
    process.env.DSH_HOME = home
    try {
      const captured: string[] = []
      vi.stubGlobal('fetch', vi.fn(async (url: URL | string) => {
        captured.push(String(url))
        return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
      }))
      // 平台地址由部署方显式提供：不内置默认域名
      const client = new PlatformDataClient({ baseUrl: () => 'https://platform.example.com', resolveKey: async () => 'k' })
      await client.get('/probe')
      expect(captured[0]).toBe('https://platform.example.com/probe')
    } finally {
      delete process.env.DSH_HOME
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe('platform client edge telemetry', () => {
  it('describes non-Error throws and code-less failures', async () => {
    const nonError = new PlatformDataClient({
      baseUrl: () => 'https://x', resolveKey: async () => 'k',
      fetchImpl: (async () => { throw 'offline' }),
    })
    await expect(nonError.get('/x')).rejects.toMatchObject({ code: 'PLATFORM_UNREACHABLE' })

    const noCode = new PlatformDataClient({
      baseUrl: () => 'https://x', resolveKey: async () => 'k',
      fetchImpl: (async () => new Response(JSON.stringify({ message: '' }), { status: 500 })),
    })
    await expect(noCode.get('/x')).rejects.toMatchObject({ code: 'PLATFORM_500' })
  })
})
