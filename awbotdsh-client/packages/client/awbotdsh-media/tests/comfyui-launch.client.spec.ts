import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMFYUI_PATHS, COMFYUI_TOKEN_HEADER } from '../src/client/comfyui/api.ts'
import { launchAndOpenComfyUI } from '../src/client/comfyui/client.js'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

interface SettingsFixture {
  url: string
  token: string
  launcher: {
    connected: boolean
    supported: boolean
    phase?: string
    error?: string
    selected: { path: string; kind: string } | null
    targets?: unknown[]
  }
}

function settings(overrides: Partial<SettingsFixture> = {}): SettingsFixture {
  return {
    url: 'http://127.0.0.1:8188',
    token: 'tk',
    launcher: { connected: true, supported: true, phase: 'ready', selected: null, targets: [] },
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

async function failureOf(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await promise
  } catch (value) {
    return value as Error & { code?: string }
  }
  throw new Error('expected rejection')
}

describe('launchAndOpenComfyUI', () => {
  it('已运行就直接打开，不发起启动请求', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(settings()))
    vi.stubGlobal('fetch', fetchMock)
    const phases: string[] = []
    const openUrl = vi.fn()
    await launchAndOpenComfyUI({ onPhase: phase => phases.push(phase), openUrl })
    expect(phases).toEqual(['opening'])
    expect(openUrl).toHaveBeenCalledWith('http://127.0.0.1:8188')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe(COMFYUI_PATHS.api)
    expect(init.method).toBe('GET')
  })

  it('本机未运行时先选择目标并启动，等待就绪后再打开', async () => {
    let settingsCalls = 0
    const posts: Array<{ body: unknown; token: string | null }> = []
    const fetchMock = vi.fn(async (_path: string, init: RequestInit) => {
      const method = init.method ?? 'GET'
      if (method === 'GET') {
        settingsCalls += 1
        const connected = settingsCalls >= 3
        return jsonResponse(settings({
          launcher: { connected, supported: true, phase: connected ? 'ready' : 'starting', selected: { path: 'C:\\AI\\ComfyUI', kind: 'comfyui' }, targets: [] },
        }))
      }
      const body = JSON.parse(String(init.body)) as { op: string }
      posts.push({ body, token: new Headers(init.headers).get(COMFYUI_TOKEN_HEADER) })
      if (body.op === 'launcherStart') return jsonResponse({ phase: 'starting', connected: false })
      return jsonResponse({ phase: 'ready', connected: false })
    })
    vi.stubGlobal('fetch', fetchMock)
    const phases: string[] = []
    const openUrl = vi.fn()
    await launchAndOpenComfyUI({ onPhase: phase => phases.push(phase), openUrl, pollingMs: 1, timeoutMs: 1000 })
    expect(phases).toEqual(['opening', 'starting'])
    expect(posts.map(post => (post.body as { op: string }).op)).toEqual(['launcherSelect', 'launcherStart'])
    expect(posts[0]?.body).toEqual({ op: 'launcherSelect', path: 'C:\\AI\\ComfyUI', kind: 'comfyui' })
    expect(posts.every(post => post.token === 'tk')).toBe(true)
    // 启动后的轮询再次读取设置：第二次 still starting，第三次 connected。
    expect(settingsCalls).toBe(3)
    expect(openUrl).toHaveBeenCalledWith('http://127.0.0.1:8188')
  })

  it('未配置启动路径时给出 need-setup 分类', async () => {
    const fetchMock = vi.fn(async (_path: string, init: RequestInit) => {
      if ((init.method ?? 'GET') === 'GET') {
        const phase = fetchMock.mock.calls.length === 1 ? 'starting' : 'starting'
        return jsonResponse(settings({
          launcher: { connected: false, supported: true, phase, selected: null, targets: [] },
        }))
      }
      return jsonResponse({ error: '请先检测或选择启动路径' }, 400)
    })
    vi.stubGlobal('fetch', fetchMock)
    const error = await failureOf(launchAndOpenComfyUI({ openUrl: vi.fn() }))
    expect(error.code).toBe('need-setup')
    expect(error.message).toContain('请先检测或选择启动路径')
  })

  it('启动后迟迟未就绪时以 timeout 失败', async () => {
    const fetchMock = vi.fn(async (_path: string, init: RequestInit) => {
      if ((init.method ?? 'GET') === 'GET') {
        return jsonResponse(settings({
          launcher: { connected: false, supported: true, phase: 'starting', selected: { path: 'C:\\AI\\ComfyUI', kind: 'comfyui' }, targets: [] },
        }))
      }
      return jsonResponse({ phase: 'starting', connected: false })
    })
    vi.stubGlobal('fetch', fetchMock)
    const error = await failureOf(launchAndOpenComfyUI({ openUrl: vi.fn(), pollingMs: 1, timeoutMs: 5 }))
    expect(error.code).toBe('timeout')
  })

  it('控制面不可达时以 connect-failed 失败', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Failed to fetch') }))
    const error = await failureOf(launchAndOpenComfyUI({ openUrl: vi.fn() }))
    expect(error.code).toBe('connect-failed')
  })
})
