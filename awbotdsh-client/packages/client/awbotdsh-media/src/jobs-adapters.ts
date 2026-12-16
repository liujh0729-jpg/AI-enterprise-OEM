import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JobEvents, JobHandle, JobId, JobRegistry, JobSpec, JobView } from '@deepseek-ai/dsh-jobs'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    drama: 'drama'
  }
}

/** Slice of `ctx.jobs` this module starts work through. */
export interface JobStarter {
  start(spec: JobSpec): JobId
  list(caller?: Parameters<JobRegistry['list']>[0]): JobView[]
  get(id: JobId, caller?: Parameters<JobRegistry['get']>[1]): JobView
  kill(id: JobId, caller?: Parameters<JobRegistry['kill']>[1], reason?: string): 'requested' | 'already-finished'
  attachController(name: string): () => void
  /**
   * Lifecycle stream of the registry. When the host exposes it, a project
   * registration ends exactly when its job leaves the visible set; a host
   * without it keeps registrations until the owning service is disposed.
   */
  readonly events?: JobEvents
}

/** One job projection plus the explicit project metadata this package recorded at submit time. */
export interface ProjectJobView extends JobView {
  /** Owning drama project recorded by {@link submitJob}; absent while unknown. */
  readonly projectId?: string
  /** True only when a submit-time registration named this job's project. */
  readonly projectIdKnown?: boolean
}

/**
 * Explicit jobId → projectId table owned by this adapter.
 *
 * The host `JobSpec` carries no project field, so a label is display text and
 * can never be parsed back into an owner. Registrations are written by
 * {@link submitJob} while the job starts and dropped when the registry reports
 * the job removed, so a restarted or unknown job stays unknown instead of
 * being guessed from its label.
 */
export class JobProjects {
  private readonly projects = new Map<string, string>()
  private unwatch: (() => void) | undefined

  /** Follow registry removals once; hosts without a lifecycle stream keep entries for the service lifetime. */
  watch(jobs: JobStarter): void {
    if (this.unwatch !== undefined) return
    const events = jobs.events
    if (events === undefined) return
    try {
      this.unwatch = events.subscribe({ owners: 'all' }, (event) => {
        if (event.type === 'removed') this.projects.delete(String(event.job.id))
      })
    } catch (error) {
      // A host without a usable lifecycle stream keeps registrations until the owning service is disposed.
      void error
    }
  }

  /** Record (or clear, for an empty project id) the project one submitted job works on. */
  remember(jobId: JobId | string, projectId: string): void {
    const project = projectId.trim()
    if (project === '') this.projects.delete(String(jobId))
    else this.projects.set(String(jobId), project)
  }

  /** Project recorded for a job id, or undefined when the job predates this table. */
  projectIdOf(jobId: JobId | string): string | undefined {
    return this.projects.get(String(jobId))
  }

  /** Drop one registration; returns whether there was one. */
  forget(jobId: JobId | string): boolean {
    return this.projects.delete(String(jobId))
  }

  /** Project one job view with its explicit metadata; an unregistered job is marked unknown. */
  view(job: JobView): ProjectJobView {
    const projectId = this.projects.get(String(job.id))
    return projectId === undefined ? { ...job, projectIdKnown: false } : { ...job, projectId, projectIdKnown: true }
  }
}

/** Model-facing label of one job, used to group the drama jobs a project started. */
export function jobLabel(job: JobView): string {
  return job.label
}

/** Progress, log and cancellation controls a job producer forwards to its work. */
export interface LegacyJobControls {
  signal: AbortSignal
  /** 注册表签发的任务 id；产物 provenance 需要它。 */
  jobId?: string
  progress(done: number, total: number, label: string): void
  log(line: string): void
}

/** Registry-issued id, owner and label of one submitted job, as legacy callers read it. */
export interface LegacyJob {
  id: JobId
  owner?: string
  kind: 'drama'
  type: string
  label: string
  status: 'running'
  createdAt: string
  updatedAt: string
  progress: { done: number; total: number; label: string }
  log: string[]
}

/**
 * One job as the panel reads it.
 *
 * The project id comes only from the explicit metadata attached by
 * {@link JobProjects.view}; the label is display text and is never parsed. A
 * job without a registration reports an empty `projectId` and
 * `projectIdKnown: false` instead of a guessed owner.
 * @param job - registry projection, optionally carrying explicit project metadata.
 */
