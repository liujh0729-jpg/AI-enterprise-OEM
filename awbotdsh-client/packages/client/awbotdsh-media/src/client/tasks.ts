/**
 * 任务状态传输：{@link subscribeJobEvents} 优先走 SSE（`/jobs/{id}/events`），
 * 浏览器不支持、连接打不开或断线时自动降级到 {@link pollTask} 的轮询兜底。
 * 工具页的任务列表跟踪与编辑器的 AI 任务等待都以它为主通道；
 * {@link pollTask} / {@link pollUntil} 只作为降级轮询与列表同步实现保留。
 *
 * 行为约定与原生工具页一致：立即拉取一次，此后按间隔轮询；拿到终态立即停止；
 * 停止函数清掉定时器并中止在途请求，组件卸载时直接作为 effect 清理函数使用。
 *
 * 终态只回调一次：SSE 事件与兜底轮询共用同一个 `settled` 闸门，后到的一路直接丢弃。
 */
import type { JobStatus } from '../contract/job.js'
import { isJobStatus, isTerminalStatus } from '../contract/job.js'
import { API_PATHS } from './api/paths.js'
import { getJson } from './http.js'

/** 默认轮询间隔，与工具页任务列表保持 2s。 */
export const POLL_INTERVAL_MS = 2000

/** 轮询停止原因；`aborted` 同时覆盖外部取消与调用方的停止函数。 */
export type PollStopReason = 'terminal' | 'timeout' | 'aborted'

/** {@link pollTask} 的配置。 */
export interface PollTaskOptions<T> {
  /** 拉取一次快照；`signal` 在停止时触发，可传给 fetch。 */
  readonly fetch: (signal: AbortSignal) => Promise<T>
  /** 每次成功拉取后回调；终态的那一次也会回调。 */
  readonly onData: (data: T) => void
  /** 判断是否已到终态；返回 true 后不再调度下一次。 */
  readonly isTerminal?: (data: T) => boolean
  /** 失败回调；省略时静默继续轮询（工具页失败不打断表单编辑）。 */
  readonly onError?: (error: unknown) => void
  /** 轮询间隔，默认 {@link POLL_INTERVAL_MS}。 */
  readonly intervalMs?: number
  /** 超时毫秒数；到达后停止轮询。省略表示一直轮询到停止或终态。 */
  readonly timeoutMs?: number
  /** 外部取消信号；与返回的停止函数等价。 */
  readonly signal?: AbortSignal
  /** 停止回调；只调用一次，`terminal` 表示由终态结束。 */
  readonly onStop?: (reason: PollStopReason) => void
}

/**
 * 启动轮询。
 * @param options - 拉取函数与回调。
 * @returns 停止函数；重复调用无副作用，可安全用作 effect 清理。
 */
export function pollTask<T>(options: PollTaskOptions<T>): () => void {
  const controller = new AbortController()
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  /** `stopped` 只在 `finish()` 里写入；闭包写入逃过静态分析，守卫统一经这个读函数。 */
  const isStopped = (): boolean => stopped

  const finish = (reason: PollStopReason): void => {
    if (stopped) return
    stopped = true
    options.signal?.removeEventListener('abort', stop)
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (timeoutTimer !== null) {
      clearTimeout(timeoutTimer)
      timeoutTimer = null
    }
    if (!controller.signal.aborted) controller.abort()
    options.onStop?.(reason)
  }

  const stop = (): void => { finish('aborted') }

  const schedule = (): void => {
    if (stopped) return
    timer = setTimeout(() => {
      timer = null
      void tick()
    }, intervalMs)
  }

  const tick = async (): Promise<void> => {
    if (stopped) return
    try {
      const data = await options.fetch(controller.signal)
      if (isStopped()) return
      options.onData(data)
      if (options.isTerminal?.(data) === true) {
        finish('terminal')
        return
      }
    } catch (error) {
      if (isStopped() || controller.signal.aborted) return
      options.onError?.(error)
      // onError 可能直接停止轮询（例如等终态时失败即结论）。
      if (isStopped()) return
    }
    schedule()
  }

  options.signal?.addEventListener('abort', stop, { once: true })
  if (options.signal?.aborted === true) {
    stop()
    return stop
  }
  if (options.timeoutMs !== undefined) {
    timeoutTimer = setTimeout(() => {
      timeoutTimer = null
      finish('timeout')
    }, options.timeoutMs)
  }
  void tick()
  return stop
}

