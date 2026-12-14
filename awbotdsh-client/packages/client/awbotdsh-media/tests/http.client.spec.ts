import { afterEach, describe, expect, it, vi } from 'vitest'
import { getJson, postBinary, postJson, readJson } from '../src/client/http.ts'

/** 构造一个 JSON 响应。 */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** 取出 fetch mock 的最后一个调用。 */
function lastCall(mock: ReturnType<typeof vi.fn>): [string, RequestInit] {
  return mock.mock.calls[mock.mock.calls.length - 1] as [string, RequestInit]
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('readJson', () => {
  it('解析 2xx 的 JSON 响应体', async () => {
    await expect(readJson(jsonResponse({ ok: 1 }))).resolves.toEqual({ ok: 1 })
  })

  it('空响应体解析为空对象', async () => {
    await expect(readJson(new Response('', { status: 200 }))).resolves.toEqual({})
  })

  it('非 2xx 优先使用服务端 error 文本', async () => {
    await expect(readJson(jsonResponse({ error: '项目不存在' }, 404))).rejects.toThrow('项目不存在')
  })

  it('非 2xx 且响应不是 JSON 时回退到响应文本', async () => {
    await expect(readJson(new Response('  boom  ', { status: 500 }))).rejects.toThrow('boom')
  })

  it('非 2xx 且没有可读文本时回退到状态码', async () => {
    await expect(readJson(new Response('', { status: 502 }))).rejects.toThrow('HTTP 502')
  })
})

describe('requestJson', () => {
  it('getJson 默认 GET，成功时返回解析后的响应体', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ directory: '/tmp' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(getJson('/api/drama/state')).resolves.toEqual({ directory: '/tmp' })
    const [path, init] = lastCall(fetchMock)
    expect(path).toBe('/api/drama/state')
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
    expect(init.credentials).toBe('same-origin')
  })

  it('postJson 以 POST 发送 JSON 请求体', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ task: { id: 't1' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(postJson('/api/drama/tools/submit', { projectId: 'p1' })).resolves.toEqual({ task: { id: 't1' } })
    const [path, init] = lastCall(fetchMock)
    expect(path).toBe('/api/drama/tools/submit')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ projectId: 'p1' }))
    expect(new Headers(init.headers).get('content-type')).toBe('application/json')
  })

  it('failOnBodyError 把 200 响应里的 error 当失败', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: '目录无效' })))
    await expect(getJson('/api/drama/state', { failOnBodyError: true })).rejects.toThrow('目录无效')
  })

  it('未开启 failOnBodyError 时保留带 error 的响应体', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: '模型服务未配置' })))
    await expect(getJson('/api/drama/tools/models')).resolves.toEqual({ error: '模型服务未配置' })
  })

  it('failOnBodyError 且 error 不是文本时使用兜底消息', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: true })))
    await expect(getJson('/api/drama/state', { failOnBodyError: true })).rejects.toThrow('请求失败')
  })

  it('postBinary 上传二进制请求体并解析响应', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ relative: 'a.png', url: '/x/a.png', name: 'a.png', bytes: 3 }))
    vi.stubGlobal('fetch', fetchMock)
    const file = new Blob(['abc'])
    await expect(postBinary('/api/drama/tools/upload', file, { 'x-file-name': 'a.png' })).resolves.toMatchObject({ name: 'a.png' })
    const [path, init] = lastCall(fetchMock)
    expect(path).toBe('/api/drama/tools/upload')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(file)
    expect((init.headers as Record<string, string>)['x-file-name']).toBe('a.png')
  })
})
