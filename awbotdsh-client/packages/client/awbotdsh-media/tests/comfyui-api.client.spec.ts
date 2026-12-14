import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  COMFYUI_MEDIA_URL,
  COMFYUI_PATHS,
  COMFYUI_TOKEN_HEADER,
  comfyApi,
  comfyFrameOrigin,
  comfyFrameUrl,
  isComfyMediaUrl,
  openComfyTaskStream,
  readComfyMedia,
  requestComfyTicket,
  type ComfyEventStream,
} from '../src/client/comfyui/api.ts'

/** 构造一个 JSON 响应。 */
function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

/** 取出 fetch mock 的最后一个调用。 */
function lastCall(mock: ReturnType<typeof vi.fn>): [string, RequestInit] {
  return mock.mock.calls[mock.mock.calls.length - 1] as [string, RequestInit]
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('ComfyUI 控制面路径', () => {
  it('四个端点集中在 COMFYUI_PATHS，媒体直链由同一前缀派生', () => {
    expect(COMFYUI_PATHS).toEqual({
      api: '/dsh-comfyui/api',
      ticket: '/dsh-comfyui/ticket',
      events: '/dsh-comfyui/events',
      media: '/dsh-comfyui/media',
    })
    expect(COMFYUI_MEDIA_URL.test(COMFYUI_PATHS.media + '?ticket=abc')).toBe(true)
    expect(isComfyMediaUrl('/dsh-comfyui/media?ticket=abc.def')).toBe(true)
    expect(isComfyMediaUrl('/dsh-comfyui/media?ticket=')).toBe(false)
    expect(isComfyMediaUrl('/dsh-comfyui/media?ticket=a/b')).toBe(false)
    expect(isComfyMediaUrl('https://evil.test/dsh-comfyui/media?ticket=abc')).toBe(false)
  })

  it('iframe 地址保留会话隔离参数，origin 可独立解析', () => {
    expect(comfyFrameUrl('http://127.0.0.1:8188', { clientId: 'c 1', sessionId: 's/1', bridgeOrigin: 'http://127.0.0.1:8188' }))
      .toBe('http://127.0.0.1:8188/?dsh_client=c%201&dsh_session=s%2F1&dsh_bridge=http%3A%2F%2F127.0.0.1%3A8188')
    expect(comfyFrameOrigin('http://127.0.0.1:8188')).toBe('http://127.0.0.1:8188')
  })
})

describe('comfyApi', () => {
  it('无请求体时 GET 读设置，走集中路径且不带租约头', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ url: 'http://127.0.0.1:8188', token: 'tk' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(comfyApi()).resolves.toEqual({ url: 'http://127.0.0.1:8188', token: 'tk' })
    const [path, init] = lastCall(fetchMock)
    expect(path).toBe(COMFYUI_PATHS.api)
    expect(init.method).toBe('GET')
    expect(init.cache).toBe('no-store')
    expect(init.credentials).toBe('same-origin')
    expect(new Headers(init.headers).has(COMFYUI_TOKEN_HEADER)).toBe(false)
  })

  it('有请求体时 POST，并携带租约 token 头', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ connected: true }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(comfyApi({ op: 'check' }, 'tk')).resolves.toEqual({ connected: true })
    const [path, init] = lastCall(fetchMock)
    expect(path).toBe(COMFYUI_PATHS.api)
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ op: 'check' }))
    expect(new Headers(init.headers).get(COMFYUI_TOKEN_HEADER)).toBe('tk')
    expect(new Headers(init.headers).get('content-type')).toBe('application/json')
  })

  it('非 2xx 用服务端 error 文本映射成普通 Error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'Authentication failed' }, 403)))
    const error = await comfyApi({ op: 'check' }, 'bad').catch((value: unknown) => value as Error)
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('Error')
    expect(error.message).toBe('Authentication failed')
  })

  it('200 里带 error 仍按失败处理，非文本 error 回退连接失败', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: '工作流尚未就绪' })))
    await expect(comfyApi({ op: 'check' }, 'tk')).rejects.toThrow('工作流尚未就绪')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: true })))
    await expect(comfyApi({ op: 'check' }, 'tk')).rejects.toThrow('连接失败')
  })

  it('网络失败保留 fetch 文案，空消息回退连接失败', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(comfyApi()).rejects.toThrow('Failed to fetch')
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('') }))
    await expect(comfyApi()).rejects.toThrow('连接失败')
  })

  it('中止错误原样抛出，交给调用方按 signal 判断', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError')
    vi.stubGlobal('fetch', vi.fn(async () => { throw abort }))
    await expect(comfyApi(null, null, new AbortController().signal)).rejects.toBeInstanceOf(DOMException)
  })
})

