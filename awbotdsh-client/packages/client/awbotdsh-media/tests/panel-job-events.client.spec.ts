// @vitest-environment jsdom
/**
 * 面板生成作业的传输选择：`DP.pollJob` 优先订阅
 * `/api/creation/v1/jobs/{id}/events`（SSE），浏览器不支持、打开前失败（404）或
 * 连接彻底断开时降级为原有 `/status` 轮询。
 *
 * 覆盖：SSE 成功与终态单次、无 EventSource / 构造抛错 / 404 / 断连的降级、
 * 停止后的清理与不回弹、坏帧丢弃。工具任务仍走 `DP.pollToolTask`，不在本文件范围。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')

type Api = (path: string, body?: unknown) => Promise<unknown>

interface JobLike {
  id: string
  status: string
  progress?: string
  detail?: string
}

interface Poller {
  stop(): void
}

interface PanelRuntime {
  api: Api
  pollJob(id: string, handlers: Record<string, unknown>): Poller
  jobFromEvent(id: string, frame: unknown): JobLike | null
  jobActive(job: JobLike): boolean
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  EventSource?: unknown
  addEventListener(): void
  parent: { postMessage(): void }
  location: Location
}

/** 可手动推进的 EventSource 桩：记录构造地址，按事件名投递载荷。 */
class FakeEventSource {
  static instances: FakeEventSource[] = []
  readyState = 0
  closed = false
  private readonly listeners = new Map<string, Array<(event: { data?: string }) => void>>()

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this)
  }

  addEventListener(type: string, listener: (event: { data?: string }) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  close(): void {
    this.readyState = 2
    this.closed = true
  }

  emit(type: string, data?: unknown): void {
    const event = data === undefined ? {} : { data: JSON.stringify(data) }
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  emitRaw(type: string, data: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data })
  }
}

function boot(options: { eventSource?: unknown } = {}): PanelRuntime {
  FakeEventSource.instances = []
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  const runtimeWindow: PanelWindow = {
    addEventListener() {},
    parent: { postMessage() {} },
    location: window.location,
    ...(options.eventSource === undefined ? {} : { EventSource: options.eventSource }),
  }
  runInNewContext(readFileSync(resolve(panelDir, 'core.js'), 'utf8'), {
    window: runtimeWindow,
    document,
    location: window.location,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    console,
  })
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel core did not install window.DramaPanel')
  return dp
}

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

