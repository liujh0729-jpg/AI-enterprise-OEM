import type { Context } from '@deepseek-ai/cordis'
import type { DramaSettings, ProjectState } from '../types.js'
import { submitJob, type JobProjects, type JobStarter, type LegacyJobControls } from '../jobs-adapters.js'
import type { JobOperation, JobStepScope } from '../jobs/step-journal.js'
import { JobStepJournal } from '../jobs/step-journal.js'
import type { LlmRunner } from '../llm.js'
import type { PipelineContext } from '../pipeline/content.js'
import { recordProjectPixelSizes } from '../media/pixel-size.js'
import { loadProject, saveProject } from '../store.js'
import { bindRoot } from '../tools/aipddcut/paths.js'
import { normalizeSettings, saveSettings } from '../settings.js'
import { hostTextSelection } from '../toolbox/models.js'
import type { DramaToolbox } from '../toolbox/service.js'

/**
 * 公开面：应用服务之间需要回到宿主服务（Composition Root）的跨域调用。
 *
 * 这些入口都指回 `CreationService` 的同名 public 方法，因此单测用
 * `Object.create(CreationService.prototype)` 覆盖某个方法时，跨域调用仍然走到覆盖值。
 */
export interface DramaHostSurface {
  getSettings(): DramaSettings
  /** settings.json 读取提示；正常文件为空数组。 */
  getSettingsWarnings(): readonly string[]
  updateSettings(patch: Partial<DramaSettings>): Promise<DramaSettings>
  create(input: Record<string, unknown>): Promise<ProjectState>
  researchMedia(input: {
    platform: unknown
    keyword: unknown
    maxResults?: unknown
    billing?: unknown
    signal?: AbortSignal
  }): Promise<unknown>
  mediaFilePath(id: string, rel: string): Promise<string>
}

/**
 * 应用服务共享的上下文：宿主 Context、任务注册表、模型与工具箱，加设置的读写口。
 *
 * `currentSettings` 每次读取宿主上的最新设置对象，`replaceSettings` 把规范化后的
 * 设置写回宿主，因此拆出去的服务不会缓存过期的 `workspaceDir`。
 */
export interface DramaDeps {
  readonly ctx: Context
  readonly jobs: JobStarter | null
  /** Explicit jobId → projectId registrations written at submit time. */
  readonly jobProjects: JobProjects
  /** Job Step 检查点日志；由 Composition Root 持有，未注入时按需自建。 */
  readonly journal?: JobStepJournal
  readonly llm: LlmRunner
  readonly toolbox: DramaToolbox
  currentSettings(): DramaSettings
  replaceSettings(next: DramaSettings): void
  readonly host: DramaHostSurface
}

/** 可选的画面比例，与上游 ratio 字段一致。 */
export const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const

/** 入参是 JSON 字段，可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
export function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** 对外返回设置时复制一层，调用方改返回值不能写回宿主。 */
export function settingsCopy(settings: DramaSettings): DramaSettings {
  return { ...settings, textSelection: settings.textSelection ? { ...settings.textSelection } : null }
}

/** 合并、规范化并落盘一次设置；成功后才替换宿主内存中的设置。 */
export async function updateDramaSettings(
  deps: DramaDeps,
  patch: Partial<DramaSettings>,
): Promise<DramaSettings> {
  const current = deps.currentSettings()
  const next = await saveSettings(normalizeSettings({ ...current, ...patch }, current))
  bindRoot(next.aipddcutDir)
  deps.replaceSettings(next)
  return settingsCopy(next)
}

/** 任务控件 + 注册表任务 id：产物 provenance 需要它，缺失时生成流程拒绝提交。 */
export interface JobControlsWithId extends LegacyJobControls {
  readonly jobId: string
}

/**
 * 应用服务的可复用基类：共享 Context/jobs/llm/toolbox、设置读取、workspaceDir，
 * 以及唯一的任务提交、项目上下文构造与像素尺寸回读实现。
 */
export abstract class AppService {
  private journalCache: JobStepJournal | undefined

  constructor(protected readonly deps: DramaDeps) {}

  protected get ctx(): Context {
    return this.deps.ctx
  }

  protected get jobs(): JobStarter | null {
    return this.deps.jobs
  }

  /** Job Step 检查点日志：共享 Composition Root 的实例，未注入时按需自建一份。 */
  protected get journal(): JobStepJournal {
    return (this.journalCache ??= this.deps.journal ?? new JobStepJournal())
  }

  protected get llm(): LlmRunner {
    return this.deps.llm
  }

  protected get toolbox(): DramaToolbox {
    return this.deps.toolbox
  }

  protected get workspaceDir(): string {
    return this.deps.currentSettings().workspaceDir
  }

  protected currentSettings(): DramaSettings {
    return this.deps.currentSettings()
  }

