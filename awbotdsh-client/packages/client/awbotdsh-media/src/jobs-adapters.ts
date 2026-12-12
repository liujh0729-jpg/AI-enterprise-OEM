import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JobHandle, JobId, JobRegistry, JobSpec, JobView } from '@deepseek-ai/dsh-jobs'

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
}

/** Model-facing label of one job, used to group the drama jobs a project started. */
export function jobLabel(job: JobView): string {
  return job.label
}

/** Progress, log and cancellation controls a job producer forwards to its work. */
export interface LegacyJobControls {
  signal: AbortSignal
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

/** One job as the panel reads it, with the project id recovered from its label. */
export function jobSummary(job: JobView): Record<string, unknown> {
  return {
    id: job.id,
    projectId: projectIdOf(job.label) ?? '',
    label: job.label,
    status: job.status,
    progress: job.progress ?? '',
    detail: job.detail ?? '',
    startedAt: job.startedAt,
    finishedAt: job.finishedAt ?? null,
  }
}

export interface SubmitJobOptions {
  /** Owning session; omitted runs the job unowned and open to every caller. */
  readonly owner?: string
  readonly label: string
  /** Drama project the job works on; encoded in the label so the task manager can group it. */
  readonly projectId?: string
  readonly work: (controls: LegacyJobControls) => Promise<unknown>
}

/** Model-facing label of one job: `[projectId] label`, or the bare label for non-project work. */
export function jobLabelOf(projectId: string | undefined, label: string): string {
  return projectId ? `[${projectId}] ${label}` : label
}

/** Project id encoded in a job label by {@link jobLabelOf}, or undefined. */
export function projectIdOf(label: string): string | undefined {
  const match = /^\[([^\]]+)\] /.exec(label)
  return match?.[1]
}

/**
 * Run one long task through the harness registry so the model can see, wait on
 * and kill it and the user sees it in the task manager.
 * @param jobs - the registry, or null when the composition loads none.
 * @param options - owner, label and the work to run.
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