/** {@link pollUntil} 因超时或取消结束时抛出的错误。 */
export class PollStoppedError extends Error {
  readonly reason: 'timeout' | 'aborted'

  constructor(reason: 'timeout' | 'aborted', message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'PollStoppedError'
    this.reason = reason
  }
}

/**
 * 拒绝理由必须是 `Error`；`PollTaskOptions.onError` 拿到的是 `unknown`。
 * @param cause - 拉取失败时抛出的原始值。
 * @returns 原始错误本身，或包一层并把原始值挂在 `cause` 上的错误。
 */
function rejectionError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause), { cause })
}

/** {@link pollUntil} 的配置；`fetch` 与间隔语义同 {@link pollTask}。 */
export interface PollUntilOptions<T> {
  readonly fetch: (signal: AbortSignal) => Promise<T>
  /** 终态判定；命中即返回该次快照。 */
  readonly isTerminal: (data: T) => boolean
  /** 每次成功拉取后回调；终态的那一次也会回调。 */
  readonly onData?: (data: T) => void
  readonly intervalMs?: number
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

/**
 * 轮询到终态并返回终态快照。
 *
 * 与 {@link pollTask} 共用同一套定时、超时与取消；区别是这里把“到达终态”
 * 变成 promise 的成功，把超时/取消变成 {@link PollStoppedError}，把一次拉取
 * 失败变成 promise 的失败（等结论的调用方要立刻知道失败）。
 * @param options - 拉取函数与终态判定。
 * @returns 命中终态的那次快照。
 */
export function pollUntil<T>(options: PollUntilOptions<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    // 等结论时一次拉取失败就是结论：先落定 promise，再用内部信号停掉轮询。
    const cancel = new AbortController()
    let settled = false
    const settle = (run: () => void): void => {
      if (settled) return
      settled = true
      options.signal?.removeEventListener('abort', forwardAbort)
      run()
    }
    const forwardAbort = (): void => { cancel.abort(options.signal?.reason) }
    options.signal?.addEventListener('abort', forwardAbort, { once: true })
    if (options.signal?.aborted === true) forwardAbort()
    pollTask<T>({
      fetch: options.fetch,
      signal: cancel.signal,
      ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      onData: (data) => {
        options.onData?.(data)
        if (options.isTerminal(data)) settle(() => { resolve(data) })
      },
      onError: (error) => {
        settle(() => { reject(rejectionError(error)) })
        cancel.abort()
      },
      onStop: (reason) => {
        if (reason === 'terminal') return
        const message = reason === 'timeout' ? '轮询超时' : '轮询已取消'
        settle(() => { reject(new PollStoppedError(reason, message, options.signal?.reason)) })
      },
    })
  })
}

/** 事件载荷里的失败摘要；码是稳定字符串，不是契约错误码枚举。 */
export interface JobEventError {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
}

/** 一帧任务事件：与 `GET /jobs/{id}/events` 的 `data:` 完全同形。 */
export interface JobEventSnapshot {
  readonly jobId: string
  readonly status: JobStatus
  readonly progress: string
  readonly error?: JobEventError
}

