import { describe, expect, it } from 'vitest'
import { AcceptanceLoop } from '../src/session/loop.js'
import type { TaskEvent } from '../src/session/platform.js'
import type { TaskExecutor } from '../src/executor/types.js'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function fakePlatform(tasks: unknown[], events: TaskEvent[]): {
  nextTask: () => Promise<unknown | null>
  report: (event: TaskEvent) => Promise<void>
} {
  const queue = [...tasks]
  return {
    nextTask: async () => queue.shift() ?? null,
    report: async (event) => { events.push(event) },
  }
}

const executor: TaskExecutor = {
  kind: 'llm',
  run: async () => ({ ok: true, output: 'done', usage: { elapsedMs: 7, promptTokens: 3, completionTokens: 2 } }),
}

describe('接单执行循环', () => {
  it('拉到任务后上报 started 与 finished，并带用量证据', async () => {
    const events: TaskEvent[] = []
    const platform = fakePlatform([{ id: 't1', kind: 'llm', payload: { prompt: 'hi' } }], events)
    const loop = new AcceptanceLoop({
      deviceId: () => 'd1',
      platform: () => platform,
      executorFor: (kind) => (kind === 'llm' ? executor : undefined),
      maxConcurrency: () => 1,
      pollMs: 5,
    })
    loop.start()
    await wait(80)
    await loop.stop()
    expect(events.map((event) => event.phase)).toEqual(['started', 'finished'])
    expect(events[1]?.detail?.usage).toMatchObject({ promptTokens: 3, completionTokens: 2 })
  })

  it('不支持的任务类别上报 failed 且不执行', async () => {
    const events: TaskEvent[] = []
    const platform = fakePlatform([{ id: 't2', kind: 'comfyui-image', payload: {} }], events)
    const loop = new AcceptanceLoop({
      deviceId: () => 'd1',
      platform: () => platform,
      executorFor: () => undefined,
      maxConcurrency: () => 1,
      pollMs: 5,
    })
    loop.start()
    await wait(60)
    await loop.stop()
    expect(events.map((event) => event.phase)).toEqual(['failed'])
  })

  it('停止后不再轮询', async () => {
    const events: TaskEvent[] = []
    const platform = fakePlatform(Array.from({ length: 10 }, (_, index) => ({ id: `t${index}`, kind: 'llm', payload: {} })), events)
    const loop = new AcceptanceLoop({
      deviceId: () => 'd1',
      platform: () => platform,
      executorFor: () => executor,
      maxConcurrency: () => 1,
      pollMs: 5,
    })
    loop.start()
    await wait(60)
    await loop.stop()
    const count = events.length
    await wait(40)
    expect(events.length).toBe(count)
    expect(loop.active).toBe(false)
  })
})
