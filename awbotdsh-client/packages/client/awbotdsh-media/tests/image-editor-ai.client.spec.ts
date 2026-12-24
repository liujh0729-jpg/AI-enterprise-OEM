import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  aiModelValueProblem,
  cancelAiTask,
  fetchImageModelDefaults,
  mediaUrlOf,
  NO_MODEL_DEFAULTS,
  resolveImageModel,
  resultImages,
  waitAiTask,
  type AiTask,
  type ImageModelCatalog,
} from '../src/client/editor/ai.ts'

interface FetchCall {
  url: string
  method: string
}

/** JSON response the editor's `readJson` accepts. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/**
 * Stub `fetch` with a queue of task snapshots; every request is recorded so a
 * test can tell polls from the cancellation POST.
 */
function stubTaskQueue(tasks: AiTask[]): FetchCall[] {
  const calls: FetchCall[] = []
  let index = 0
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = input
    const method = init?.method ?? 'GET'
    calls.push({ url, method })
    if (url.startsWith('/api/drama/tools/cancel')) return jsonResponse({})
    const task = tasks[Math.min(index, tasks.length - 1)] as AiTask
    index += 1
    return jsonResponse(task)
  })
  return calls
}

/** Settle a promise into a value-or-error result so a fake clock can advance first. */
function track<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return promise.then(
    value => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('image editor AI helpers', () => {
  it('flags API-key-looking and unknown model values before submitting', () => {
    const catalog = [{ id: 'host|seedream-4.0' }, { id: 'host|seedream-3.0' }]
    expect(aiModelValueProblem('', catalog)).toBeNull()
    expect(aiModelValueProblem('host|seedream-4.0', catalog)).toBeNull()
    // sk- 前缀和 32 位以上无分隔符的串都按密钥处理。
    expect(aiModelValueProblem('sk-a6b211faeb2d462aeaca1973bfe52a51f19430c44c573ed4', catalog)).toBe('looks-like-api-key')
    expect(aiModelValueProblem('a6b211faeb2d462aeaca1973bfe52a51f194', catalog)).toBe('looks-like-api-key')
    // 目录已加载时，不在目录里的模型也会被拦下。
    expect(aiModelValueProblem('host|unknown-model', catalog)).toBe('not-in-catalog')
    // 目录未加载（null / 空）时不判目录，只判密钥形态。
    expect(aiModelValueProblem('host|unknown-model', null)).toBeNull()
    expect(aiModelValueProblem('host|unknown-model', [])).toBeNull()
  })

  it('reads relative, absolute and string result images', () => {
    const files = resultImages({
      id: 'task-1',
      status: 'done',
      result: {
        images: [
          { relative: 'out-1.png', url: '', name: 'out-1.png', bytes: 12 },
          { relative: '', url: 'https://cdn.test/out-2.png', name: '' },
          'out-3.png',
        ],
      },
    })
    expect(files.map(file => file.name)).toEqual(['out-1.png', 'out-2.png', 'out-3.png'])
    expect(mediaUrlOf(files[0]!)).toBe('/drama-media/__tools__/out-1.png')
    expect(mediaUrlOf(files[1]!)).toBe('https://cdn.test/out-2.png')
  })

  it('returns no files when a task carries no image result', () => {
    expect(resultImages({ id: 'task-2', status: 'done' })).toEqual([])
    expect(resultImages({ id: 'task-3', status: 'failed', error: 'boom' })).toEqual([])
  })
})

describe('image editor AI task polling', () => {
  beforeEach(() => {
    // 这组用例的前提是浏览器没有 EventSource：显式声明，不依赖测试运行时是否自带。
    vi.stubGlobal('EventSource', undefined)
  })

  it('reports every poll and returns the finished task', async () => {
    vi.useFakeTimers()
    const calls = stubTaskQueue([
      { id: 't1', status: 'running', progress: { done: 1, total: 3, label: '生成中' } },
      { id: 't1', status: 'running', progress: { done: 2, total: 3, label: '收尾' } },
      { id: 't1', status: 'done', result: { images: ['out.png'] } },
    ])
    const labels: string[] = []
    const pending = track(waitAiTask('t1', {
      onProgress: progress => labels.push(progress.progress?.label ?? ''),
    }))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1500)
    await vi.advanceTimersByTimeAsync(1500)
    const result = await pending
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.status).toBe('done')
    expect(labels).toEqual(['生成中', '收尾', ''])
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(calls).toHaveLength(3)
  })

  it('fails the wait and keeps the host error text', async () => {
    stubTaskQueue([{ id: 't2', status: 'failed', error: '模型额度不足' }])
    await expect(waitAiTask('t2')).rejects.toThrow(/模型额度不足/)
  })

  it('reports a cancellation without its own error text', async () => {
    stubTaskQueue([{ id: 't3', status: 'cancelled' }])
    await expect(waitAiTask('t3')).rejects.toThrow(/cancelled/)
  })

  it('times out, stops polling and cancels the task on the host', async () => {
    vi.useFakeTimers()
    const calls = stubTaskQueue([{ id: 't4', status: 'running' }])
    const pending = track(waitAiTask('t4', { timeoutMs: 3000, intervalMs: 1000 }))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(3100)
    const result = await pending
    expect(result.ok).toBe(false)
    if (!result.ok) {
      const message = (result.error as Error).message
      expect(message).toMatch(/timed out/)
      // 详细报错：说明是哪个任务、等了多久、最后看到的状态与下一步。
      expect(message).toContain('t4')
      expect(message).toContain('已请求取消')
      expect(message).toContain('最后观察到')
    }
    // 超时后只取消一次，且不再继续轮询。
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(calls.at(-1)?.url).toContain('/api/drama/tools/cancel')
  })

  it('names the task and last observed progress in the timeout error', async () => {
    vi.useFakeTimers()
    stubTaskQueue([{ id: 't9', status: 'running', progress: { done: 0, total: 1, label: '等待模型返回' } }])
    const pending = track(waitAiTask('t9', { timeoutMs: 3000, intervalMs: 1000 }))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(3100)
    const result = await pending
    expect(result.ok).toBe(false)
    if (!result.ok) {
      const message = (result.error as Error).message
      expect(message).toContain('t9')
      expect(message).toContain('等待模型返回')
      expect(message).toContain('running')
    }
  })

  it('names the task in a failed task error', async () => {
    stubTaskQueue([{ id: 't8', status: 'failed', error: '模型额度不足' }])
    await expect(waitAiTask('t8')).rejects.toThrow(/t8.*失败.*模型额度不足/s)
  })

  it('stops when the caller aborts and cancels the running task', async () => {
    vi.useFakeTimers()
    const calls = stubTaskQueue([{ id: 't5', status: 'running' }])
    const controller = new AbortController()
    const failure = new Error('用户关闭了编辑器')
    const pending = track(waitAiTask('t5', { signal: controller.signal }))
    await vi.advanceTimersByTimeAsync(0)
    controller.abort(failure)
    const result = await pending
    expect(result.ok).toBe(false)
    if (!result.ok) expect((result.error as Error).message).toMatch(/用户关闭了编辑器/)
    expect(calls.some(call => call.url.includes('/api/drama/tools/cancel'))).toBe(true)
  })

  it('cancels exactly once when the user aborts mid-poll and stops polling', async () => {
    vi.useFakeTimers()
    const calls = stubTaskQueue([
      { id: 't7', status: 'running' },
      { id: 't7', status: 'done', result: { images: ['unused.png'] } },
    ])
    const controller = new AbortController()
    const seen: string[] = []
    const pending = track(waitAiTask('t7', {
      signal: controller.signal,
      onProgress: task => seen.push(task.status),
    }))
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    const result = await pending
    expect(result.ok).toBe(false)
    // 只观察到进行中的那一次轮询：中止后没有第二套轮询继续跑。
    expect(seen).toEqual(['running'])
    const cancels = calls.filter(call => call.method === 'POST')
    expect(cancels).toHaveLength(1)
    expect(cancels[0]?.url).toBe('/api/drama/tools/cancel')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls.filter(call => call.method === 'GET')).toHaveLength(1)
  })

  it('cancels before the first poll when the signal is already aborted', async () => {
    const calls = stubTaskQueue([{ id: 't6', status: 'running' }])
    const controller = new AbortController()
    controller.abort()
    await expect(waitAiTask('t6', { signal: controller.signal })).rejects.toThrow()
    expect(calls.every(call => call.method === 'POST')).toBe(true)
  })
})

