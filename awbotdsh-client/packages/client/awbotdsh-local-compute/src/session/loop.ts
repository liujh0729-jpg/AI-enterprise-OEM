/**
 * 接单执行循环：在 `accepting` 期间轮询平台任务，分派给执行器，
 * 并上报 started / finished / failed 事件与用量证据。
 *
 * - 并发受 `maxConcurrency` 限制，每个任务独立结算。
 * - 长任务执行期间按租约间隔续租；停止时取消在途任务并等待收尾。
 * - 只上报事实（结果、耗时、token 数），不计算任何积分。
 */
import { parseTask } from '../executor/parse.js'
import type { ComputeTask, RunHooks, TaskExecutor, TaskResult } from '../executor/types.js'
import type { EvidenceMeta, TaskCredential } from './evidence.js'
import type { PlatformClient, TaskEvent } from './platform.js'

/** 任务收尾时可附带的签名证据；没有 sidecar 时为空对象。 */
export interface TaskEvidence {
  readonly credential?: TaskCredential
  readonly evidenceMeta?: EvidenceMeta
  readonly proofSignature?: string
}

/**
 * 由已签名证据组装任务事件的附加字段。
 * @param signed - sidecar 返回的签名证据。
 * @returns 凭证、证据元数据与签名。
 */
export function evidenceFields(signed: { credential: TaskCredential; evidenceMeta: EvidenceMeta; proofSignature: string }): TaskEvidence {
  return { credential: signed.credential, evidenceMeta: signed.evidenceMeta, proofSignature: signed.proofSignature }
}

/** 循环依赖的最小平台面，便于测试替身。 */
export interface TaskSource {
  /** REST 拉取（未配置 Redis 通道时使用）。 */
  nextTask?(deviceId: string, signal?: AbortSignal): Promise<unknown | null>
  report(event: TaskEvent, signal?: AbortSignal): Promise<void>
  renewLease?(taskId: string, signal?: AbortSignal): Promise<void>
  cancel?(taskId: string, signal?: AbortSignal): Promise<void>
}

/** 循环的构造参数：全部按需读取，配置变化即时生效。 */
export interface LoopOptions {
  /** 当前已注册的设备 id。 */
  deviceId(): string
  /** 当前平台客户端；未就绪时返回 null。 */
  platform(): PlatformClient | TaskSource | null
  /** 按类别取执行器。 */
  executorFor(kind: string): TaskExecutor | undefined
  /** 并发上限。 */
  maxConcurrency(): number
  /** 轮询间隔，默认 5 秒。 */
  pollMs?: number
  /** 租约续期间隔，默认 60 秒。 */
  leaseMs?: number
  /** 任务事实回调：每个阶段一次，供界面记录。 */
  onTask?: (record: { taskId: string; kind: string; phase: 'started' | 'finished' | 'failed'; elapsedMs: number }) => void
  /**
   * 执行时传给执行器的观察钩子（原始往返落盘）；不需要时返回 undefined。
   */
  runHooks?: (task: ComputeTask) => RunHooks | undefined
  /**
   * 任务收尾时生成签名证据（可选）：返回的凭证、证据与签名随 finished / failed 事件上报。
   * 失败或超时不能阻断事件上报，循环把它当作空证据处理。
   */
  evidenceFor?: (task: ComputeTask, result: TaskResult) => Promise<TaskEvidence>
  /**
   * Redis 任务通道（取代双向流）：配置后任务从队列消费而不是 REST 拉取；
   * 结果同时通过 `platform().report` 与通道回写。未配置时保持原 REST 行为。
   */
  channel?: () => { next(timeoutSecs: number, signal?: AbortSignal): Promise<string | null>; publishResult(assignmentId: string, message: unknown): Promise<void> } | null
  /** 队列消息不是合法任务时回调（已截断的原文），供日志记录；消息已被丢弃。 */
  onInvalidTask?: (raw: string) => void
}

/** 把队列消息解析成 JSON；非 JSON 返回 undefined（由调用方丢弃）。 */
function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/** 可中止的等待：中止时立即返回，不残留定时器。 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(finish, ms)
    function finish(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    signal.addEventListener('abort', finish, { once: true })
  })
}

/** 一次运行中的接单循环；`start` 幂等，`stop` 等待在途任务收尾。 */
export class AcceptanceLoop {
  private controller: AbortController | null = null
  private readonly running = new Set<Promise<void>>()
  private drained: Promise<void> | null = null

  constructor(private readonly options: LoopOptions) {}

  /** 是否正在运行。 */
  get active(): boolean {
    return this.controller !== null
  }

  /** 开始轮询；已在运行时为空操作。 */
  start(): void {
    if (this.controller) return
    const controller = new AbortController()
    this.controller = controller
    this.drained = this.poll(controller.signal)
  }

