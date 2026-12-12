import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { JobHandle, JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import { ToolTaskManager } from '../src/toolbox/tasks.js'

const directories: string[] = []
const specs: JobSpec[] = []

/** Job registry stub: records each spec and runs it like the real registry would. */
const jobs = {
  start(spec: JobSpec): JobId {
    specs.push(spec)
    const handle: JobHandle = { id: `drama-${specs.length}` as JobId, append: () => undefined, updateProgress: () => undefined }
    spec.run(handle)
    return handle.id
  },
  list: () => [],
  get: () => { throw new Error('not used') },
  kill: () => 'already-finished' as const,
  attachController: () => () => {},
}

async function manager(): Promise<{ tasks: ToolTaskManager; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'drama-toolbox-tasks-'))
  directories.push(dir)
  const file = join(dir, 'tool-tasks.json')
  const tasks = new ToolTaskManager(file, jobs)
  await tasks.init()
  return { tasks, file }
}

afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('toolbox task manager', () => {
  it('runs a task to completion and persists the result', async () => {
    const { tasks, file } = await manager()
    const started = tasks.start('project-a', 'oral-script', 'freezone_oral_script', { topic: 'x' }, undefined, async () => ({ ok: true }))
    expect(specs.at(-1)?.kind).toBe('drama')
    expect(specs.at(-1)?.label).toBe('[project-a] oral-script')
    const done = await tasks.wait(started.id)
    expect(done.status).toBe('done')
    expect(done.result).toEqual({ ok: true })
    const persisted = JSON.parse(await readFile(file, 'utf8')) as Array<{ status: string }>
    expect(persisted[0]?.status).toBe('done')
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

  it('cancels a running task through its abort signal', async () => {
    const { tasks } = await manager()
    const started = tasks.start('project-a', 'video-mix', 'freezone_video_mix', {}, undefined, async (_task, controls) => {
      await new Promise((_resolve, reject) => {
        controls.signal.addEventListener('abort', () =>{  reject(new Error('cancelled')) })
      })
      return {}
    })
    await expect.poll(() => tasks.get(started.id)?.status).toBe('running')
    tasks.cancel(started.id)
    const done = await tasks.wait(started.id)
    expect(done.status).toBe('cancelled')
    await tasks.dispose()
  })

  it('marks stale running tasks failed on restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'drama-toolbox-tasks-'))
    directories.push(dir)
    const file = join(dir, 'tool-tasks.json')
    await writeFile(file, JSON.stringify([{ id: 'tool_old', projectId: 'p', kind: 'oral-script', taskType: 't', status: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), input: {}, progress: { done: 0, total: 1, label: '' }, log: [] }]), 'utf8')
    const tasks = new ToolTaskManager(file, jobs)
    await tasks.init()
    expect(tasks.get('tool_old')?.status).toBe('failed')
    await tasks.dispose()
  })
})