  /** 快照：供 pipeline 与对外响应使用，调用方改动不会写回设置。 */
  protected settingsSnapshot(): DramaSettings {
    return settingsCopy(this.deps.currentSettings())
  }

  protected defaultSelection(): { provider: string; model: string } | null {
    return hostTextSelection(this.deps.ctx)
  }

  /** Start one drama job with the calling session as owner when the call has an agent. */
  protected submit(
    projectId: string,
    label: string,
    work: (controls: LegacyJobControls, steps: JobStepScope) => Promise<unknown>,
    owner?: string,
  ): Record<string, unknown> {
    return this.submitOperation(projectId, label, { kind: 'work', projectId, label, params: {} }, work, { ...(owner === undefined ? {} : { owner }) })
  }

  /**
   * 提交一个可恢复的生成任务：登记 Step 检查点与操作描述，恢复时按同一描述重放。
   *
   * 注册表在 `start()` 返回之后才给出 id：先挂起 work，拿到 id 再绑定 scope 并放行，
   * 保证生成步骤都带任务身份（产物 provenance 缺 jobId 会被拒绝提交）。
   * @param projectId - 所属项目。
   * @param label - 展示用任务名。
   * @param operation - 可恢复的操作描述（入口种类 + 显式参数）。
   * @param work - 实际执行；第二个参数是 Step 写入作用域。
   * @param options - `owner` 与会话归属；`resumeFrom` 为恢复来源 job。
   */
  protected submitOperation(
    projectId: string,
    label: string,
    operation: JobOperation,
    work: (controls: LegacyJobControls, steps: JobStepScope) => Promise<unknown>,
    options: { owner?: string; resumeFrom?: string } = {},
  ): Record<string, unknown> {
    let jobId = ''
    let release: () => void = () => undefined
    const ready = new Promise<void>((resolve) => { release = resolve })
    const scope = this.journal.scope({ ...(options.resumeFrom === undefined ? {} : { resumeFrom: options.resumeFrom }) })
    const job = submitJob(this.jobs, {
      projectId,
      projects: this.deps.jobProjects,
      label,
      ...(options.owner === undefined ? {} : { owner: options.owner }),
      work: async (controls) => {
        await ready
        scope.attach(jobId)
        this.journal.beginJob({
          jobId,
          projectId,
          operation,
          // 幂等键沿用：恢复任务记同一条键，只追加 resumedFrom。
          idempotencyKey: options.resumeFrom ?? jobId,
          ...(options.resumeFrom === undefined ? {} : { resumedFrom: options.resumeFrom }),
        })
        const withId: JobControlsWithId = { ...controls, jobId }
        return work(withId, scope)
      },
    })
    jobId = asText(job.id)
    release()
    return { ...job, projectId }
  }

  protected pipe(
    project: ProjectState,
    controls: LegacyJobControls | null,
    steps?: JobStepScope,
  ): PipelineContext & { readonly jobId?: string; readonly steps?: JobStepScope } {
    const signal = controls?.signal ?? new AbortController().signal
    const jobId = asText((controls as Partial<JobControlsWithId> | null)?.jobId).trim()
    return {
      workspaceDir: this.workspaceDir,
      project,
      llm: this.llm,
      settings: this.settingsSnapshot(),
      ctx: this.ctx,
      signal,
      save: () => saveProject(this.workspaceDir, project),
      progress: (done, total, label) => controls?.progress(done, total, label),
      log: line => controls?.log(line),
      ...(jobId === '' ? {} : { jobId }),
      ...(steps === undefined ? {} : { steps }),
    }
  }

  protected async withProject<T>(
    id: string,
    controls: LegacyJobControls,
    work: (pipe: PipelineContext) => Promise<T>,
    steps?: JobStepScope,
  ): Promise<T> {
    const project = await loadProject(this.workspaceDir, id)
    return work(this.pipe(project, controls, steps))
  }

  /**
   * 生成结束后回读 beat/角色/场景产物的像素尺寸并写回项目。
   *
   * 探测失败只记日志，生成结果与任务状态保持不变。
   * @param pipe - 当前任务的项目上下文。
   * @param force - 重新生成时刷新已记录尺寸。
   */
  protected async backfillMediaSizes(pipe: PipelineContext, force: boolean): Promise<void> {
    // 任务已取消时不再探测，避免取消后继续占用解码/进程资源。
    if (pipe.signal.aborted) return
    try {
      const updated = await recordProjectPixelSizes(this.workspaceDir, pipe.project, { force })
      if (updated === 0) return
      await pipe.save()
      pipe.log(`已回读 ${updated} 个产物的像素尺寸`)
    } catch (error) {
      pipe.log(`像素尺寸回读失败，生成结果保持不变：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
