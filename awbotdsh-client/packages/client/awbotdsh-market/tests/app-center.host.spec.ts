/**
 * 应用中心目录读取：Host 照 OEM AppDirectoryService 的口径读外部公开目录。
 *
 * 覆盖字段归一化（驼峰、缺值空串、只接受 http(s) 首页）、按 clientId 去重、
 * 无首页条目被过滤、本地分页，以及 60 秒缓存与上游错误。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const calls: string[] = []
let pages: Row[][] = []
let failStatus: number | undefined

function stubUpstream(): void {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    calls.push(String(input))
    if (failStatus !== undefined) return new Response('{"error":{"message":"boom"}}', { status: failStatus })
    const url = new URL(String(input))
    const page = Number(url.searchParams.get('page') ?? '1')
    const rows = pages[page - 1] ?? []
    return new Response(JSON.stringify({ data: { items: rows, meta: { total: pages.flat().length } } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }))
}

const { listAppCenter, appCenterDetail } = await import('../src/app-directory.ts')

beforeEach(() => {
  calls.length = 0
  failStatus = undefined
  pages = []
  stubUpstream()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('应用中心目录', () => {
  it('字段归一化、去重、过滤无首页条目并本地分页', async () => {
    pages = [[
      { client_id: 'a1', name: ' Alpha ', description: 'first', category: 'office', scopes: 'openid email', homepage_url: 'https://alpha.example' },
      { client_id: 'a1', name: 'Alpha duplicate', homepage_url: 'https://alpha.example' },
      { client_id: 'a2', name: 'No home', homepage_url: '' },
      { client_id: 'a3', name: 'Bad proto', homepage_url: 'javascript:alert(1)' },
      { client_id: 'a4', name: 'Beta', category: 'tools', homepage_url: 'http://beta.example/x' },
    ]]
    const first = await listAppCenter({ page: 1, pageSize: 1 }, 5000)
    expect(first.total).toBe(2)
    expect(first.items).toHaveLength(1)
    expect(first.items[0]).toEqual({
      clientId: 'a1', name: 'Alpha', description: 'first', category: 'office',
      scopes: ['openid', 'email'], homepageUrl: 'https://alpha.example/',
    })
    expect(first.categories).toEqual(['office', 'tools'])
    const callsAfterFirst = calls.length
    const second = await listAppCenter({ page: 2, pageSize: 1 }, 5000)
    expect(second.items.map(item => item.clientId)).toEqual(['a4'])
    // 第二次命中缓存，不再请求上游。
    expect(calls.length).toBe(callsAfterFirst)
  })

  it('把分类与关键词透传给上游', async () => {
    pages = [[]]
    await listAppCenter({ category: 'office', q: 'alpha' }, 5000)
    const url = new URL(calls[0] ?? 'http://x')
    expect(url.searchParams.get('category')).toBe('office')
    expect(url.searchParams.get('q')).toBe('alpha')
  })

  it('详情读取单项并带发布时间', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: { client_id: 'a1', name: 'Alpha', homepage_url: 'https://alpha.example', published_at: '2026-01-02T00:00:00Z' },
    }), { status: 200 })))
    await expect(appCenterDetail('a1', 5000)).resolves.toMatchObject({
      clientId: 'a1', name: 'Alpha', homepageUrl: 'https://alpha.example/', publishedAt: '2026-01-02T00:00:00Z',
    })
    await expect(appCenterDetail('  ', 5000)).rejects.toThrow('应用标识不正确')
  })

  it('上游错误与 404 分别给出可读错误', async () => {
    failStatus = 500
    await expect(listAppCenter({ q: 'x' }, 5000)).rejects.toThrow('应用目录返回 500')
    failStatus = 404
    await expect(appCenterDetail('missing', 5000)).rejects.toThrow('应用不存在')
  })
})