export function jobSummary(job: JobView): Record<string, unknown> {
  const project = jobProjectIdOf(job) ?? ''
  return {
    id: job.id,
    projectId: project,
    projectIdKnown: project !== '',
    label: job.label,
    status: job.status,
    progress: job.progress ?? '',
    detail: job.detail ?? '',
    startedAt: job.startedAt,
    finishedAt: job.finishedAt ?? null,
  }
}

/** Explicit project metadata already attached to a projection, never read from its label. */
function jobProjectIdOf(job: JobView): string | undefined {
  const project = (job as ProjectJobView).projectId
  return project === undefined || project === '' ? undefined : project
}

export interface SubmitJobOptions {
  /** Owning session; omitted runs the job unowned and open to every caller. */
  readonly owner?: string
  readonly label: string
  /** Drama project the job works on; registered explicitly, never recovered from the label. */
  readonly projectId?: string
  /** Registry that owns the explicit jobId → projectId table. */
  readonly projects?: JobProjects
  readonly work: (controls: LegacyJobControls) => Promise<unknown>
}

/** Model-facing label of one job: `[projectId] label`, or the bare label for non-project work. Display only. */
export function jobLabelOf(projectId: string | undefined, label: string): string {
  return projectId ? `[${projectId}] ${label}` : label
}

/**
 * Project id still embedded in a legacy label written by {@link jobLabelOf}.
 * Display/back-compat only: new code reads ownership from {@link JobProjects}.
 */
export function projectIdOf(label: string): string | undefined {
  const match = /^\[([^\]]+)\] /.exec(label)
  return match?.[1]
}

/**
 * Run one long task through the harness registry so the model can see, wait on
 * and kill it and the user sees it in the task manager.
 * @param jobs - the registry, or null when the composition loads none.
 * @param options - owner, label, project registration and the work to run.
 * @returns the registry job as the legacy callers read it.
 */
export function submitJob(jobs: JobStarter | null, options: SubmitJobOptions): LegacyJob {
  if (jobs === null) throw new Error('后台任务不可用：当前宿主未加载任务管理服务（ctx.jobs）')
  const controller = new AbortController()
  const now = new Date().toISOString()
  const legacy: LegacyJob = {
    id: '' as JobId,
    ...(options.owner === undefined ? {} : { owner: options.owner }),
    kind: 'drama',
    type: options.label,
    label: options.label,
    status: 'running',
    createdAt: now,
    updatedAt: now,
    progress: { done: 0, total: 1, label: '准备中' },
    log: [],
  }
  const owner = options.owner as JobSpec['owner'] | undefined
  const label = jobLabelOf(options.projectId, options.label)
  const id = jobs.start({
    kind: 'drama',
    label,
    ...(owner === undefined ? {} : { owner }),
    run(job: JobHandle) {
      legacy.id = job.id
      const done = (async () => {
        try {
          const result = await options.work({
            signal: controller.signal,
            jobId: String(job.id),
            progress: (completed, total, label) => {
              legacy.progress = { done: completed, total: Math.max(1, total), label }
              legacy.updatedAt = new Date().toISOString()
              job.updateProgress(`${completed}/${Math.max(1, total)} ${label}`)
            },
            log: (line) => {
              legacy.log = [...legacy.log.slice(-200), line.slice(0, 2000)]
              legacy.updatedAt = new Date().toISOString()
              job.append(line, { channel: 'log' })
            },
          })
          return controller.signal.aborted
            ? { status: 'killed' as const, detail: '任务已取消' }
            : { status: 'completed' as const, result: JSON.stringify(result ?? null) }
        } catch (error) {
          if (controller.signal.aborted) return { status: 'killed' as const, detail: '任务已取消' }
          return { status: 'failed' as const, detail: error instanceof Error ? error.message : String(error) }
        }
      })()
      return {
        // The producer's outcome is already settled; the registry contract only requires a thenable.
        done: Promise.resolve(done),
        cancel: (reason?: string) => { controller.abort(new Error(reason ?? '用户取消')) },
      }
    },
  })
  legacy.id = id
  // The project is recorded against the registry-issued id, not parsed out of
  // the display label: later status/list reads must not depend on label text.
  if (options.projects !== undefined) {
    options.projects.watch(jobs)
    if (options.projectId !== undefined) options.projects.remember(id, options.projectId)
  }
  return legacy
}

/**
 * The owning session of one tool call, when the call runs for a live agent.
 * @param agent - the agent the tool executes on behalf of.
 * @returns its session id, or undefined outside an agent.
 */
export function ownerOf(agent: Agent | undefined): string | undefined {
  return agent?.id
}