describe('requestComfyTicket', () => {
  it('用 token 头 POST 换一次性 ticket，主 token 不进 URL', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ticket: 'tk-1', expiresAt: 123 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(requestComfyTicket('s 1', 'master')).resolves.toEqual({ ticket: 'tk-1', expiresAt: 123 })
    const [path, init] = lastCall(fetchMock)
    expect(path).toBe(COMFYUI_PATHS.ticket)
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ sessionId: 's 1' }))
    expect(new Headers(init.headers).get(COMFYUI_TOKEN_HEADER)).toBe('master')
    expect(path).not.toContain('master')
  })

  it('未授权或缺 ticket 时抛出可展示错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'Authentication failed' }, 403)))
    await expect(requestComfyTicket('s1', 'bad')).rejects.toThrow('Authentication failed')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({})))
    await expect(requestComfyTicket('s1', 'ok')).rejects.toThrow('连接失败')
  })
})

describe('openComfyTaskStream', () => {
  it('用集中路径与一次性 ticket 开流，把任务列表交给回调', async () => {
    vi.useFakeTimers()
    const recorded: string[] = []
    const streams: ComfyEventStream[] = []
    const tasks: Array<readonly unknown[]> = []
    const stream = openComfyTaskStream({
      sessionId: 's 1',
      loadTicket: async () => 'tk-1',
      onTasks: value => tasks.push(value),
      eventSource: (url) => {
        recorded.push(url)
        const handle: ComfyEventStream = { onmessage: null, onerror: null, close() {} }
        streams.push(handle)
        return handle
      },
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(recorded).toEqual([COMFYUI_PATHS.events + '?sessionId=s+1&ticket=tk-1'])
    expect(recorded[0]).not.toContain('token=')
    streams[0]!.onmessage?.({ data: JSON.stringify({ tasks: [{ promptId: 'p1' }] }) } as MessageEvent)
    streams[0]!.onmessage?.({ data: 'not json' } as MessageEvent)
    expect(tasks).toEqual([[{ promptId: 'p1' }]])
    stream.close()
  })

  it('错误后关闭旧流并按间隔重连，每次重连都换新 ticket；close() 后停止重连', async () => {
    vi.useFakeTimers()
    const urls: string[] = []
    const streams: Array<ComfyEventStream & { closed: number }> = []
    let ticketCalls = 0
    const handle = openComfyTaskStream({
      sessionId: 's1',
      loadTicket: async () => `tk${++ticketCalls}`,
      onTasks: () => undefined,
      retryMs: 100,
      eventSource: (url) => {
        urls.push(url)
        const stream = { onmessage: null, onerror: null, closed: 0, close() { this.closed += 1 } }
        streams.push(stream)
        return stream
      },
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(urls).toHaveLength(1)
    expect(urls[0]).toBe(COMFYUI_PATHS.events + '?sessionId=s1&ticket=tk1')
    streams[0]!.onerror?.()
    expect(streams[0]!.closed).toBe(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(urls).toHaveLength(2)
    expect(urls[1]).toBe(COMFYUI_PATHS.events + '?sessionId=s1&ticket=tk2')
    handle.close()
    expect(streams[1]!.closed).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(urls).toHaveLength(2)
  })

  it('ticket 领取失败时按间隔重试，不抛到调用方', async () => {
    vi.useFakeTimers()
    let calls = 0
    const urls: string[] = []
    openComfyTaskStream({
      sessionId: 's1',
      loadTicket: async () => { calls += 1; throw new Error('连接失败') },
      onTasks: () => undefined,
      retryMs: 50,
      eventSource: (url) => { urls.push(url); return { onmessage: null, onerror: null, close() {} } },
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(50)
    expect(calls).toBe(2)
    expect(urls).toEqual([])
  })
})

describe('readComfyMedia', () => {
  const origin = 'http://localhost:3000'

  it('只接受同源媒体直链', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(readComfyMedia('https://evil.test/dsh-comfyui/media?ticket=abc', { origin })).rejects.toThrow('无法读取图片')
    await expect(readComfyMedia('/api/other', { origin })).rejects.toThrow('无法读取图片')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('读取允许的图片类型与字节', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['abc']), {
      headers: { 'content-type': 'image/png; charset=binary', 'content-length': '3' },
    })))
    await expect(readComfyMedia('/dsh-comfyui/media?ticket=abc', { origin })).resolves.toMatchObject({ mediaType: 'image/png', size: 3 })
  })

  it('拒绝不支持的媒体类型与超限体积', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['abc']), { headers: { 'content-type': 'text/html' } })))
    await expect(readComfyMedia('/dsh-comfyui/media?ticket=abc', { origin })).rejects.toThrow('DSH 无法引用这种图片格式')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['abc']), { headers: { 'content-type': 'image/png' } })))
    await expect(readComfyMedia('/dsh-comfyui/media?ticket=abc', { origin, maxBytes: 2 })).rejects.toThrow('图片超过 20 MB')
  })

  it('非 2xx 与网络失败都映射成文件不可读', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'expired' }, 502)))
    await expect(readComfyMedia('/dsh-comfyui/media?ticket=abc', { origin })).rejects.toThrow('无法读取图片')
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(readComfyMedia('/dsh-comfyui/media?ticket=abc', { origin })).rejects.toThrow('无法读取图片')
  })
})
