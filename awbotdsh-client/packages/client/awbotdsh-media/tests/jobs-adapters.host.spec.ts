import { describe, expect, it } from 'vitest'
import type { JobEvent, JobEventListener, JobEvents, JobHandle, JobId, JobSpec, JobView } from '@deepseek-ai/dsh-jobs'
import { JobProjects, jobSummary, submitJob, type JobStarter } from '../src/jobs-adapters.ts'

/** Minimal registry projection of one job. */
function jobView(id: string, label: string): JobView {
  return { id: id as JobId, kind: 'drama', label, status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } }
}

/** Fake registry: runs the spec synchronously and keeps its hooks for the test. */
function fakeJobs(): JobStarter & { specs: JobSpec[] } {
  const specs: JobSpec[] = []
  return {
    specs,
    start(spec: JobSpec): JobId {
      specs.push(spec)
      const id = `drama-${specs.length}` as JobId
      const handle: JobHandle = { id, append: () => undefined, updateProgress: () => undefined }
      spec.run(handle)
      return handle.id
    },
    list: () => [],
    get: () => { throw new Error('not used') },
    kill: () => 'already-finished' as const,
    attachController: () => () => {},
  }
}

/** Fake registry with a lifecycle stream, so removal cleanup is observable. */
function eventedJobs(): JobStarter & { specs: JobSpec[]; emit(event: JobEvent): void } {
  const specs: JobSpec[] = []
  const listeners = new Set<JobEventListener>()
  const events: JobEvents = {
    subscribe(_filter, listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return {
    specs,
    events,
    emit(event: JobEvent) {
      for (const listener of listeners) listener(event)
    },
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

describe('explicit job project registrations', () => {
  it('records the submitted project against the registry id, not the label', async () => {
    const jobs = fakeJobs()
    const projects = new JobProjects()
    const job = submitJob(jobs, {
      label: '小说解析',
      projectId: 'prj-a',
      projects,
      work: async () => null,
    })
    // 标签仍按展示格式带项目前缀，但归属由登记表给出。
    expect(jobs.specs[0]!.label).toBe('[prj-a] 小说解析')
    expect(projects.projectIdOf(job.id)).toBe('prj-a')
    expect(jobSummary(projects.view(jobView(job.id, '[prj-a] 小说解析')))).toMatchObject({
      id: job.id,
      projectId: 'prj-a',
      projectIdKnown: true,
    })
  })

  it('keeps one project across different labels, including bracket-lookalike text', () => {
    const projects = new JobProjects()
    const first = submitJob(fakeJobs(), { label: '人物定妆照', projectId: 'prj-a', projects, work: async () => null })
    const second = submitJob(fakeJobs(), {
      label: '[prj-fake] 第[2]集 分镜]',
      projectId: 'prj-a',
      projects,
      work: async () => null,
    })
    for (const id of [first.id, second.id]) {
      expect(jobSummary(projects.view(jobView(id, ''))).projectId).toBe('prj-a')
    }
  })

  it('reports an unregistered job as empty and explicitly unknown', () => {
    const projects = new JobProjects()
    expect(projects.projectIdOf('drama-old')).toBeUndefined()
    expect(jobSummary(projects.view(jobView('drama-old', '[prj-guessed] 旧任务')))).toMatchObject({
      id: 'drama-old',
      projectId: '',
      projectIdKnown: false,
      // 列表形状不变：标签等字段照常返回。
      label: '[prj-guessed] 旧任务',
      status: 'running',
    })
    // 显式登记优先：登记后同一 id 立刻按记录的项目归属。
    projects.remember('drama-old', 'prj-explicit')
    expect(jobSummary(projects.view(jobView('drama-old', '旧任务'))).projectId).toBe('prj-explicit')
  })

  it('drops the registration when the registry reports the job removed', () => {
    const jobs = eventedJobs()
    const projects = new JobProjects()
    const job = submitJob(jobs, { label: '配音', projectId: 'prj-a', projects, work: async () => null })
    expect(projects.projectIdOf(job.id)).toBe('prj-a')
    jobs.emit({ type: 'removed', job: jobView(job.id, '[prj-a] 配音') })
    expect(projects.projectIdOf(job.id)).toBeUndefined()
    expect(jobSummary(projects.view(jobView(job.id, '[prj-a] 配音'))).projectId).toBe('')
  })

  it('keeps registrations when the host exposes no lifecycle stream', () => {
    const projects = new JobProjects()
    const job = submitJob(fakeJobs(), { label: '合成成片', projectId: 'prj-a', projects, work: async () => null })
    expect(projects.projectIdOf(job.id)).toBe('prj-a')
    expect(projects.forget(job.id)).toBe(true)
    expect(projects.projectIdOf(job.id)).toBeUndefined()
  })
})
