/**
 * Job Step 级可靠性与成本（ARCHITECTURE §4.4 / §6）：
 * - 恢复跳过已提交 Step，只重跑失败 Step（不重复调用适配器、不重复落产物）；
 * - 失败 Step 只重试一次，第三次尝试被检查点拦住；
 * - 没有可恢复 Step 时明确 409（CONFLICT + details.reason）；
 * - 成本按 Step 汇总：无价格记 unknown，不编造金额；
 * - 取消后未完成 Step 标为 cancelled，不再提交产物。
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JobId, JobView } from '@deepseek-ai/dsh-jobs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GenerationService } from '../src/app/generation-service.ts'
import { isContractError } from '../src/contract/errors.ts'
import { JobEventLog } from '../src/jobs/event-log.ts'
import { JobProjects, type JobStarter } from '../src/jobs-adapters.ts'
import { JobStepJournal } from '../src/jobs/step-journal.ts'
import { classifyFailure } from '../src/jobs/failure.ts'
import type { PipelineContext } from '../src/pipeline/content.ts'
import { generateFrames } from '../src/pipeline/media.ts'
import { createProject, loadProject, projectDir, saveProject } from '../src/store.ts'
import { defaultEpisodeStages, defaultProjectStages, type Beat, type DramaSettings, type ProjectState } from '../src/types.ts'

const workspaces: string[] = []
let home = ''

/** 一个合法 PNG：签名 + IHDR + IEND。 */
function pngBytes(width = 8, height = 6): Buffer {
  const bytes: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  const u32 = (value: number): void => {
    bytes.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
  }
  const ascii = (text: string): void => {
    for (const char of text) bytes.push(char.charCodeAt(0))
  }
  u32(13)
  ascii('IHDR')
  u32(width)
  u32(height)
  bytes.push(8, 6, 0, 0, 0)
  u32(0)
  u32(0)
  ascii('IEND')
  bytes.push(0xae, 0x42, 0x60, 0x82)
  return Buffer.from(bytes)
}

interface FakeApi {
  calls: number
  failOnCall: number | null
  AIPDD_ENDPOINTS: { images: string; imageEdits: string; videos: string; speech: string }
  aipddBaseUrl(): string
  apiJson(ctx: unknown, path: string, options: unknown): Promise<unknown>
  imageResults(result: unknown): Array<{ url?: string; b64?: string }>
  extractUrl(result: unknown): string
  taskIdOf(result: unknown): string
  unwrapEnvelope(result: unknown): unknown
}

/** 假网关：第 `failOnCall` 次图片请求抛 503（可重试的网络/临时错误）。 */
function fakeApi(options: { failOnCall?: number | null; abort?: AbortController | null } = {}): FakeApi {
  const png = pngBytes().toString('base64')
  const api: FakeApi = {
    calls: 0,
    failOnCall: options.failOnCall ?? null,
    AIPDD_ENDPOINTS: { images: 'images', imageEdits: 'imageEdits', videos: 'videos', speech: 'speech' },
    aipddBaseUrl: () => 'http://127.0.0.1:1',
    async apiJson() {
      api.calls += 1
      if (api.failOnCall === api.calls) {
        if (options.abort !== undefined && options.abort !== null) {
          options.abort.abort(new Error('用户取消'))
          throw new Error('用户取消')
        }
        throw Object.assign(new Error('upstream network error'), { status: 503 })
      }
      return { data: [{ b64: png }] }
    },
    imageResults: result => (result as { data?: Array<{ b64?: string }> }).data ?? [],
    extractUrl: () => '',
    taskIdOf: () => '',
    unwrapEnvelope: result => result,
  }
  return api
}

function contextOf(api: FakeApi): PipelineContext['ctx'] {
  return { get: (name: string) => (name === 'aipddMedia' ? { api } : undefined) } as unknown as PipelineContext['ctx']
}

