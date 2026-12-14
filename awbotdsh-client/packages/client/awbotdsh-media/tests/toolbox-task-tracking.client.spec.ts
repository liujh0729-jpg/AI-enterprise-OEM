import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trackToolTasks } from '../src/client/api/tools.ts'
import type { ToolTask } from '../src/client/api/dto.ts'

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

function task(id: string, status: ToolTask['status'], extra: Partial<ToolTask> = {}): ToolTask {
  return {
    id,
    projectId: 'p1',
    kind: 'image-generate',
    taskType: 'image',
    status,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
    input: {},
    progress: { done: 0, total: 1, label: '准备中' },
    log: [],
    ...extra,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/**
 * 宿主桩：`/tools/tasks` 返回当前列表，`/tools/task` 返回单条任务。
 * 记录每次请求地址，便于断言走的是事件流还是列表轮询。
 */
function stubServer(rows: () => ToolTask[]): string[] {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: string) => {
    calls.push(input)
    if (input.startsWith('/api/drama/tools/tasks')) return json({ tasks: rows() })
    const id = new URLSearchParams(input.split('?')[1] ?? '').get('id') ?? ''
    const row = rows().find(entry => entry.id === id)
    return row === undefined ? json({ error: `工具任务 ${id} 不存在` }, 404) : json(row)
  })
  return calls
}

const listCalls = (calls: readonly string[]): string[] => calls.filter(url => url.startsWith('/api/drama/tools/tasks'))
const singleCalls = (calls: readonly string[]): string[] => calls.filter(url => url.startsWith('/api/drama/tools/task?'))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  StreamEventSource.instances = []
})

describe('toolbox task tracking', () => {
  beforeEach(() => {
    StreamEventSource.instances = []
  })

  it('SSE 成功路径：事件更新行，终态只处理一次并补读一次列表', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', StreamEventSource)
    let server = [task('a', 'running'), task('b', 'queued')]
    const calls = stubServer(() => server)
    const snapshots: ToolTask[][] = []
    const tracking = trackToolTasks('p1', { onTasks: next => snapshots.push([...next]) })
    await vi.advanceTimersByTimeAsync(0)

    // 只订阅进行中的任务，一条任务一条流。
    expect(StreamEventSource.instances.map(stream => stream.url)).toEqual([
      '/api/creation/v1/jobs/a/events',
      '/api/creation/v1/jobs/b/events',
    ])
    expect(snapshots.at(-1)?.map(row => row.status)).toEqual(['running', 'queued'])
    expect(singleCalls(calls)).toHaveLength(0)

    const source = StreamEventSource.instances[0]!
    source.emit('job.progressed', { jobId: 'a', status: 'running', progress: '生成中' })
    expect(snapshots.at(-1)?.[0]?.progress.label).toBe('生成中')

    server = [
      task('a', 'done', { result: { images: ['out.png'] }, progress: { done: 1, total: 1, label: '完成' } }),
      task('b', 'queued'),
    ]
    source.emit('job.succeeded', { jobId: 'a', status: 'succeeded', progress: '' })
    source.emit('job.succeeded', { jobId: 'a', status: 'succeeded', progress: '' })
    await vi.advanceTimersByTimeAsync(0)

    expect(source.closed).toBe(true)
    expect(snapshots.at(-1)?.[0]?.status).toBe('done')
    expect(snapshots.at(-1)?.[0]?.result).toEqual({ images: ['out.png'] })
    // 初次列表 + 终态补读一次；重复终态不再补读。
    expect(listCalls(calls)).toHaveLength(2)
    expect(singleCalls(calls)).toHaveLength(0)
    tracking.stop()
  })

  it('没有 EventSource 时降级为单条列表轮询，不逐任务读取', async () => {
    vi.useFakeTimers()
    let server = [task('a', 'running')]
    const calls = stubServer(() => server)
    const snapshots: ToolTask[][] = []
    const tracking = trackToolTasks('p1', { onTasks: next => snapshots.push([...next]) })
    expect(StreamEventSource.instances).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshots.at(-1)?.map(row => row.status)).toEqual(['running'])

    server = [task('a', 'done', { result: { images: ['x.png'] } })]
    await vi.advanceTimersByTimeAsync(2000)
    expect(snapshots.at(-1)?.[0]?.status).toBe('done')
    expect(snapshots.at(-1)?.[0]?.result).toEqual({ images: ['x.png'] })
    expect(listCalls(calls)).toHaveLength(2)
    expect(singleCalls(calls)).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(2000)
    expect(listCalls(calls)).toHaveLength(3)
    tracking.stop()
  })

  it('外部取消停止列表轮询且不再请求', async () => {
    vi.useFakeTimers()
    const calls = stubServer(() => [task('a', 'running')])
    const controller = new AbortController()
    const tracking = trackToolTasks('p1', { onTasks: () => undefined, signal: controller.signal })
    await vi.advanceTimersByTimeAsync(0)
    const before = calls.length
    controller.abort()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(calls).toHaveLength(before)
    tracking.stop()
  })

  it('停止句柄关闭事件流，重复调用无副作用', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', StreamEventSource)
    const calls = stubServer(() => [task('a', 'running')])
    const tracking = trackToolTasks('p1', { onTasks: () => undefined })
    await vi.advanceTimersByTimeAsync(0)
    const source = StreamEventSource.instances[0]
    expect(source?.closed).toBe(false)
    const before = calls.length
    tracking.stop()
    tracking.stop()
    expect(source?.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(calls).toHaveLength(before)
  })
})