/** {@link subscribeJobEvents} 的回调；终态只走 `onTerminal` 一次。 */
export interface SubscribeJobEventsHandlers {
  /** 每次观察到的状态（含终态那一次）；载荷未变化时不会重复回调。 */
  readonly onUpdate?: (snapshot: JobEventSnapshot) => void
  /** 终态回调；SSE 与轮询兜底共用同一个闸门，只会触发一次。 */
  readonly onTerminal?: (snapshot: JobEventSnapshot) => void
  /** SSE 载荷解析失败或兜底轮询单次失败；不影响后续重试。 */
  readonly onError?: (error: unknown) => void
  /** 从 SSE 降到轮询时回调一次，便于界面标注“已降级”。 */
  readonly onFallback?: (reason?: unknown) => void
  /** 兜底轮询的快照读取；省略时读 `GET /jobs/{id}`。 */
  readonly poll?: (signal: AbortSignal) => Promise<JobEventSnapshot>
  /** 兜底轮询间隔，默认 {@link POLL_INTERVAL_MS}。 */
  readonly pollIntervalMs?: number
  /**
   * 已知的最后一个事件 id；带上时服务端先重放其后的持久化事件再订阅。
   * 重连（EventSource 自动重连）由浏览器回传 `Last-Event-ID`，这里只负责首次续传。
   */
  readonly lastEventId?: string
  /** 外部取消信号；与返回的停止函数等价。 */
  readonly signal?: AbortSignal
}

/** SSE 订阅的契约事件名；终态判定只信载荷 `status`，不依赖事件名。 */
const JOB_STREAM_EVENTS = [
  'job.queued',
  'job.started',
  'job.progressed',
  'job.succeeded',
  'job.failed',
  'job.cancelled',
] as const

/** 浏览器是否发过 `Last-Event-ID`（`EventSource` 重连时由浏览器补 header）。 */
type JobEventMessage = MessageEvent & { lastEventId?: string }

/** 只依赖 EventSource 里我们真正用到的部分，便于替换与降级。 */
type JobEventSource = Pick<EventSource, 'readyState' | 'close' | 'addEventListener'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 校验一帧线上载荷；形状不对返回 null，坏帧不影响整条流。 */
function toJobSnapshot(jobId: string, value: unknown): JobEventSnapshot | null {
  if (!isRecord(value) || !isJobStatus(value.status)) return null
  const progress = typeof value.progress === 'string' ? value.progress : ''
  const raw = isRecord(value.error) ? value.error : null
  const error: JobEventError | undefined = raw !== null && typeof raw.message === 'string'
    ? {
      code: typeof raw.code === 'string' && raw.code ? raw.code : 'PROVIDER_ERROR',
      message: raw.message,
      retryable: raw.retryable === true,
    }
    : undefined
  return { jobId, status: value.status, progress, ...(error === undefined ? {} : { error }) }
}

/** 兜底轮询默认读 `GET /jobs/{id}`；`data` 形状与事件载荷一致。 */
async function fetchJobSnapshot(jobId: string, signal: AbortSignal): Promise<JobEventSnapshot> {
  const body = await getJson<{ data?: unknown }>(API_PATHS.job(jobId), { signal })
  const snapshot = toJobSnapshot(jobId, isRecord(body) ? body.data : undefined)
  if (snapshot === null) throw new Error(`任务 ${jobId} 状态不可读`)
  return snapshot
}

/**
 * 订阅一个任务的状态：优先 SSE，失败/不支持自动降级轮询。
 *
 * SSE 走服务端推送（不产生浏览器轮询）；`EventSource` 不存在、构造抛错、
 * 打开前失败或连接彻底关闭时，降级为 {@link pollTask} 读 `GET /jobs/{id}`。
 * 两条路径共用终态闸门，终态只会回调一次；SSE 成功建立后由 EventSource 自己重连，
 * 我们不在首次事件后继续兜底，避免同一任务的两份轮询。
 * @param jobId - 任务 ID。
 * @param handlers - 回调、兜底读取与取消信号。
 * @returns 停止函数；重复调用无副作用，可安全用作 effect 清理。
 */