function settingsOf(workspace: string): DramaSettings {
  return {
    workspaceDir: workspace,
    imageModel: 'seedream|image-v1',
    videoModel: 'seedance|video-v1',
    ttsModel: 'speech|tts-v1',
    ttsVoice: 'alloy',
    enhanceModel: '',
    mediaConcurrency: 1,
    tosEnabled: false,
    tosUseForVideoFrame: false,
  } as unknown as DramaSettings
}

function beatOf(index: number, beatId: string): Beat {
  return {
    beatId,
    index,
    title: `Beat ${index}`,
    scene: '主场景',
    characters: [],
    action: '动作',
    dialogue: [],
    narration: `第${index}句旁白`,
    imagePrompt: '画面提示词',
    videoPrompt: '视频提示词',
    durationSec: 5,
  }
}

async function projectFixture(): Promise<{ workspace: string; project: ProjectState }> {
  const workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-job-steps-'))
  workspaces.push(workspace)
  const project = await createProject(workspace, {
    id: 'job-steps-project',
    title: 'Job steps',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 2,
  })
  const now = new Date().toISOString()
  project.stages = defaultProjectStages()
  project.episodes = [{
    index: 1,
    title: 'Episode 1',
    summary: '',
    hook: '',
    keyEvents: [],
    story: '',
    beats: [beatOf(1, 'beat-1'), beatOf(2, 'beat-2')],
    stages: defaultEpisodeStages(),
    createdAt: now,
    updatedAt: now,
  }]
  await saveProject(workspace, project)
  return { workspace, project }
}

function pipeOf(
  workspace: string,
  project: ProjectState,
  api: FakeApi,
  jobId: string,
  steps: ReturnType<JobStepJournal['scope']>,
): PipelineContext {
  return {
    workspaceDir: workspace,
    project,
    llm: {} as PipelineContext['llm'],
    settings: settingsOf(workspace),
    ctx: contextOf(api),
    signal: new AbortController().signal,
    save: () => saveProject(workspace, project),
    progress() {},
    log() {},
    jobId,
    steps,
  } as unknown as PipelineContext
}

/** 注册表替身：get 返回给定投影，kill 直接返回 already-finished。 */
function registryOf(view: Partial<Omit<JobView, 'id'>> & { id: string; status: JobView['status'] }): JobStarter {
  const full: JobView = {
    id: view.id as JobId,
    kind: 'drama',
    label: view.label ?? '测试任务',
    status: view.status,
    startedAt: 1,
    output: { total: 0, earliest: 0 },
  }
  return {
    start: () => view.id as JobId,
    list: () => [full],
    get: () => ({ ...full }),
    kill: () => 'already-finished' as const,
    attachController: () => () => undefined,
  }
}

function generationOf(jobs: JobStarter, journal: JobStepJournal): GenerationService {
  return new GenerationService({
    ctx: {} as never,
    jobs,
    jobProjects: new JobProjects(),
    journal,
    llm: {} as never,
    toolbox: {} as never,
    currentSettings: () => ({ workspaceDir: '' }) as never,
    replaceSettings: () => undefined,
    host: {} as never,
  })
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-job-steps-home-'))
})
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => rm(workspace, { recursive: true, force: true })))
  await rm(home, { recursive: true, force: true })
  delete process.env.DSH_HOME
})

