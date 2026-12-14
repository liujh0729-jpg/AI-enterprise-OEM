import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { JobHandle, JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import { ToolTaskManager } from '../src/toolbox/tasks.js'
import type { JobStarter } from '../src/jobs-adapters.js'

const directories: string[] = []

/** Job registry stub: records each spec and runs it synchronously like the real registry would. */
function registry(): {
  jobs: JobStarter
  specs: JobSpec[]
  kills: Array<{ id: string; reason?: string }>
  hooks: Map<string, ReturnType<JobSpec['run']>>
} {
  const specs: JobSpec[] = []
  const kills: Array<{ id: string; reason?: string }> = []
  const hooks = new Map<string, ReturnType<JobSpec['run']>>()
  const jobs: JobStarter = {
    start(spec: JobSpec): JobId {
      specs.push(spec)
      const id = `drama-${specs.length}` as JobId
      const handle: JobHandle = { id, append: () => undefined, updateProgress: () => undefined }
      hooks.set(id, spec.run(handle))
      return id
    },
    list: () => [],
    get: () => { throw new Error('not used') },
    kill(id, _caller, reason) {
      const hook = hooks.get(id)
      if (hook === undefined) return 'already-finished'
      kills.push({ id, ...(reason === undefined ? {} : { reason }) })
      hook.cancel(reason)
      return 'requested'
    },
    attachController: () => () => {},
  }
  return { jobs, specs, kills, hooks }
}

async function createManager(jobs: JobStarter | null): Promise<{ tasks: ToolTaskManager; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'drama-toolbox-tasks-'))
  directories.push(dir)
  const file = join(dir, 'tool-tasks.json')
  const tasks = new ToolTaskManager(file, jobs)
  await tasks.init()
  return { tasks, file }
}

async function manager(): Promise<{ tasks: ToolTaskManager; file: string; env: ReturnType<typeof registry> }> {
  const env = registry()
  const { tasks, file } = await createManager(env.jobs)
  return { tasks, file, env }
}

/** Work that waits until its abort signal fires, then rejects. */
async function untilAborted(signal: AbortSignal, onAbort?: () => void): Promise<never> {
  await new Promise((_resolve, reject) => {
    const abort = (): void => {
      onAbort?.()
      reject(new Error('cancelled'))
    }
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
  })
  throw new Error('unreachable')
}

afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('toolbox task manager', () => {
  it('runs a task to completion and persists the result', async () => {
    const { tasks, file, env } = await manager()
    const started = tasks.start('project-a', 'oral-script', 'freezone_oral_script', { topic: 'x' }, undefined, async () => ({ ok: true }))
    expect(env.specs.at(-1)?.kind).toBe('drama')
    expect(env.specs.at(-1)?.label).toBe('[project-a] oral-script')
    const done = await tasks.wait(started.id)
    expect(done.status).toBe('done')
    expect(done.result).toEqual({ ok: true })
    expect(done.harnessJobId).toBe('drama-1')
    const persisted = JSON.parse(await readFile(file, 'utf8')) as Array<{ status: string }>
    expect(persisted[0]?.status).toBe('done')
    await tasks.dispose()
  })

  it('executes the work exactly once behind one host job', async () => {
    const { tasks, env } = await manager()
    let runs = 0
    const started = tasks.start('project-a', 'oral-script', 'freezone_oral_script', {}, undefined, async () => {
      runs += 1
      return { ok: true }
    })
    const done = await tasks.wait(started.id)
    expect(done.status).toBe('done')
    expect(runs).toBe(1)
    expect(env.specs).toHaveLength(1)
    expect(done.harnessJobId).toBe('drama-1')
    await tasks.dispose()
  })

  it('records a failure instead of rejecting the caller', async () => {
    const { tasks } = await manager()
    const started = tasks.start('project-a', 'oral-script', 'freezone_oral_script', {}, undefined, async () => {
      throw new Error('模型失败')
    })
    const done = await tasks.wait(started.id)
    expect(done.status).toBe('failed')
    expect(done.error).toContain('模型失败')
    await tasks.dispose()
  })

  it('cancels a running task through its abort signal and the host job together', async () => {
    const { tasks, env } = await manager()
    let abortedSeen = false
    const started = tasks.start('project-a', 'video-mix', 'freezone_video_mix', {}, undefined, async (_task, controls) => {
      return untilAborted(controls.signal, () => { abortedSeen = true })
    })
    await expect.poll(() => tasks.get(started.id)?.status).toBe('running')
    tasks.cancel(started.id)
    const done = await tasks.wait(started.id)
    expect(done.status).toBe('cancelled')
    expect(abortedSeen).toBe(true)
    expect(env.kills.map(entry => entry.id)).toContain(done.harnessJobId)
    await tasks.dispose()
  })

  it('cancels the toolbox task when the host job is killed', async () => {
    const { tasks, env } = await manager()
    let abortedSeen = false
    const started = tasks.start('project-a', 'video-mix', 'freezone_video_mix', {}, 'session-1', async (_task, controls) => {
      return untilAborted(controls.signal, () => { abortedSeen = true })
    })
    await expect.poll(() => tasks.get(started.id)?.status).toBe('running')
    env.hooks.get(started.harnessJobId!)!.cancel('任务中心取消')
    const task = await tasks.wait(started.id)
    expect(task.status).toBe('cancelled')
    expect(abortedSeen).toBe(true)
    await tasks.dispose()
  })

  it('marks stale running tasks failed on restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'drama-toolbox-tasks-'))
    directories.push(dir)
    const file = join(dir, 'tool-tasks.json')
    await writeFile(file, JSON.stringify([{ id: 'tool_old', projectId: 'p', kind: 'oral-script', taskType: 't', status: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), input: {}, progress: { done: 0, total: 1, label: '' }, log: [] }]), 'utf8')
    const tasks = new ToolTaskManager(file, registry().jobs)
    await tasks.init()
    expect(tasks.get('tool_old')?.status).toBe('failed')
    await tasks.dispose()
  })

  it('falls back to local execution when no job registry is loaded', async () => {
    const { tasks } = await createManager(null)
    let runs = 0
    const started = tasks.start('project-a', 'oral-script', 'freezone_oral_script', {}, undefined, async () => {
      runs += 1
      return 'ok'
    })
    const done = await tasks.wait(started.id)
    expect(done.status).toBe('done')
    expect(runs).toBe(1)
    expect(done.harnessJobId).toBeUndefined()
    await tasks.dispose()
  })

  it('keeps the concurrency limit on the fallback path', async () => {
    const { tasks } = await createManager(null)
    let running = 0
    let peak = 0
    const started = Array.from({ length: 6 }, (_, index) => tasks.start('project-a', 'oral-script', 'freezone_oral_script', { index }, undefined, async () => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise(resolve => setTimeout(resolve, 20))
      running -= 1
      return index
    }))
    for (const task of started) {
      const done = await tasks.wait(task.id)
      expect(done.status).toBe('done')
    }
    expect(peak).toBe(4)
    await tasks.dispose()
  })

  it('records a failed task when the host registry refuses the job', async () => {
    const { tasks } = await createManager({
      start(): JobId { throw new Error('background job limit reached') },
      list: () => [],
      get: () => { throw new Error('not used') },
      kill: () => 'already-finished' as const,
      attachController: () => () => {},
    })
    let runs = 0
    const started = tasks.start('project-a', 'oral-script', 'freezone_oral_script', {}, undefined, async () => {
      runs += 1
      return 'ok'
    })
    const done = await tasks.wait(started.id)
    expect(done.status).toBe('failed')
    expect(done.error).toContain('limit')
    expect(runs).toBe(0)
    await tasks.dispose()
  })
})