export function subscribeJobEvents(jobId: string, handlers: SubscribeJobEventsHandlers = {}): () => void {
  const control = new AbortController()
  let stopped = false
  let settled = false
  let opened = false
  let fellBack = false
  let source: JobEventSource | null = null
  let stopPoll: (() => void) | null = null
  /** 已交付的最大事件 id；重放/重连的旧事件据此丢弃，终态不会二次回调。 */
  let lastSeenId = handlers.lastEventId ?? ''

  const closeSource = (): void => {
    const stream = source
    source = null
    if (stream !== null) {
      try {
        stream.close()
      } catch {
        // 关闭失败没有可恢复动作：连接已经在断开路径上。
      }
    }
  }

  const stop = (): void => {
    if (stopped) return
    stopped = true
    handlers.signal?.removeEventListener('abort', stop)
    closeSource()
    const poll = stopPoll
    stopPoll = null
    poll?.()
    if (!control.signal.aborted) control.abort()
  }

  const settle = (snapshot: JobEventSnapshot): void => {
    if (settled || stopped) return
    settled = true
    handlers.onTerminal?.(snapshot)
    stop()
  }

  const update = (snapshot: JobEventSnapshot): void => {
    if (stopped || settled) return
    handlers.onUpdate?.(snapshot)
    if (isTerminalStatus(snapshot.status)) settle(snapshot)
  }

  const startPoll = (): void => {
    if (stopped || settled) return
    const fetchSnapshot = handlers.poll ?? ((signal: AbortSignal) => fetchJobSnapshot(jobId, signal))
    stopPoll = pollTask<JobEventSnapshot>({
      fetch: fetchSnapshot,
      isTerminal: snapshot => isTerminalStatus(snapshot.status),
      onData: (snapshot) => { update(snapshot) },
      onError: (error) => { handlers.onError?.(error) },
      signal: control.signal,
      ...(handlers.pollIntervalMs === undefined ? {} : { intervalMs: handlers.pollIntervalMs }),
    })
  }

  const fallback = (reason?: unknown): void => {
    if (stopped || settled || fellBack) return
    fellBack = true
    closeSource()
    handlers.onFallback?.(reason)
    startPoll()
  }

  if (handlers.signal?.aborted === true) {
    stop()
    return stop
  }
  const ctor = (globalThis as typeof globalThis & { EventSource?: typeof EventSource }).EventSource
  if (typeof ctor !== 'function') {
    fallback()
    return stop
  }

  let stream: JobEventSource
  try {
    const resumed = handlers.lastEventId?.trim()
    const url = resumed ? `${API_PATHS.jobEvents(jobId)}?lastEventId=${encodeURIComponent(resumed)}` : API_PATHS.jobEvents(jobId)
    stream = new ctor(url)
  } catch (error) {
    fallback(error)
    return stop
  }
  source = stream

  /** 事件 id 是否已经被交付过；两段都是数字时按数值比较，否则只认完全相等。 */
  const isStale = (id: string): boolean => {
    if (!id) return false
    if (!lastSeenId) return false
    const next = Number(id)
    const seen = Number(lastSeenId)
    return Number.isFinite(next) && Number.isFinite(seen) ? next <= seen : id === lastSeenId
  }

  const consume = (event: MessageEvent): void => {
    const lastEventId = (event as JobEventMessage).lastEventId
    const eventId = typeof lastEventId === 'string' ? lastEventId : ''
    if (isStale(eventId)) return
    let parsed: unknown
    try {
      parsed = JSON.parse(typeof event.data === 'string' ? event.data : '')
    } catch (error) {
      handlers.onError?.(error)
      return
    }
    const snapshot = toJobSnapshot(jobId, parsed)
    if (snapshot === null) return
    opened = true
    if (eventId) lastSeenId = eventId
    update(snapshot)
  }
  for (const name of JOB_STREAM_EVENTS) stream.addEventListener(name, consume)
  stream.addEventListener('error', () => {
    if (stopped || settled) return
    // 打开前失败（404、被拒）或已彻底关闭才降级；其余交给 EventSource 自己重连。
    if (!opened || stream.readyState === 2) fallback(new Error('任务事件流已断开'))
  })

  handlers.signal?.addEventListener('abort', stop, { once: true })
  return stop
}