describe('Job Step 检查点与恢复', () => {
  it('恢复跳过已提交 Step，只重跑失败 Step（不重复调用适配器/落产物）', async () => {
    const { workspace, project } = await projectFixture()
    const journal = new JobStepJournal({
      dir: join(home, 'steps'),
      log: new JobEventLog({ dir: join(home, 'events') }),
    })
    const firstJob = 'drama-resume-1'
    journal.beginJob({
      jobId: firstJob,
      projectId: project.id,
      operation: { kind: 'media', projectId: project.id, label: 'frames', params: { kind: 'frames', options: {} } },
    })
    const firstScope = journal.scope({ jobId: firstJob })
    const failing = fakeApi({ failOnCall: 2 })
    await expect(generateFrames(pipeOf(workspace, project, failing, firstJob, firstScope))).rejects.toThrow(/失败/u)
    expect(failing.calls).toBe(2)

    // 第一条已提交、第二条失败：检查点如实记录 artifactIds。
    const steps = journal.stepsOf(firstJob)
    const commitKeys = steps.filter(step => step.kind === 'commit-artifact').map(step => step.key)
    expect(commitKeys).toEqual([
      'frames:episode:1:beat:beat-1:firstFrame',
      'frames:episode:1:beat:beat-2:firstFrame',
    ])
    expect(commitKeys).toEqual(expect.arrayContaining(['frames:episode:1:beat:beat-1:firstFrame']))
    const succeeded = steps.find(step => step.kind === 'commit-artifact' && step.status === 'succeeded')
    expect(succeeded?.artifactIds).toHaveLength(1)
    const failed = steps.find(step => step.kind === 'commit-artifact' && step.status === 'failed')
    expect(failed?.error?.failureClass).toBe('retryable')

    // 清掉项目里的旧字段：恢复跳过必须来自检查点，而不是“文件存在即跳过”。
    const reloaded = await loadProject(workspace, project.id)
    delete reloaded.episodes[0]!.beats[0]!.frameFile
    delete reloaded.episodes[0]!.beats[1]!.frameFile
    await saveProject(workspace, reloaded)

    const secondJob = 'drama-resume-2'
    journal.beginJob({
      jobId: secondJob,
      projectId: project.id,
      idempotencyKey: firstJob,
      resumedFrom: firstJob,
      operation: { kind: 'media', projectId: project.id, label: 'frames', params: { kind: 'frames', options: {} } },
    })
    const resumedScope = journal.scope({ jobId: secondJob, resumeFrom: firstJob })
    const healthy = fakeApi()
    const outcome = await generateFrames(pipeOf(workspace, reloaded, healthy, secondJob, resumedScope))

    // 只重跑失败的那一条：一次调用，跳过一条。
    expect(healthy.calls).toBe(1)
    expect(outcome.done).toBe(1)
    expect(outcome.skipped).toBe(1)
    // 重试是第二次尝试，且第二条记录同样带产物。
    const retried = journal.stepsOf(secondJob).find(step => step.key === 'frames:episode:1:beat:beat-2:firstFrame' && step.kind === 'commit-artifact')
    expect(retried?.status).toBe('succeeded')
    expect(retried?.attempt).toBe(2)
    expect(retried?.artifactIds).toHaveLength(1)
  })

  it('失败 Step 只重试一次，超过上限后检查点拒绝再次调用', async () => {
    const journal = new JobStepJournal({ dir: join(home, 'steps'), log: new JobEventLog({ dir: join(home, 'events') }) })
    journal.beginJob({ jobId: 'job_a', projectId: 'prj_a', operation: { kind: 'media', projectId: 'prj_a', label: 'x', params: {} } })
    const key = 'frames:episode:1:beat:beat-1:firstFrame'

    const scopeA = journal.scope({ jobId: 'job_a' })
    expect(scopeA.begin('commit-artifact', key)).toEqual({ skip: false, attempt: 1 })
    scopeA.fail('commit-artifact', key, new Error('HTTP 429 rate limited'))
    expect(journal.resumePlan('job_a').retryable).toHaveLength(1)

    journal.beginJob({ jobId: 'job_b', projectId: 'prj_a', resumedFrom: 'job_a', operation: { kind: 'media', projectId: 'prj_a', label: 'x', params: {} } })
    const scopeB = journal.scope({ jobId: 'job_b', resumeFrom: 'job_a' })
    expect(scopeB.begin('commit-artifact', key)).toEqual({ skip: false, attempt: 2 })
    scopeB.fail('commit-artifact', key, new Error('HTTP 429 rate limited'))

    // 第三次：已达上限，检查点直接拦住，不再消耗适配器调用。
    const scopeC = journal.scope({ jobId: 'job_c', resumeFrom: 'job_b' })
    const gate = scopeC.begin('commit-artifact', key)
    expect(gate.skip).toBe(true)
    expect(gate.skip ? gate.reason : '').toBe('failed')
    expect(journal.resumePlan('job_b').retryable).toHaveLength(0)
    expect(journal.resumePlan('job_b').blocked).toHaveLength(1)
  })

  it('不可重试的失败不进入恢复计划', () => {
    const journal = new JobStepJournal({ dir: join(home, 'steps'), log: new JobEventLog({ dir: join(home, 'events') }) })
    journal.beginJob({ jobId: 'job_x', projectId: 'prj_x', operation: { kind: 'media', projectId: 'prj_x', label: 'x', params: {} } })
    const scope = journal.scope({ jobId: 'job_x' })
    scope.begin('commit-artifact', 'k1')
    scope.fail('commit-artifact', 'k1', new Error('参数错误：分辨率只支持 720p / 1080p'))
    scope.begin('commit-artifact', 'k2')
    scope.fail('commit-artifact', 'k2', new Error('upstream network error'))

    const plan = journal.resumePlan('job_x')
    expect(plan.retryable.map(step => step.key)).toEqual(['k2'])
    expect(plan.blocked.map(step => step.key)).toEqual(['k1'])
    expect(journal.failuresOf('job_x').map(item => item.failureClass)).toEqual(['not_retryable', 'retryable'])
  })
})