  /** 中止轮询并等待在途任务结束。 */
  async stop(): Promise<void> {
    this.controller?.abort()
    this.controller = null
    await this.drained?.catch(() => undefined)
    this.drained = null
    await Promise.allSettled([...this.running])
  }

  private async poll(signal: AbortSignal): Promise<void> {
    const pollMs = this.options.pollMs ?? 5_000
    while (!signal.aborted) {
      const platform = this.options.platform()
      const deviceId = this.options.deviceId()
      if (!platform || !deviceId) {
        await sleep(pollMs, signal)
        continue
      }
      if (this.running.size >= this.options.maxConcurrency()) {
        await sleep(pollMs, signal)
        continue
      }
      let task: ReturnType<typeof parseTask>
      try {
        const channel = this.options.channel?.()
        if (channel) {
          // Redis 通道：阻塞消费一条任务；消息按 JSON 严格解析，非法消息直接丢弃。
          const raw = await channel.next(5, signal)
          task = raw === null ? null : parseTask(safeJson(raw))
          if (raw !== null && !task) this.options.onInvalidTask?.(raw.slice(0, 200))
        } else if (typeof (platform as TaskSource).nextTask === 'function') {
          task = parseTask(await (platform as TaskSource).nextTask!(deviceId, signal))
        } else {
          // 既没有 Redis 通道也没有 REST 拉取：等待后再试，不忙转。
          await sleep(pollMs, signal)
          continue
        }
      } catch {
        // 拉取失败（网络、平台瞬时错误）不终止循环；下一轮重试。
        await sleep(pollMs, signal)
        continue
      }
      if (!task) {
        await sleep(pollMs, signal)
        continue
      }
      const executor = this.options.executorFor(task.kind)
      if (!executor) {
        await this.reportQuietly(platform, { taskId: task.id, phase: 'failed', evidenceMs: 0, detail: { error: '不支持的任务类别' } }, signal)
        continue
      }
      const job = this.execute(platform, task, executor, signal)
        .catch(() => undefined)
        .finally(() => { this.running.delete(job) })
      this.running.add(job)
    }
  }

  private async execute(
    platform: TaskSource,
    task: ComputeTask,
    executor: TaskExecutor,
    signal: AbortSignal,
  ): Promise<void> {
    const taskId = task.id
    await this.reportQuietly(platform, { taskId, phase: 'started', evidenceMs: 0 }, signal)
    this.options.onTask?.({ taskId, kind: task.kind, phase: 'started', elapsedMs: 0 })
    // 任务在自己的中止信号里执行：循环停止时中止，续租同时按间隔进行。
    const taskController = new AbortController()
    const onLoopAbort = (): void => { taskController.abort() }
    signal.addEventListener('abort', onLoopAbort, { once: true })
    const lease = this.renewWhile(platform, taskId, taskController.signal)
    const result = await executor.run(task, taskController.signal, this.options.runHooks?.(task))
    taskController.abort()
    await lease
    signal.removeEventListener('abort', onLoopAbort)
    const phase = result.ok ? 'finished' : 'failed'
    this.options.onTask?.({ taskId, kind: task.kind, phase, elapsedMs: result.usage.elapsedMs })
    // 证据生成失败不改变任务事实：没有签名证据时照常上报事件，平台按无证据处理。
    const evidence = await this.options.evidenceFor?.(task, result).catch((): TaskEvidence => ({})) ?? {}
    const event: TaskEvent = {
      taskId,
      phase,
      evidenceMs: result.usage.elapsedMs,
      ...evidence,
      detail: {
        usage: result.usage,
        ...(result.ok ? {} : { error: result.error ?? '' }),
      },
    }
    await this.reportQuietly(platform, event, signal)
    // Redis 通道：同一事件也回写到结果键，供平台消费。
    await this.options.channel?.()?.publishResult(taskId, event).catch(() => undefined)
  }

  /** 任务执行期间按租约间隔续租；平台不提供续租时立即返回。 */
  private async renewWhile(platform: TaskSource, taskId: string, signal: AbortSignal): Promise<void> {
    if (!platform.renewLease) return
    const leaseMs = this.options.leaseMs ?? 60_000
    while (!signal.aborted) {
      await sleep(leaseMs, signal)
      if (signal.aborted) return
      await platform.renewLease(taskId).catch(() => undefined)
    }
  }

  /** 上报失败不打断循环：平台短暂不可用由下一轮任务状态兜底。 */
  private async reportQuietly(platform: TaskSource, event: TaskEvent, signal: AbortSignal): Promise<void> {
    await platform.report(event, signal).catch(() => undefined)
  }
}