describe('image editor AI task events', () => {
  /** 可手动投递事件的 EventSource 桩：记录构造地址与关闭状态。 */
  class StreamEventSource {
    static instances: StreamEventSource[] = []
    readyState = 0
    closed = false
    private readonly listeners = new Map<string, Array<(event: { data?: string; lastEventId?: string }) => void>>()

    constructor(readonly url: string) {
      StreamEventSource.instances.push(this)
    }

    addEventListener(type: string, listener: (event: { data?: string; lastEventId?: string }) => void): void {
      const list = this.listeners.get(type) ?? []
      list.push(listener)
      this.listeners.set(type, list)
    }

    close(): void {
      this.readyState = 2
      this.closed = true
    }

    emit(type: string, data: unknown, id?: string): void {
      const event = { data: JSON.stringify(data), ...(id === undefined ? {} : { lastEventId: id }) }
      for (const listener of this.listeners.get(type) ?? []) listener(event)
    }
  }

  beforeEach(() => {
    StreamEventSource.instances = []
  })
  afterEach(() => {
    StreamEventSource.instances = []
  })

  it('SSE 成功路径：进度来自事件，终态只补读一次结果，不启动轮询', async () => {
    vi.stubGlobal('EventSource', StreamEventSource)
    const calls = stubTaskQueue([{ id: 's1', status: 'done', result: { images: ['out.png'] } }])
    const labels: string[] = []
    const pending = track(waitAiTask('s1', {
      onProgress: task => labels.push(task.progress?.label ?? ''),
    }))
    const source = StreamEventSource.instances[0]
    expect(source?.url).toBe('/api/creation/v1/jobs/s1/events')
    source?.emit('job.progressed', { jobId: 's1', status: 'running', progress: '生成中' })
    source?.emit('job.succeeded', { jobId: 's1', status: 'succeeded', progress: '' })
    const result = await pending
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.status).toBe('done')
      expect(resultImages(result.value)[0]?.name).toBe('out.png')
    }
    // 事件带进度文本，终态那一次没有进度。
    expect(labels).toEqual(['生成中', ''])
    // 只有终态补读结果这一次 GET，没有任何轮询。
    expect(calls).toEqual([{ url: '/api/drama/tools/task?id=s1', method: 'GET' }])
    expect(source?.closed).toBe(true)
  })

  it('重复终态事件只完成一次，不重复补读', async () => {
    vi.stubGlobal('EventSource', StreamEventSource)
    const calls = stubTaskQueue([{ id: 's2', status: 'done', result: { images: ['a.png'] } }])
    const pending = track(waitAiTask('s2'))
    const source = StreamEventSource.instances[0]
    source?.emit('job.succeeded', { jobId: 's2', status: 'succeeded', progress: '' })
    source?.emit('job.succeeded', { jobId: 's2', status: 'succeeded', progress: '' })
    const result = await pending
    expect(result.ok).toBe(true)
    expect(calls).toHaveLength(1)
  })

  it('取消：中止订阅并只请求宿主取消一次', async () => {
    vi.stubGlobal('EventSource', StreamEventSource)
    const calls = stubTaskQueue([{ id: 's3', status: 'running' }])
    const controller = new AbortController()
    const pending = track(waitAiTask('s3', { signal: controller.signal }))
    const source = StreamEventSource.instances[0]
    source?.emit('job.progressed', { jobId: 's3', status: 'running', progress: '生成中' })
    controller.abort(new Error('用户关闭了编辑器'))
    const result = await pending
    expect(result.ok).toBe(false)
    if (!result.ok) expect((result.error as Error).message).toMatch(/用户关闭了编辑器/)
    expect(source?.closed).toBe(true)
    expect(calls).toEqual([{ url: '/api/drama/tools/cancel', method: 'POST' }])
  })

  it('EventSource 构造失败时降级为轮询并保留失败原因', async () => {
    vi.useFakeTimers()
    // oxlint-disable-next-line typescript/no-extraneous-class -- 桩类只需构造即抛错，没有其它成员
    vi.stubGlobal('EventSource', class {
      constructor() { throw new Error('blocked') }
    })
    const calls = stubTaskQueue([
      { id: 'f1', status: 'running', progress: { done: 0, total: 1, label: '准备中' } },
      { id: 'f1', status: 'failed', error: '模型额度不足' },
    ])
    const pending = track(waitAiTask('f1', { intervalMs: 1000 }))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1000)
    const result = await pending
    expect(result.ok).toBe(false)
    if (!result.ok) expect((result.error as Error).message).toMatch(/模型额度不足/)
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(calls).toHaveLength(2)
  })
})