describe('面板作业事件流（SSE 优先，轮询降级）', () => {
  beforeEach(() => {
    FakeEventSource.instances = []
  })

  it('SSE 成功：订阅事件流、推进进度、终态只回调一次且不启动轮询', async () => {
    const dp = boot({ eventSource: FakeEventSource })
    const api = vi.fn(async () => ({ job: { id: 'job_1', status: 'running' } }))
    dp.api = api
    const seen: string[] = []
    const done: JobLike[] = []
    dp.pollJob('job_1', {
      onTask: (job: JobLike) => seen.push(job.status),
      onDone: (job: JobLike) => done.push(job),
    })
    const source = FakeEventSource.instances[0]
    expect(source?.url).toBe('/api/creation/v1/jobs/job_1/events')

    source?.emit('job.started', { jobId: 'job_1', status: 'running', progress: '1/2' })
    source?.emit('job.progressed', { jobId: 'job_1', status: 'running', progress: '2/2' })
    source?.emit('job.succeeded', { jobId: 'job_1', status: 'succeeded', progress: '' })
    source?.emit('job.succeeded', { jobId: 'job_1', status: 'succeeded', progress: '' })

    expect(seen).toEqual(['running', 'running', 'succeeded'])
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ id: 'job_1', status: 'succeeded' })
    expect(source?.closed).toBe(true)
    await wait(20)
    expect(done).toHaveLength(1)
    expect(api).not.toHaveBeenCalled()
  })

  it('SSE 失败帧的错误摘要映射为 detail，供节点显示失败原因', () => {
    const dp = boot({ eventSource: FakeEventSource })
    const done: JobLike[] = []
    dp.pollJob('job_2', { onDone: (job: JobLike) => done.push(job) })
    FakeEventSource.instances[0]?.emit('job.failed', {
      jobId: 'job_2',
      status: 'failed',
      progress: '',
      error: { code: 'JOB_FAILED', message: '模型超时', retryable: false },
    })
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ status: 'failed', detail: '模型超时' })
  })

  it('浏览器没有 EventSource 时降级轮询，终态只回调一次', async () => {
    const dp = boot()
    let calls = 0
    const api = vi.fn(async (_path: string) => {
      calls += 1
      return { job: { id: 'job_3', status: calls < 2 ? 'running' : 'completed' } }
    })
    dp.api = api
    const done: JobLike[] = []
    dp.pollJob('job_3', { delay: 0, interval: 5, onDone: (job: JobLike) => done.push(job) })
    await wait(50)
    expect(api).toHaveBeenCalled()
    expect(api.mock.calls[0]?.[0]).toBe('/status?jobId=job_3')
    expect(done).toHaveLength(1)
    await wait(30)
    expect(done).toHaveLength(1)
  })

  it('EventSource 构造抛错时同样降级轮询', async () => {
    const dp = boot({
      // oxlint-disable-next-line typescript/no-extraneous-class -- 桩类只需构造即抛错，没有其它成员
      eventSource: class {
        constructor() {
          throw new Error('blocked')
        }
      },
    })
    const api = vi.fn(async () => ({ job: { id: 'job_4', status: 'completed' } }))
    dp.api = api
    const done: JobLike[] = []
    dp.pollJob('job_4', { delay: 0, interval: 5, onDone: (job: JobLike) => done.push(job) })
    await wait(40)
    expect(api).toHaveBeenCalled()
    expect(done).toHaveLength(1)
  })

  it('打开前失败（404）降级轮询，且不重复弹错', async () => {
    const dp = boot({ eventSource: FakeEventSource })
    const api = vi.fn(async () => ({ job: { id: 'job_5', status: 'completed' } }))
    dp.api = api
    const onError = vi.fn()
    const done: JobLike[] = []
    dp.pollJob('job_5', { delay: 0, interval: 5, onError, onDone: (job: JobLike) => done.push(job) })
    const source = FakeEventSource.instances[0]
    source?.emit('error')
    expect(source?.closed).toBe(true)
    await wait(40)
    expect(api).toHaveBeenCalled()
    expect(done).toHaveLength(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('已打开的流彻底断开后降级轮询，断连本身不弹错', async () => {
    const dp = boot({ eventSource: FakeEventSource })
    let calls = 0
    const api = vi.fn(async () => {
      calls += 1
      return { job: { id: 'job_6', status: calls < 2 ? 'running' : 'failed' } }
    })
    dp.api = api
    const onError = vi.fn()
    const done: JobLike[] = []
    dp.pollJob('job_6', { delay: 0, interval: 5, onError, onDone: (job: JobLike) => done.push(job) })
    const source = FakeEventSource.instances[0]
    source?.emit('job.started', { jobId: 'job_6', status: 'running', progress: '' })
    // 断开前不让降级：EventSource 自己会重连。
    source?.emit('error')
    expect(api).not.toHaveBeenCalled()
    source!.readyState = 2
    source?.emit('error')
    await wait(50)
    expect(api).toHaveBeenCalled()
    expect(done).toHaveLength(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('停止后关闭连接、不再回调，也不启动轮询（断连清理）', async () => {
    const dp = boot({ eventSource: FakeEventSource })
    const api = vi.fn(async () => ({ job: { id: 'job_7', status: 'completed' } }))
    dp.api = api
    const onTask = vi.fn()
    const onDone = vi.fn()
    const poller = dp.pollJob('job_7', { onTask, onDone })
    const source = FakeEventSource.instances[0]
    source?.emit('job.started', { jobId: 'job_7', status: 'running', progress: '' })
    expect(onTask).toHaveBeenCalledTimes(1)
    poller.stop()
    poller.stop()
    expect(source?.closed).toBe(true)
    source?.emit('job.succeeded', { jobId: 'job_7', status: 'succeeded', progress: '' })
    expect(onTask).toHaveBeenCalledTimes(1)
    expect(onDone).not.toHaveBeenCalled()
    await wait(20)
    expect(api).not.toHaveBeenCalled()
  })

  it('坏帧只丢弃，后续合法帧照常回调', () => {
    const dp = boot({ eventSource: FakeEventSource })
    const onTask = vi.fn()
    const onDone = vi.fn()
    dp.pollJob('job_8', { onTask, onDone })
    const source = FakeEventSource.instances[0]
    source?.emitRaw('job.progressed', 'not-json')
    // 未知状态不算合法帧。
    source?.emit('job.progressed', { jobId: 'job_8', status: 'unknown' })
    expect(onTask).not.toHaveBeenCalled()
    source?.emit('job.progressed', { jobId: 'job_8', status: 'running', progress: '2/2' })
    expect(onTask).toHaveBeenCalledWith(expect.objectContaining({ status: 'running', progress: '2/2' }))
    source?.emit('job.succeeded', { jobId: 'job_8', status: 'succeeded', progress: '' })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('queued 也视为运行中，事件载荷按 /status 字段形状补齐', () => {
    const dp = boot()
    expect(dp.jobActive({ id: 'j', status: 'queued' })).toBe(true)
    expect(dp.jobFromEvent('job_9', { status: 'running', progress: '1/2' })).toEqual({
      id: 'job_9',
      status: 'running',
      progress: '1/2',
      detail: '',
    })
    expect(dp.jobFromEvent('job_9', { status: 'nope' })).toBeNull()
  })
})
