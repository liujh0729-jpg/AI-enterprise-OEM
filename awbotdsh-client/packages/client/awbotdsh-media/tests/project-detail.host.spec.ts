/**
 * 项目详情任务摘要：归属只读提交时登记的显式元数据，标签仅作展示。
 *
 * 约束（docs/ARCHITECTURE.md §4.4）：
 * - 标签里的方括号等特殊字符不影响归属，登记表说了算；
 * - 未登记的任务不猜测项目：全局列表仍可见，但不挂到任何项目详情；
 * - 返回字段与改造前一致（id/projectId/projectIdKnown/label/status/progress…）。
 */
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { JobId, JobSpec, JobView } from '@deepseek-ai/dsh-jobs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DramaDeps } from '../src/app/deps.ts'
import { ProjectService } from '../src/app/project-service.ts'
import { JobProjects, submitJob, type JobStarter } from '../src/jobs-adapters.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, projectDir } from '../src/store.ts'

const PROJECT_ID = 'prj_detail'

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-project-detail-'))
})
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

/** 注册表替身：start 同步跑 spec，list/get 返回投影，标签只由 spec 决定。 */
function jobRegistry(options: { failKill?: boolean } = {}): JobStarter & { views: JobView[]; kills: string[] } {
  const views: JobView[] = []
  const kills: string[] = []
  const viewOf = (id: JobId): JobView => {
    const found = views.find(view => view.id === id)
    if (found === undefined) throw new Error(`unknown job ${String(id)}`)
    return found
  }
  return {
    views,
    kills,
    start(spec: JobSpec): JobId {
      const id = `drama-${views.length + 1}` as JobId
      views.push({ id, kind: 'drama', label: spec.label, status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } })
      spec.run({ id, append: () => undefined, updateProgress: () => undefined })
      return id
    },
    list: () => views.map(view => ({ ...view })),
    get: (id: JobId) => ({ ...viewOf(id) }),
    kill: (id: JobId) => {
      if (options.failKill === true) throw new Error('任务生产者未响应')
      kills.push(String(id))
      return 'requested' as const
    },
    attachController: () => () => {},
  }
}

function serviceWith(jobs: JobStarter, projects: JobProjects): ProjectService {
  const settings = { ...defaultSettings(), workspaceDir: workspace }
  const deps: DramaDeps = {
    ctx: { get: () => undefined } as unknown as Context,
    jobs,
    jobProjects: projects,
    llm: {} as DramaDeps['llm'],
    toolbox: {} as DramaDeps['toolbox'],
    currentSettings: () => settings,
    replaceSettings: () => undefined,
    host: { mediaFilePath: async () => '' } as unknown as DramaDeps['host'],
  }
  return new ProjectService(deps)
}

async function seedProject(): Promise<void> {
  await createProject(workspace, {
    id: PROJECT_ID,
    title: '详情测试',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 2,
  })
}

type DetailJobs = { jobs: Array<Record<string, unknown>> }

describe('项目详情任务摘要', () => {
  it('特殊标签仍按显式登记归属到项目', async () => {
    await seedProject()
    const jobs = jobRegistry()
    const projects = new JobProjects()
    submitJob(jobs, { label: '小说解析', projectId: PROJECT_ID, projects, work: async () => null })
    // 方括号、集数下标等特殊文本不影响归属：登记表说了算。
    submitJob(jobs, { label: '[prj-fake] 第[2]集 分镜]', projectId: PROJECT_ID, projects, work: async () => null })

    const detail = await serviceWith(jobs, projects).projectDetail(PROJECT_ID) as DetailJobs
    expect(detail.jobs.map(job => job.id)).toEqual(['drama-1', 'drama-2'])
    expect(detail.jobs.map(job => job.projectId)).toEqual([PROJECT_ID, PROJECT_ID])
    expect(detail.jobs.map(job => job.projectIdKnown)).toEqual([true, true])
  })

  it('推断式标签不把未登记任务挂到项目，任务仍在全局列表可见', async () => {
    await seedProject()
    const jobs = jobRegistry()
    const projects = new JobProjects()
    // 旧任务/重启后的任务：没有登记，标签里的 `[prj_detail]` 不参与反解。
    submitJob(jobs, { label: `[${PROJECT_ID}] 旧任务`, work: async () => null })
    // 登记在别的项目、标签却写着本项目 id 的任务也不能误挂。
    submitJob(jobs, { label: `[${PROJECT_ID}] 别的项目`, projectId: 'prj_other', projects, work: async () => null })

    const detail = await serviceWith(jobs, projects).projectDetail(PROJECT_ID) as DetailJobs
    expect(detail.jobs).toEqual([])
    // 列表仍可见：注册表里两条任务都在。
    expect(jobs.views).toHaveLength(2)
  })

  it('任务摘要保持既有 DTO 字段', async () => {
    await seedProject()
    const jobs = jobRegistry()
    const projects = new JobProjects()
    const job = submitJob(jobs, { label: '配音', projectId: PROJECT_ID, projects, work: async () => null })

    const detail = await serviceWith(jobs, projects).projectDetail(PROJECT_ID) as DetailJobs
    expect(detail.jobs).toHaveLength(1)
    expect(Object.keys(detail.jobs[0]!).sort()).toEqual([
      'detail',
      'finishedAt',
      'id',
      'label',
      'progress',
      'projectId',
      'projectIdKnown',
      'startedAt',
      'status',
    ])
    expect(detail.jobs[0]).toMatchObject({
      id: job.id,
      projectId: PROJECT_ID,
      projectIdKnown: true,
      label: `[${PROJECT_ID}] 配音`,
      status: 'running',
    })
  })
})

describe('删除项目停止在途任务', () => {
  it('只杀按显式登记归属本项目的任务，标签不参与判定', async () => {
    await seedProject()
    const jobs = jobRegistry()
    const projects = new JobProjects()
    // 登记本项目、标签写着别的项目：归本项目，必须停。
    const owned = submitJob(jobs, { label: '[prj_other] 解析', projectId: PROJECT_ID, projects, work: async () => null })
    // 登记别的项目、标签写着本项目：不是本项目任务，不能停。
    submitJob(jobs, { label: `[${PROJECT_ID}] 别的项目`, projectId: 'prj_other', projects, work: async () => null })
    // 旧任务/重启后的任务没有登记：不猜测归属。
    submitJob(jobs, { label: `[${PROJECT_ID}] 旧任务`, work: async () => null })

    await serviceWith(jobs, projects).deleteProject(PROJECT_ID, true)

    expect(jobs.kills).toEqual([String(owned.id)])
    expect(await stat(projectDir(workspace, PROJECT_ID)).catch(() => null)).toBeNull()
  })

  it('停止失败时给出可操作提示且不删项目目录', async () => {
    await seedProject()
    const jobs = jobRegistry({ failKill: true })
    const projects = new JobProjects()
    submitJob(jobs, { label: '合成', projectId: PROJECT_ID, projects, work: async () => null })

    await expect(serviceWith(jobs, projects).deleteProject(PROJECT_ID, true)).rejects.toThrow('请到任务管理面板手动停止')
    expect(await stat(projectDir(workspace, PROJECT_ID)).catch(() => null)).not.toBeNull()
  })
})
