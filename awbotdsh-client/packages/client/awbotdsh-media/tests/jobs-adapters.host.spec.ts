import { describe, expect, it } from 'vitest'
import type { JobHandle, JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import { submitJob, type JobStarter } from '../src/jobs-adapters.ts'

/** Fake registry: runs the spec synchronously and keeps its hooks for the test. */
function fakeJobs(): JobStarter & { specs: JobSpec[] } {
  const specs: JobSpec[] = []
  return {
    specs,
    start(spec: JobSpec): JobId {
      specs.push(spec)
      const handle: JobHandle = { id: 'drama-1' as JobId, append: () => undefined, updateProgress: () => undefined }
      spec.run(handle)
      return handle.id
    },
    list: () => [],
    get: () => { throw new Error('not used') },
    kill: () => 'already-finished' as const,
    attachController: () => () => {},
  }
}

describe('drama job submission', () => {
  it('runs the work as a harness job and reports completion with its result', async () => {
    const jobs = fakeJobs()
    const job = submitJob(jobs, { owner: 'session-1', label: '小说解析', work: async () => ({ title: 'x' }) })
    expect(job.id).toBe('drama-1')
    const spec = jobs.specs[0]!
    expect(spec.kind).toBe('drama')
    expect(spec.owner).toBe('session-1')
    expect(spec.label).toBe('小说解析')
    const hooks = spec.run({ id: 'drama-1' as JobId, append: () => undefined, updateProgress: () => undefined })
    await expect(hooks.done).resolves.toEqual({ status: 'completed', result: JSON.stringify({ title: 'x' }) })
  })

  it('forwards progress and log to the job handle and the legacy view', async () => {
    const lines: string[] = []
    const progress: string[] = []
    const jobs: JobStarter = {
      start(spec: JobSpec): JobId {
        spec.run({ id: 'drama-2' as JobId, append: (line) => { lines.push(line) }, updateProgress: (line) => { progress.push(line) } })
        return 'drama-2' as JobId
      },
      list: () => [],
      get: () => { throw new Error('not used') },
      kill: () => 'already-finished' as const,
      attachController: () => () => {},
    }
    const job = submitJob(jobs, {
      label: '视频片段',
      work: async (controls) => {
        controls.progress(2, 4, '生成视频')
        controls.log('第 2 镜完成')
        return 'ok'
      },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(job.progress).toEqual({ done: 2, total: 4, label: '生成视频' })
    expect(job.log).toEqual(['第 2 镜完成'])
    expect(progress).toContain('2/4 生成视频')
    expect(lines).toContain('第 2 镜完成')
  })

  it('reports a failed producer without claiming cancellation', async () => {
    const jobs = fakeJobs()
    submitJob(jobs, { label: '合成成片', work: async () => { throw new Error('ffmpeg 拼接失败') } })
    const hooks = jobs.specs[0]!.run({ id: 'drama-3' as JobId, append: () => undefined, updateProgress: () => undefined })
    await expect(hooks.done).resolves.toEqual({ status: 'failed', detail: 'ffmpeg 拼接失败' })
  })

  it('settles as killed when the job is cancelled', async () => {
    const jobs = fakeJobs()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    submitJob(jobs, { label: '配音', work: async (controls) => {
      controls.signal.addEventListener('abort', () => { release() }, { once: true })
      await gate
      return 'late'
    } })
    const hooks = jobs.specs[0]!.run({ id: 'drama-4' as JobId, append: () => undefined, updateProgress: () => undefined })
    hooks.cancel('用户取消')
    await expect(hooks.done).resolves.toEqual({ status: 'killed', detail: '任务已取消' })
  })

  it('refuses to start when the composition loads no job registry', () => {
    expect(() => submitJob(null, { label: '分集规划', work: async () => undefined }))
      .toThrow('后台任务不可用')
  })
})