describe('Job 恢复接口', () => {
  it('没有可恢复 Step 时明确 409', () => {
    const journal = new JobStepJournal({ dir: join(home, 'steps'), log: new JobEventLog({ dir: join(home, 'events') }) })
    const service = generationOf(registryOf({ id: 'drama-done', status: 'failed' }), journal)

    // 未登记检查点：checkpoint_missing。
    const missing = (() => { try { service.resumeJob('drama-done'); return null } catch (error) { return error } })()
    expect(isContractError(missing)).toBe(true)
    expect(isContractError(missing) ? missing.code : '').toBe('CONFLICT')
    expect(isContractError(missing) ? missing.details?.reason : '').toBe('checkpoint_missing')

    // 已登记但全部成功：no_resumable_steps。
    journal.beginJob({ jobId: 'drama-done', projectId: 'prj_a', operation: { kind: 'media', projectId: 'prj_a', label: 'frames', params: { kind: 'frames', options: {} } } })
    const scope = journal.scope({ jobId: 'drama-done' })
    scope.begin('commit-artifact', 'k1')
    scope.succeed('commit-artifact', 'k1', { artifactIds: ['art_1'] })
    const none = (() => { try { service.resumeJob('drama-done'); return null } catch (error) { return error } })()
    expect(isContractError(none) ? none.code : '').toBe('CONFLICT')
    expect(isContractError(none) ? none.details?.reason : '').toBe('no_resumable_steps')

    // 运行中的任务不恢复。
    const running = generationOf(registryOf({ id: 'drama-run', status: 'running' }), journal)
    const runningError = (() => { try { running.resumeJob('drama-run'); return null } catch (error) { return error } })()
    expect(isContractError(runningError) ? runningError.details?.reason : '').toBe('job_running')
  })

  it('有可重试失败 Step 时提交新任务，跳过已提交 Step', async () => {
    const { workspace, project } = await projectFixture()
    const journal = new JobStepJournal({ dir: join(home, 'steps'), log: new JobEventLog({ dir: join(home, 'events') }) })
    const sourceJob = 'drama-src'
    journal.beginJob({
      jobId: sourceJob,
      projectId: project.id,
      operation: { kind: 'media', projectId: project.id, label: 'frames', params: { kind: 'frames', options: {} } },
    })
    const failing = fakeApi({ failOnCall: 2 })
    await expect(generateFrames(pipeOf(workspace, project, failing, sourceJob, journal.scope({ jobId: sourceJob })))).rejects.toThrow(/失败/u)

    // 用真实注册表替身跑恢复：start 同步执行 run，等待 work 完成。
    const pending: Array<Promise<unknown>> = []
    const jobs: JobStarter = {
      start(spec) {
        const id = 'drama-resumed' as JobId
        const hooks = spec.run({ id, append: () => undefined, updateProgress: () => undefined })
        pending.push(Promise.resolve(hooks.done))
        return id
      },
      list: () => [],
      get: () => ({ id: 'drama-src' as JobId, kind: 'drama', label: 'frames', status: 'failed', startedAt: 1, output: { total: 0, earliest: 0 } }),
      kill: () => 'already-finished' as const,
      attachController: () => () => undefined,
    }
    const service = new GenerationService({
      ctx: { get: (name: string) => (name === 'aipddMedia' ? { api: fakeApi() } : undefined) } as never,
      jobs,
      jobProjects: new JobProjects(),
      journal,
      llm: {} as never,
      toolbox: {} as never,
      currentSettings: () => settingsOf(workspace),
      replaceSettings: () => undefined,
      host: {} as never,
    })
    const resumed = service.resumeJob(sourceJob)
    await Promise.all(pending)
    expect(resumed.resumedFrom).toBe(sourceJob)
    expect(resumed.jobId).toBe('drama-resumed')
    const resumedRecord = journal.read('drama-resumed')
    expect(resumedRecord?.idempotencyKey).toBe(sourceJob)
    expect(resumedRecord?.steps.some(step => step.kind === 'commit-artifact' && step.status === 'succeeded')).toBe(true)
  })
})

