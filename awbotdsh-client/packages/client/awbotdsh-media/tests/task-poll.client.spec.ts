import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POLL_INTERVAL_MS, pollTask, subscribeJobEvents } from '../src/client/tasks.ts'

/** 默认间隔与工具页任务列表共享 2s。 */
describe('pollTask', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('立即拉取一次，此后按 2 秒间隔轮询，终态停止', async () => {
    expect(POLL_INTERVAL_MS).toBe(2000)
    let calls = 0
    const snapshots: Array<{ done: number }> = []
    const fetchSnapshot = vi.fn(async () => ({ done: (calls += 1) }))
    const stop = pollTask({
      fetch: fetchSnapshot,
      isTerminal: data => data.done >= 3,
      onData: data => snapshots.push(data),
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchSnapshot).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(fetchSnapshot).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2000)
    expect(fetchSnapshot).toHaveBeenCalledTimes(3)
    expect(snapshots.map(snapshot => snapshot.done)).toEqual([1, 2, 3])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchSnapshot).toHaveBeenCalledTimes(3)
    stop()
  })

  it('失败时回调错误并继续轮询', async () => {
    const errors: unknown[] = []
    let calls = 0
    const onData = vi.fn()
    const fetchSnapshot = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new Error('断线')
      return { done: calls }
    })
    const stop = pollTask({ fetch: fetchSnapshot, onData, onError: error => errors.push(error) })
    await vi.advanceTimersByTimeAsync(0)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(Error)
    expect(onData).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(fetchSnapshot).toHaveBeenCalledTimes(2)
    expect(onData).toHaveBeenCalledWith({ done: 2 })
    stop()
  })

  it('到达超时时间后停止', async () => {
    const fetchSnapshot = vi.fn(async () => ({ done: 1 }))
    const stop = pollTask({ fetch: fetchSnapshot, onData: () => undefined, timeoutMs: 5000 })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchSnapshot).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4000)
    expect(fetchSnapshot).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchSnapshot).toHaveBeenCalledTimes(3)
    stop()
  })

  it('外部取消信号停止轮询', async () => {
    const controller = new AbortController()
    const fetchSnapshot = vi.fn(async () => ({ done: 1 }))
    const stop = pollTask({ fetch: fetchSnapshot, onData: () => undefined, signal: controller.signal })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchSnapshot).toHaveBeenCalledTimes(1)
    controller.abort()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchSnapshot).toHaveBeenCalledTimes(1)
    stop()
  })

  it('启动前已取消的信号不会发起请求', () => {
    const controller = new AbortController()
    controller.abort()
    const fetchSnapshot = vi.fn(async () => ({ done: 1 }))
    pollTask({ fetch: fetchSnapshot, onData: () => undefined, signal: controller.signal })
    expect(fetchSnapshot).not.toHaveBeenCalled()
  })

  it('停止时中止在途请求且不再回调（卸载清理）', async () => {
    const onData = vi.fn()
    const onError = vi.fn()
    let received: AbortSignal | undefined
    const fetchSnapshot = vi.fn((signal: AbortSignal) => new Promise<never>((_, reject) => {
      received = signal
      signal.addEventListener('abort', () =>{  reject(new DOMException('Aborted', 'AbortError')) })
    }))
    const stop = pollTask({ fetch: fetchSnapshot, onData, onError })
    await vi.advanceTimersByTimeAsync(0)
    expect(received?.aborted).toBe(false)
    stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(received?.aborted).toBe(true)
    expect(onData).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })
})

/** 可手动推进的 EventSource 桩：记录构造地址、可注入载荷/事件 id 或错误。 */
class FakeEventSource {
  static instances: FakeEventSource[] = []
  readyState = 0
  closed = false
  private readonly listeners = new Map<string, Array<(event: { data?: string; lastEventId?: string }) => void>>()

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this)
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

  emit(type: string, data?: unknown, id?: string): void {
    const event = data === undefined ? {} : { data: JSON.stringify(data), ...(id === undefined ? {} : { lastEventId: id }) }
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  /** 原样投递一段 data，用于构造坏帧。 */
  emitRaw(type: string, data: string, id?: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(id === undefined ? { data } : { data, lastEventId: id })
    }
  }
}

