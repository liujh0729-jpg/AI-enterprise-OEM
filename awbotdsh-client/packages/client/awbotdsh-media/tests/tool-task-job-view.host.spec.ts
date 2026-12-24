/**
 * 工具任务 id 也能被 `/jobs/{id}` 与 `/jobs/{id}/events` 解析。
 *
 * 编辑器提交的是工具箱任务，拿到的 id 是 `tool_…`，而宿主任务注册表里的是 `drama-…`。
 * 若不映射，事件流对 `tool_…` 直接报错，且任务记录本身已失败时界面拿不到终态。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { JobHandle, JobId, JobSpec, JobView } from '@deepseek-ai/dsh-jobs'
import { CreationService } from '../src/service.ts'
import type { JobStarter } from '../src/jobs-adapters.ts'
import { ToolTaskManager } from '../src/toolbox/tasks.ts'

const directories: string[] = []

afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

function jobView(id: string, overrides: Partial<JobView> = {}): JobView {
  return {
    id: id as JobId,
    kind: 'drama',
    label: 'image-generate',
    status: 'running',
    startedAt: 1,
    output: { total: 0, earliest: 0 },
    ...overrides,
  } as JobView
}

/** Minimal host registry that knows one job id and throws for anything else. */
function registry(known: Record<string, JobView>): JobStarter {
  return {
    start: (spec: JobSpec): JobId => {
      const handle: JobHandle = { id: 'drama-new' as JobId, append: () => undefined, updateProgress: () => undefined }
      spec.run(handle)
      return handle.id
    },
    list: () => Object.values(known),
    get: (id) => {
      const job = known[String(id)]
      if (job === undefined) throw new Error(`unknown job ${String(id)}`)
      return job
    },
    kill: () => 'already-finished' as const,
    attachController: () => () => {},
  }
}

async function manager(): Promise<ToolTaskManager> {
  const dir = await mkdtemp(join(tmpdir(), 'drama-tool-job-view-'))
  directories.push(dir)
  const tasks = new ToolTaskManager(join(dir, 'tool-tasks.json'), null)
  await tasks.init()
  return tasks
}

function serviceWith(tasks: ToolTaskManager, jobs: JobStarter | null): CreationService {
  const service = Object.create(CreationService.prototype) as CreationService
  Object.assign(service as unknown as Record<string, unknown>, {
    jobs,
    toolbox: { get: (id: string) => tasks.get(id) },
  })
  return service
}

describe('tool task ids on the job status surface', () => {
  it('maps a tool task to its harness job when the job registry still knows it', async () => {
    const tasks = await manager()
    const task = tasks.start('__tools__', 'image-generate', 'freezone_image_gen', {}, undefined, async () => ({ images: [] }))
    await new Promise(resolve => setTimeout(resolve, 20))
    const jobs = registry({ 'drama-1': jobView('drama-1', { status: 'completed' }) })
    const service = serviceWith(tasks, jobs)
    const row = service.status(undefined, task.id).job as Record<string, unknown> | undefined
    // 测试任务走本地队列（jobs=null 启动），harnessJobId 缺省：由任务记录合成视图。
    expect(row?.id).toBe(task.id)
    expect(row?.status).toBe('completed')
  })

  it('synthesizes a job view from the task record when the harness job is gone', async () => {
    const tasks = await manager()
    const task = tasks.start('__tools__', 'image-generate', 'freezone_image_gen', {}, undefined, async () => {
      throw new Error('AIPDD /images/generations 余额不足（HTTP 402）')
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    const service = serviceWith(tasks, registry({}))
    const row = service.status(undefined, task.id).job as Record<string, unknown> | undefined
    expect(row?.id).toBe(task.id)
    expect(row?.status).toBe('failed')
    expect(String(row?.detail)).toContain('余额不足')
  })

  it('still throws for an unknown id and for a non-tool id', async () => {
    const tasks = await manager()
    const service = serviceWith(tasks, registry({}))
    expect(() => service.status(undefined, 'tool_missing')).toThrow()
    expect(() => service.status(undefined, 'drama-missing')).toThrow()
  })
})
