import type { JobId, JobView } from '@deepseek-ai/dsh-jobs'
import { describe, expect, it } from 'vitest'
import { GenerationService } from '../src/app/generation-service.ts'
import { JobProjects, submitJob, type JobStarter } from '../src/jobs-adapters.ts'

/** 注册表替身：start 同步跑 spec，list/get 返回投影，标签只由 spec 决定。 */
function jobRegistry(): JobStarter & { views: JobView[] } {
  const views: JobView[] = []
  const viewOf = (id: JobId): JobView => {
    const found = views.find(view => view.id === id)
    if (found === undefined) throw new Error(`unknown job ${String(id)}`)
    return found
  }
  return {
    views,
    start(spec): JobId {
      const id = `drama-${views.length + 1}` as JobId
      views.push({ id, kind: 'drama', label: spec.label, status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } })
      spec.run({ id, append: () => undefined, updateProgress: () => undefined })
      return id
    },
    list: () => views.map(view => ({ ...view })),
    get: (id: JobId) => ({ ...viewOf(id) }),
    kill: () => 'already-finished' as const,
    attachController: () => () => undefined,
  }
}

/** 只注入 status 需要的依赖：宿主 Context/模型/工具箱在该方法里不参与。 */
function generationOf(jobs: JobStarter, jobProjects: JobProjects): GenerationService {
  return new GenerationService({
    ctx: {} as never,
    jobs,
    jobProjects,
    llm: {} as never,
    toolbox: {} as never,
    currentSettings: () => ({ workspaceDir: '' }) as never,
    replaceSettings: () => undefined,
    host: {} as never,
  })
}

interface StatusRows {
  jobs: Array<Record<string, unknown>>
}

describe('generation status：项目归属只读显式登记', () => {
  it('标签含方括号或伪造前缀时仍按登记归属', () => {
    const jobs = jobRegistry()
    const projects = new JobProjects()
    submitJob(jobs, { label: '第[2]集 人物定妆照', projectId: 'prj-a', projects, work: async () => null })
    // 标签文本看起来属于 prj-b，登记表才是唯一事实。
    submitJob(jobs, { label: '[prj-b] 伪装标签', projectId: 'prj-a', projects, work: async () => null })
    submitJob(jobs, { label: '配音', projectId: 'prj-b', projects, work: async () => null })
    const service = generationOf(jobs, projects)

    const forA = service.status('prj-a') as unknown as StatusRows
    expect(forA.jobs.map(job => job.id)).toEqual(['drama-1', 'drama-2'])
    expect(forA.jobs.map(job => job.projectId)).toEqual(['prj-a', 'prj-a'])
    expect(forA.jobs.map(job => job.label)).toEqual(['[prj-a] 第[2]集 人物定妆照', '[prj-a] [prj-b] 伪装标签'])

    const forB = service.status('prj-b') as unknown as StatusRows
    expect(forB.jobs.map(job => job.id)).toEqual(['drama-3'])

    const single = service.status(undefined, 'drama-1') as { job: Record<string, unknown> }
    expect(single.job).toMatchObject({ id: 'drama-1', projectId: 'prj-a', projectIdKnown: true })
  })

  it('未登记任务不按标签猜测、不误挂项目', () => {
    const jobs = jobRegistry()
    const projects = new JobProjects()
    // 旧任务/重启后的任务：标签里带 `[prj-a]` 也不参与反解。
    submitJob(jobs, { label: '[prj-a] 旧任务', projects, work: async () => null })
    const service = generationOf(jobs, projects)

    const all = service.status() as unknown as StatusRows
    expect(all.jobs).toHaveLength(1)
    expect(all.jobs[0]).toMatchObject({ id: 'drama-1', projectId: '', projectIdKnown: false })

    const forA = service.status('prj-a') as unknown as StatusRows
    expect(forA.jobs).toEqual([])

    const single = service.status(undefined, 'drama-1') as { job: Record<string, unknown> }
    expect(single.job).toMatchObject({ id: 'drama-1', projectIdKnown: false })
    // 投影不给未登记任务编造 projectId。
    expect(single.job.projectId).toBeUndefined()
  })

  it('列表与单个任务的返回字段与改造前一致', () => {
    const jobs = jobRegistry()
    const projects = new JobProjects()
    submitJob(jobs, { label: '小说解析', projectId: 'prj-a', projects, work: async () => null })
    const service = generationOf(jobs, projects)

    const list = service.status() as unknown as StatusRows
    expect(Object.keys(list.jobs[0] ?? {}).sort()).toEqual([
      'detail', 'finishedAt', 'id', 'label', 'progress', 'projectId', 'projectIdKnown', 'startedAt', 'status',
    ])
    // 投影保留注册表原有字段（单个任务查询不裁剪）。
    const single = service.status(undefined, 'drama-1') as { job: Record<string, unknown> }
    expect(single.job).toMatchObject({ id: 'drama-1', kind: 'drama', label: '[prj-a] 小说解析', status: 'running' })
  })
})