describe('Job 成本汇总', () => {
  it('无价格记 unknown，不编造金额；同币种同单位才给总额', () => {
    const journal = new JobStepJournal({ dir: join(home, 'steps'), log: new JobEventLog({ dir: join(home, 'events') }) })
    journal.beginJob({ jobId: 'job_cost', projectId: 'prj_a', operation: { kind: 'media', projectId: 'prj_a', label: 'frames', params: {} } })
    const scope = journal.scope({ jobId: 'job_cost' })
    scope.begin('commit-artifact', 'k1')
    scope.succeed('commit-artifact', 'k1', { artifactIds: ['art_1'] })
    expect(journal.costSummary('job_cost')).toEqual({
      knowledge: 'unknown',
      steps: [{ stepId: expect.stringMatching(/^step_/u) as string, key: 'k1', knowledge: 'unknown' }],
    })

    scope.begin('commit-artifact', 'k2')
    scope.succeed('commit-artifact', 'k2', { artifactIds: ['art_2'], cost: { currency: 'CNY', amount: 0.2, unit: 'image' } })
    scope.begin('commit-artifact', 'k3')
    scope.succeed('commit-artifact', 'k3', { artifactIds: ['art_3'], cost: { currency: 'CNY', amount: 0.3, unit: 'image' } })
    // k1 仍是 unknown：整体保持 unknown，总额不猜。
    expect(journal.costSummary('job_cost')?.knowledge).toBe('unknown')
    expect(journal.costSummary('job_cost')?.total).toBeUndefined()

    const known = new JobStepJournal({ dir: join(home, 'steps-known'), log: new JobEventLog({ dir: join(home, 'events') }) })
    known.beginJob({ jobId: 'job_known', projectId: 'prj_a', operation: { kind: 'media', projectId: 'prj_a', label: 'frames', params: {} } })
    const knownScope = known.scope({ jobId: 'job_known' })
    knownScope.begin('commit-artifact', 'k1')
    knownScope.succeed('commit-artifact', 'k1', { artifactIds: ['art_1'], cost: { currency: 'CNY', amount: 0.2, unit: 'image' } })
    knownScope.begin('commit-artifact', 'k2')
    knownScope.succeed('commit-artifact', 'k2', { artifactIds: ['art_2'], cost: { currency: 'CNY', amount: 0.3, unit: 'image' } })
    expect(known.costSummary('job_known')).toMatchObject({
      knowledge: 'known',
      total: { currency: 'CNY', amount: 0.5, unit: 'image' },
    })
  })

  it('任务状态带上逐 Step 与成本汇总', () => {
    const journal = new JobStepJournal({ dir: join(home, 'steps'), log: new JobEventLog({ dir: join(home, 'events') }) })
    journal.beginJob({ jobId: 'drama-one', projectId: 'prj_a', operation: { kind: 'media', projectId: 'prj_a', label: 'frames', params: {} } })
    const scope = journal.scope({ jobId: 'drama-one' })
    scope.begin('commit-artifact', 'k1')
    scope.succeed('commit-artifact', 'k1', { artifactIds: ['art_1'] })
    const service = generationOf(registryOf({ id: 'drama-one', status: 'running' }), journal)
    const status = service.status(undefined, 'drama-one').job as Record<string, unknown>
    expect(status.steps).toEqual([
      expect.objectContaining({ kind: 'commit-artifact', key: 'k1', status: 'succeeded', artifactIds: ['art_1'] }),
    ])
    expect(status.cost).toMatchObject({ knowledge: 'unknown' })
  })
})

