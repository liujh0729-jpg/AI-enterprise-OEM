// @vitest-environment jsdom
/**
 * 面板任务状态机的行为回归：core.js 的 DP.submitTool / DP.pollToolTask / DP.pollTask
 * 是所有节点唯一的提交与轮询入口。
 *
 * 覆盖：终态停止、外部 stop() 后不再请求、网络抖动慢重试、不可重试错误立即收尾、
 * 提交与取消的请求形状。节点自身的界面状态（进度、失败原因）由各节点回调负责，
 * 这里只验证状态机不再重复定时器、也不会在终态后继续打请求。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')

type Api = (path: string, body?: unknown) => Promise<unknown>

interface TaskLike {
  id: string
  status: string
}

interface PanelRuntime {
  api: Api
  state: Record<string, unknown>
  pollTask(options: Record<string, unknown>): { stop(): void }
  pollToolTask(id: string, handlers: Record<string, unknown>): { stop(): void }
  pollJob(id: string, handlers: Record<string, unknown>): { stop(): void }
  submitTool(kind: string, input: Record<string, unknown>, projectId: string): Promise<unknown>
  cancelTool(id: string): Promise<unknown>
  toolTaskActive(task: TaskLike): boolean
  toolTaskTerminal(task: TaskLike): boolean
  jobActive(job: TaskLike): boolean
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  addEventListener(): void
  parent: { postMessage(): void }
  location: Location
}

function boot(): PanelRuntime {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  const runtimeWindow: PanelWindow = {
    addEventListener() {},
    parent: { postMessage() {} },
    location: window.location,
  }
  runInNewContext(readFileSync(resolve(panelDir, 'core.js'), 'utf8'), {
    window: runtimeWindow,
    document,
    location: window.location,
    setTimeout,
    clearTimeout,
    Promise,
    console,
  })
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel core did not install window.DramaPanel')
  return dp
}

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

describe('面板任务状态机', () => {
  it('工具任务轮询到终态即停，onDone 只回调一次', async () => {
    const dp = boot()
    let polls = 0
    dp.api = vi.fn(async () => {
      polls += 1
      return { task: { id: 't1', status: polls < 3 ? 'running' : 'done' } }
    })
    const seen: string[] = []
    const done: string[] = []
    dp.pollToolTask('t1', {
      interval: 5,
      delay: 0,
      onTask: (task: TaskLike) => seen.push(task.status),
      onDone: (task: TaskLike) => done.push(task.status),
    })
    await wait(60)
    expect(seen).toEqual(['running', 'running', 'done'])
    expect(done).toEqual(['done'])
    const settled = (dp.api as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    await wait(40)
    expect((dp.api as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(settled)
  })

  it('外部 stop() 后不再发请求（换任务 / 切项目）', async () => {
    const dp = boot()
    let polls = 0
    dp.api = vi.fn(async () => {
      polls += 1
      return { task: { id: 't2', status: 'running' } }
    })
    const poller = dp.pollToolTask('t2', { interval: 5, delay: 0 })
    await wait(20)
    poller.stop()
    const stoppedAt = polls
    await wait(40)
    expect(polls).toBe(stoppedAt)
  })

  it('网络抖动慢重试，任务仍能跑到终态', async () => {
    const dp = boot()
    let calls = 0
    dp.api = vi.fn(async () => {
      calls += 1
      if (calls <= 2) throw new Error('ECONNRESET')
      return { task: { id: 't3', status: 'failed' } }
    })
    const errors: string[] = []
    const done: string[] = []
    dp.pollToolTask('t3', {
      interval: 5,
      slowInterval: 5,
      delay: 0,
      onError: (error: Error) => errors.push(error.message),
      onDone: (task: TaskLike) => done.push(task.status),
    })
    await wait(80)
    expect(errors).toEqual(['ECONNRESET', 'ECONNRESET'])
    expect(done).toEqual(['failed'])
  })

  it('不可重试的错误立即收尾，只报一次', async () => {
    const dp = boot()
    let calls = 0
    dp.api = vi.fn(async () => {
      calls += 1
      throw new Error('HTTP 500')
    })
    const errors: string[] = []
    dp.pollToolTask('t4', {
      interval: 5,
      delay: 0,
      retryOnError: false,
      onError: (error: Error) => errors.push(error.message),
    })
    await wait(60)
    expect(errors).toEqual(['HTTP 500'])
    expect(calls).toBe(1)
  })

  it('提交 / 取消走同一个出口，请求形状不变', async () => {
    const dp = boot()
    const calls: Array<{ path: string; body: unknown }> = []
    dp.api = vi.fn(async (path: string, body?: unknown) => {
      calls.push({ path, body })
      return { task: { id: 't5', status: 'queued' } }
    })
    await dp.submitTool('image-generate', { prompt: '海边日落' }, 'p1')
    await dp.cancelTool('t5')
    expect(calls).toEqual([
      { path: '/tools/submit', body: { projectId: 'p1', kind: 'image-generate', input: { prompt: '海边日落' } } },
      { path: '/tools/cancel', body: { id: 't5' } },
    ])
  })

  it('工具任务与作业的状态判定只有一份', () => {
    const dp = boot()
    expect(dp.toolTaskActive({ id: 't', status: 'queued' })).toBe(true)
    expect(dp.toolTaskActive({ id: 't', status: 'running' })).toBe(true)
    expect(dp.toolTaskActive({ id: 't', status: 'done' })).toBe(false)
    expect(dp.toolTaskTerminal({ id: 't', status: 'cancelled' })).toBe(true)
    expect(dp.jobActive({ id: 'j', status: 'stopping' })).toBe(true)
    expect(dp.jobActive({ id: 'j', status: 'failed' })).toBe(false)
  })
})