describe('image editor AI task cancellation', () => {
  it('posts the task id and swallows host failures', async () => {
    const posts: Array<{ url: string; body: unknown }> = []
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      posts.push({ url: input, body: init?.body })
      return new Response(JSON.stringify({ error: '任务已结束' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      })
    })
    await expect(cancelAiTask('task-9')).resolves.toBeUndefined()
    expect(posts).toEqual([
      { url: '/api/drama/tools/cancel', body: JSON.stringify({ id: 'task-9' }) },
    ])
  })
})

describe('image editor AI model defaults', () => {
  const catalog: ImageModelCatalog = {
    image: [{ id: 'm-explicit', name: 'Explicit' }, { id: 'm-creation', name: 'Creation' }, { id: 'm-host', name: 'Host' }],
    defaults: { image: 'm-host' },
  }
  const listedOnly: ImageModelCatalog = {
    image: [{ id: 'm-explicit', name: 'Explicit' }, { id: 'm-creation', name: 'Creation' }, { id: 'm-host', name: 'Host' }],
  }

  it('prefers the explicit pick over both defaults', () => {
    expect(resolveImageModel('m-explicit', catalog, { creation: 'm-creation', host: 'm-host' })).toBe('m-explicit')
  })

  it('falls back to the creation default when the picker is auto', () => {
    expect(resolveImageModel('', catalog, { creation: 'm-creation', host: 'm-host' })).toBe('m-creation')
  })

  it('falls back to the catalog default but never to the first catalog entry', () => {
    expect(resolveImageModel('', catalog, { creation: '', host: 'm-host' })).toBe('m-host')
    expect(resolveImageModel('', catalog, NO_MODEL_DEFAULTS)).toBe('m-host')
    // 目录里有模型但没有显式默认：返回空，由面板提示去「设置 → 模型」。
    expect(resolveImageModel('', listedOnly, NO_MODEL_DEFAULTS)).toBe('')
  })

  it('skips a stale default and resolves nothing rather than the first entry', () => {
    expect(resolveImageModel('', catalog, { creation: 'retired-model', host: 'm-host' })).toBe('m-host')
    expect(resolveImageModel('retired-pick', listedOnly, NO_MODEL_DEFAULTS)).toBe('')
  })

  it('keeps the explicit pick when the catalog failed to load', () => {
    expect(resolveImageModel('m-explicit', null, NO_MODEL_DEFAULTS)).toBe('m-explicit')
    expect(resolveImageModel('', null, NO_MODEL_DEFAULTS)).toBe('')
  })

  it('reads creation and host defaults from the state endpoint', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({
      settings: { imageModel: ' creation-model ' },
      modelDefaults: { image: { model: 'host-model' } },
    }))
    expect(await fetchImageModelDefaults()).toEqual({ creation: 'creation-model', host: 'host-model' })
  })

  it('reads empty defaults when the state endpoint is unavailable', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({ error: '仅宿主所有者可访问「创作」' }, 403))
    expect(await fetchImageModelDefaults()).toEqual(NO_MODEL_DEFAULTS)
  })

  it('reads empty defaults when the state payload has no model fields', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({ settings: {}, modelDefaults: {} }))
    expect(await fetchImageModelDefaults()).toEqual({ creation: '', host: '' })
  })
})