describe('取消后不提交', () => {
  it('取消把未完成 Step 标为 cancelled，之后不得再记成功', async () => {
    const { workspace, project } = await projectFixture()
    const controller = new AbortController()
    const journal = new JobStepJournal({ dir: join(home, 'steps'), log: new JobEventLog({ dir: join(home, 'events') }) })
    journal.beginJob({ jobId: 'drama-cancel', projectId: project.id, operation: { kind: 'media', projectId: project.id, label: 'frames', params: {} } })
    const scope = journal.scope({ jobId: 'drama-cancel' })
    const pipe = pipeOf(workspace, project, fakeApi({ failOnCall: 2, abort: controller }), 'drama-cancel', scope)
    await expect(generateFrames({ ...pipe, signal: controller.signal })).rejects.toThrow(/用户取消/u)

    journal.cancelUnfinished('drama-cancel')
    const steps = journal.stepsOf('drama-cancel')
    expect(steps.some(step => step.status === 'running')).toBe(false)
    // 已提交产物保留：第一条在取消前已提交；第二条在取消后被标为 cancelled，不再提交。
    const commits = steps.filter(step => step.kind === 'commit-artifact')
    expect(commits.find(step => step.key.includes('beat-1'))?.status).toBe('succeeded')
    expect(commits.find(step => step.key.includes('beat-2'))?.status).toBe('cancelled')
    const recordFiles = await readdir(join(projectDir(workspace, project.id), 'artifacts', 'records')).catch(() => [] as string[])
    expect(recordFiles.filter(name => name.endsWith('.json'))).toHaveLength(1)
  })
})

describe('失败分类', () => {
  it('按状态码/错误码/文本区分可重试、不可重试与未知', () => {
    expect(classifyFailure(Object.assign(new Error('boom'), { status: 503 }))).toBe('retryable')
    expect(classifyFailure(Object.assign(new Error('boom'), { status: 429 }))).toBe('retryable')
    expect(classifyFailure(Object.assign(new Error('boom'), { status: 400 }))).toBe('not_retryable')
    expect(classifyFailure(Object.assign(new Error('boom'), { status: 401 }))).toBe('not_retryable')
    expect(classifyFailure(new Error('fetch failed'))).toBe('retryable')
    expect(classifyFailure(new Error('参数错误：engine 只支持 volc / local'))).toBe('not_retryable')
    expect(classifyFailure(new Error('something unusual'))).toBe('unknown')
    expect(classifyFailure(null)).toBe('unknown')
  })
})