/**
 * 传输选择：SSE 优先，失败/不支持降级到轮询；终态在两条路径上只回调一次。
 */
describe('subscribeJobEvents', () => {
  beforeEach(() => {
    FakeEventSource.instances = []
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    FakeEventSource.instances = []
  })

  it('浏览器没有 EventSource 时降级轮询，终态只回调一次', async () => {
    vi.useFakeTimers()
    const snapshots = [
      { jobId: 'job_1', status: 'running' as const, progress: '1/2' },
      { jobId: 'job_1', status: 'succeeded' as const, progress: '' },
    ]
    let index = 0
    const fetchSnapshot = vi.fn(async () => snapshots[Math.min(index++, snapshots.length - 1)]!)
    const onUpdate = vi.fn()
    const onTerminal = vi.fn()
    const onFallback = vi.fn()
    subscribeJobEvents('job_1', { poll: fetchSnapshot, pollIntervalMs: 10, onUpdate, onTerminal, onFallback })
    expect(onFallback).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchSnapshot).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'running' }))
    await vi.advanceTimersByTimeAsync(10)
    expect(onTerminal).toHaveBeenCalledTimes(1)
    expect(onTerminal).toHaveBeenCalledWith(expect.objectContaining({ status: 'succeeded' }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchSnapshot).toHaveBeenCalledTimes(2)
    expect(onTerminal).toHaveBeenCalledTimes(1)
  })

  it('SSE 打开前失败时降级轮询，终态只回调一次', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', FakeEventSource)
    const fetchSnapshot = vi.fn(async () => ({ jobId: 'job_1', status: 'failed' as const, progress: '' }))
    const onTerminal = vi.fn()
    const onFallback = vi.fn()
    subscribeJobEvents('job_1', { poll: fetchSnapshot, onTerminal, onFallback })
    const source = FakeEventSource.instances[0]
    expect(source?.url).toBe('/api/creation/v1/jobs/job_1/events')
    source?.emit('error')
    expect(onFallback).toHaveBeenCalledTimes(1)
    expect(source?.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(onTerminal).toHaveBeenCalledTimes(1)
    expect(onTerminal).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }))
  })

  it('EventSource 构造抛错时同样降级轮询', async () => {
    vi.useFakeTimers()
    // oxlint-disable-next-line typescript/no-extraneous-class -- 桩类只需构造即抛错，没有其它成员
    vi.stubGlobal('EventSource', class {
      constructor() { throw new Error('blocked') }
    })
    const fetchSnapshot = vi.fn(async () => ({ jobId: 'job_1', status: 'cancelled' as const, progress: '' }))
    const onTerminal = vi.fn()
    subscribeJobEvents('job_1', { poll: fetchSnapshot, onTerminal })
    await vi.advanceTimersByTimeAsync(0)
    expect(onTerminal).toHaveBeenCalledTimes(1)
    expect(onTerminal).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }))
  })

  it('SSE 重复终态事件只回调一次，且不再启动轮询', () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    const poll = vi.fn()
    const onUpdate = vi.fn()
    const onTerminal = vi.fn()
    const onError = vi.fn()
    subscribeJobEvents('job_1', { poll, onUpdate, onTerminal, onError })
    const source = FakeEventSource.instances[0]
    source?.emit('job.progressed', { jobId: 'job_1', status: 'running', progress: '1/2' })
    source?.emit('job.succeeded', { jobId: 'job_1', status: 'succeeded', progress: '' })
    source?.emit('job.succeeded', { jobId: 'job_1', status: 'succeeded', progress: '' })
    expect(onUpdate).toHaveBeenCalledTimes(2)
    expect(onTerminal).toHaveBeenCalledTimes(1)
    expect(source?.closed).toBe(true)
    expect(poll).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  it('订阅契约事件名（queued/started/progressed 与终态）', () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    const onUpdate = vi.fn()
    subscribeJobEvents('job_1', { onUpdate })
    const source = FakeEventSource.instances[0]
    source?.emit('job.queued', { jobId: 'job_1', status: 'queued', progress: '' })
    source?.emit('job.started', { jobId: 'job_1', status: 'running', progress: '0/2' })
    source?.emit('job.progressed', { jobId: 'job_1', status: 'running', progress: '1/2' })
    expect(onUpdate.mock.calls.map(call => (call[0] as { status: string }).status)).toEqual([
      'queued',
      'running',
      'running',
    ])
  })

  it('携带 lastEventId 时通过 query 回传续传点', () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    subscribeJobEvents('job_1', { lastEventId: '7' })
    expect(FakeEventSource.instances[0]?.url).toBe('/api/creation/v1/jobs/job_1/events?lastEventId=7')
  })

  it('重连重放的旧 id 不重复回调，终态仍只一次', () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    const onUpdate = vi.fn()
    const onTerminal = vi.fn()
    subscribeJobEvents('job_1', { onUpdate, onTerminal })
    const source = FakeEventSource.instances[0]
    source?.emit('job.progressed', { jobId: 'job_1', status: 'running', progress: '1/2' }, '3')
    // 重放已交付过的更早事件：直接丢弃。
    source?.emit('job.progressed', { jobId: 'job_1', status: 'running', progress: '0/2' }, '2')
    expect(onUpdate).toHaveBeenCalledTimes(1)
    source?.emit('job.succeeded', { jobId: 'job_1', status: 'succeeded', progress: '' }, '4')
    source?.emit('job.succeeded', { jobId: 'job_1', status: 'succeeded', progress: '' }, '4')
    expect(onTerminal).toHaveBeenCalledTimes(1)
    expect(source?.closed).toBe(true)
  })

  it('坏帧只报错并继续，后续合法帧照常回调', () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    const onUpdate = vi.fn()
    const onError = vi.fn()
    subscribeJobEvents('job_1', { onUpdate, onError })
    const source = FakeEventSource.instances[0]
    source?.emitRaw('job.progressed', 'not-json')
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onUpdate).not.toHaveBeenCalled()
    // 形状不对（未知状态）不算错误，也不回调。
    source?.emit('job.progressed', { jobId: 'job_1', status: 'unknown' })
    expect(onUpdate).not.toHaveBeenCalled()
    source?.emit('job.progressed', { jobId: 'job_1', status: 'running', progress: '2/2' })
    expect(onUpdate).toHaveBeenCalledWith({ jobId: 'job_1', status: 'running', progress: '2/2' })
  })

  it('省略 poll 时用 GET /jobs/{id} 兜底', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ data: { jobId: 'job_1', status: 'succeeded', progress: '' } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchMock)
    const onTerminal = vi.fn()
    subscribeJobEvents('job_1', { onTerminal })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledWith('/api/creation/v1/jobs/job_1', expect.objectContaining({ method: 'GET' }))
    expect(onTerminal).toHaveBeenCalledTimes(1)
    expect(onTerminal).toHaveBeenCalledWith(expect.objectContaining({ status: 'succeeded' }))
  })

  it('停止函数关闭流后不再回调', () => {
    vi.stubGlobal('EventSource', FakeEventSource)
    const onUpdate = vi.fn()
    const onTerminal = vi.fn()
    const stop = subscribeJobEvents('job_1', { onUpdate, onTerminal })
    const source = FakeEventSource.instances[0]
    stop()
    stop()
    expect(source?.closed).toBe(true)
    source?.emit('job.progressed', { jobId: 'job_1', status: 'running', progress: '' })
    expect(onUpdate).not.toHaveBeenCalled()
    expect(onTerminal).not.toHaveBeenCalled()
  })
})
