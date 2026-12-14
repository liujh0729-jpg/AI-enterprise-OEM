/**
 * `/api/creation/v1/jobs/{id}/events` 的 SSE 传输（ARCHITECTURE.md §4.4、§5.1、§5.3）。
 *
 * 只做传输，不改 Job 存储模型：按 `intervalMs` 在**服务端**读取一次既有
 * `service.status`（浏览器不轮询），把宿主任务视图映射成契约状态，用契约
 * 事件名（`job.queued` / `job.started` / `job.progressed` / 终态过去式）推送；
 * 载荷只有 jobId/status/progress/error 摘要。
 *
 * - **先日志后发送**：每帧先经 `JobEventLog.append` 落盘拿到单调 id，再写
 *   `id:`/`event:`/`data:`；落盘失败的那一帧不发送；
 * - **同进程共享**：同一 job 的所有订阅者共享一个轮询器与一条 id 序列，
 *   最后一个订阅者离开或终态后停表；
 * - **Last-Event-ID**：header 或 `?lastEventId=` 命中时先重放已持久化事件再订阅；
 *   未带 id 时只补发最新一帧当前状态；
 * - 终态（succeeded/failed/cancelled）事件写出后立即结束连接；
 * - 状态没变化时不重复写日志/事件，静默到 `heartbeatMs` 才写注释心跳；
 * - 客户端断连（`res` 的 `close`/`error`）与正常结束共用同一条清理路径。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  isTerminalStatus,
  JOB_STATUS_EVENT,
  type JobEventName,
  type JobStatus,
} from '../contract/job.js'
import { JobEventLog, type JobEventErrorSummary, type JobEventLogEntry } from '../jobs/event-log.js'

export type { JobEventErrorSummary } from '../jobs/event-log.js'

/** 服务端读取任务视图的最小接口（`CreationService.status` 满足它）。 */
export interface JobStatusReader {
  status(projectId?: string, jobId?: string): Record<string, unknown>
}

/** 一帧事件载荷：契约要求的 ID 与必要摘要。 */
export interface JobEventSnapshot {
  readonly jobId: string
  readonly status: JobStatus
  readonly progress: string
  readonly error?: JobEventErrorSummary
}

/** 服务端读取间隔；浏览器侧的现有轮询是 2s，这里按 1s 收敛。 */
export const JOB_EVENT_INTERVAL_MS = 1000

/** 状态静默时的心跳间隔；注释行不进入事件回调。 */
export const JOB_EVENT_HEARTBEAT_MS = 15_000

/** 进度/错误文本的展示上限，避免把整段日志塞进事件。 */
const SUMMARY_LIMIT = 400

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 错误/进度文本里不得出现本机绝对路径；命中盘符或 POSIX 绝对路径时替换为 `<path>`。
 * 与 v1 错误包络共用同一条脱敏规则。
 */
export function scrub(message: string): string {
  return message
    .replace(/[A-Za-z]:[\\/][^\s'"`，。；、）]*/gu, '<path>')
    .replace(/(^|[\s(（'"`])\/[^\s'"`，。；、）]*/gu, '$1<path>')
}

/**
 * 宿主任务状态 → 契约状态。
 * 宿主没有 queued，`stopping` 表示取消仍在收尾，对外都仍是 `running`。
 */
export function contractStatusOf(status: unknown): JobStatus {
  if (status === 'completed') return 'succeeded'
  if (status === 'failed') return 'failed'
  if (status === 'killed') return 'cancelled'
  return 'running'
}

/**
 * 契约状态 → 契约事件名，绝不发契约外的事件。
 * 终态直接用 `JOB_STATUS_EVENT` 的过去式；非终态只有 `job.queued` 与 `job.progressed`。
 */
export function jobStreamEventName(status: JobStatus): JobEventName {
  if (status === 'queued') return 'job.queued'
  if (isTerminalStatus(status)) return JOB_STATUS_EVENT[status]
  return 'job.progressed'
}

/**
 * 把手里的任务行裁成事件载荷：只保留 jobId/status/progress/error 摘要。
 * @param jobId - 路径里的任务 id（任务行缺 id 时也以路径为准）。
 * @param job - `service.status` 返回的任务视图。
 * @returns 可直接序列化进 `data:` 的载荷。
 */
export function jobEventSnapshot(jobId: string, job: Record<string, unknown>): JobEventSnapshot {
  const status = contractStatusOf(job.status)
  const progress = typeof job.progress === 'string' ? scrub(job.progress).slice(0, SUMMARY_LIMIT) : ''
  const detail = typeof job.detail === 'string' ? scrub(job.detail).slice(0, SUMMARY_LIMIT) : ''
  // 宿主视图不保留结构化 Job.error，只能从终态原因拼出摘要；码是稳定字符串而非契约错误码。
  const error: JobEventErrorSummary | undefined =
    status === 'failed'
      ? { code: 'JOB_FAILED', message: detail || '任务失败', retryable: false }
      : status === 'cancelled'
        ? { code: 'JOB_CANCELLED', message: detail || '任务已取消', retryable: false }
        : undefined
  return { jobId, status, progress, ...(error === undefined ? {} : { error }) }
}

/** 读一次任务行；注册表未加载、id 未知或行不是对象都返回 undefined。 */
function jobOf(read: JobStatusReader, jobId: string): Record<string, unknown> | undefined {
  const result = read.status(undefined, jobId)
  const job = isRecord(result) ? result.job : undefined
  return isRecord(job) ? job : undefined
}

const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
  'x-content-type-options': 'nosniff',
} as const

/** 一个 SSE 连接；写失败即视为断连。 */
interface Subscriber {
  readonly res: ServerResponse
  readonly req: IncomingMessage
  lastWriteAt: number
  closed: boolean
  readonly onDisconnect: () => void
  write(text: string): boolean
  end(): void
}

/** 一个 job 的共享通道：一个轮询器、一条 id 序列、多个订阅者。 */
interface JobChannel {
  readonly jobId: string
  readonly subscribers: Set<Subscriber>
  timer: ReturnType<typeof setTimeout> | null
  /** 最近一次已落盘事件的 id；空串表示还没有历史。 */
  lastEventId: string
  /** 最近一次已落盘快照的签名，用于抑制重复事件。 */
  lastSignature: string
  terminal: boolean
}

/** {@link JobEventHub.stream} 的入参。 */
export interface JobEventStreamRequest {
  readonly jobId: string
  readonly req: IncomingMessage
  readonly res: ServerResponse
  /** 回显在 `x-request-id` 头里，便于把断连日志对回请求。 */
  readonly requestId: string
  /** `Last-Event-ID`（header 或 query）；空值表示不重放，只补发当前状态。 */
  readonly lastEventId?: string | null
}

/** {@link createJobEventHub} 的配置。 */
export interface JobEventHubOptions {
  /** 任务视图来源；每拍在服务端调用一次，同 job 共享。 */
  readonly read: JobStatusReader
  /** append-only 事件日志；先落盘再发送。 */
  readonly log: JobEventLog
  readonly intervalMs?: number
  readonly heartbeatMs?: number
}

/** 任务事件 hub：同进程同 job 共享日志、轮询器与 id 序列。 */
export interface JobEventHub {
  /**
   * 接管一条事件流。
   * @param request - 路径 id、请求/响应与 `Last-Event-ID`。
   * @returns 是否已接管响应（false 表示任务不存在，响应未被触碰）。
   */
  stream(request: JobEventStreamRequest): boolean
  /** 当前订阅者数；测试与清理用。 */
  subscriberCount(jobId: string): number
  /** 结束所有连接并停表；日志保留。 */
  close(): void
}

/**
 * 创建共享事件 hub。
 *
 * 每个 job 一条 {@link JobChannel}：第一条连接建立通道并从日志恢复签名，
 * 之后所有连接复用同一轮询与同一 id；最后一个订阅者离开或终态时停表。
 */
export function createJobEventHub(options: JobEventHubOptions): JobEventHub {
  const intervalMs = options.intervalMs ?? JOB_EVENT_INTERVAL_MS
  const heartbeatMs = options.heartbeatMs ?? JOB_EVENT_HEARTBEAT_MS
  const channels = new Map<string, JobChannel>()
  let closed = false

  const frameOf = (entry: JobEventLogEntry): string =>
    `id: ${entry.id}\nevent: ${entry.name}\ndata: ${JSON.stringify(entry.payload)}\n\n`

  const dropChannel = (channel: JobChannel): void => {
    if (channel.timer !== null) {
      clearTimeout(channel.timer)
      channel.timer = null
    }
    channels.delete(channel.jobId)
  }

  /** 追加一帧到日志并更新通道签名；内容未变化时返回 null。 */
  const record = (channel: JobChannel, snapshot: JobEventSnapshot): JobEventLogEntry | null => {
    const signature = JSON.stringify(snapshot)
    if (signature === channel.lastSignature) return null
    const entry = options.log.append(channel.jobId, jobStreamEventName(snapshot.status), snapshot)
    channel.lastSignature = signature
    channel.lastEventId = entry.id
    return entry
  }

  const broadcast = (channel: JobChannel, entry: JobEventLogEntry): void => {
    const frame = frameOf(entry)
    for (const subscriber of [...channel.subscribers]) {
      if (!subscriber.write(frame)) channel.subscribers.delete(subscriber)
    }
  }

  const endSubscriber = (subscriber: Subscriber): void => {
    subscriber.closed = true
    subscriber.res.off('close', subscriber.onDisconnect)
    subscriber.res.off('error', subscriber.onDisconnect)
    subscriber.req.off('close', subscriber.onDisconnect)
    if (subscriber.res.writableEnded) return
    try {
      subscriber.res.end()
    } catch {
      subscriber.res.destroy()
    }
  }

  const endChannel = (channel: JobChannel): void => {
    for (const subscriber of [...channel.subscribers]) endSubscriber(subscriber)
    channel.subscribers.clear()
    dropChannel(channel)
  }

  const schedule = (channel: JobChannel): void => {
    if (closed || channel.terminal || channel.timer !== null || channel.subscribers.size === 0) return
    channel.timer = setTimeout(() => {
      channel.timer = null
      tick(channel)
    }, intervalMs)
  }

  /** 一拍：状态变化才落盘+广播，静默到期给每个订阅者写心跳，终态收尾。 */
  const tick = (channel: JobChannel): void => {
    if (closed || channel.terminal) return
    if (channel.subscribers.size === 0) {
      dropChannel(channel)
      return
    }
    let job: Record<string, unknown> | undefined
    try {
      job = jobOf(options.read, channel.jobId)
    } catch {
      // 读取失败只丢这一拍，下一拍重试；SSE 连接本身不因此中断。
      job = undefined
    }
    if (job !== undefined) {
      const snapshot = jobEventSnapshot(channel.jobId, job)
      let entry: JobEventLogEntry | null = null
      try {
        entry = record(channel, snapshot)
      } catch {
        // 日志写失败：这一帧不发送，保留连接等下一拍。
        entry = null
      }
      if (entry !== null) broadcast(channel, entry)
      if (isTerminalStatus(snapshot.status)) {
        channel.terminal = true
        endChannel(channel)
        return
      }
    }
    const now = Date.now()
    for (const subscriber of [...channel.subscribers]) {
      if (now - subscriber.lastWriteAt >= heartbeatMs && !subscriber.write(': ping\n\n')) {
        channel.subscribers.delete(subscriber)
      }
    }
    schedule(channel)
  }

  /** 建立/复用通道：首次从日志恢复签名与 id，避免重连后重复落盘。 */
  const channelOf = (jobId: string): JobChannel => {
    const existing = channels.get(jobId)
    if (existing !== undefined) return existing
    const latest = options.log.latest(jobId)
    const channel: JobChannel = {
      jobId,
      subscribers: new Set(),
      timer: null,
      lastEventId: latest?.id ?? '',
      lastSignature: latest === undefined ? '' : JSON.stringify(latest.payload),
      terminal: false,
    }
    channels.set(jobId, channel)
    return channel
  }

  const subscriberOf = (request: JobEventStreamRequest): Subscriber => {
    const { req, res } = request
    const subscriber: Subscriber = {
      res,
      req,
      lastWriteAt: Date.now(),
      closed: false,
      onDisconnect: () => {
        subscriber.closed = true
        res.off('close', subscriber.onDisconnect)
        res.off('error', subscriber.onDisconnect)
        req.off('close', subscriber.onDisconnect)
        const channel = channels.get(request.jobId)
        if (channel === undefined) return
        channel.subscribers.delete(subscriber)
        // 最后一个订阅者离开就停表；日志保留，后续 Last-Event-ID 仍可重放。
        if (channel.subscribers.size === 0) dropChannel(channel)
      },
      write(text: string): boolean {
        if (subscriber.closed || res.writableEnded) return false
        try {
          res.write(text)
          subscriber.lastWriteAt = Date.now()
          return true
        } catch {
          subscriber.onDisconnect()
          return false
        }
      },
      end(): void {
        endSubscriber(subscriber)
      },
    }
    return subscriber
  }

  return {
    stream(request) {
      if (closed) return false
      const { jobId, req, res } = request
      const initialJob = jobOf(options.read, jobId)
      if (initialJob === undefined) return false

      res.writeHead(200, { ...SSE_HEADERS, 'x-request-id': request.requestId })
      // 宿主可能包一层代理；有 flushHeaders 就立刻把头推出去，否则靠首次 write 触发。
      const flushHeaders = (res as { flushHeaders?: () => void }).flushHeaders
      flushHeaders?.call(res)

      const subscriber = subscriberOf(request)
      const channel = channelOf(jobId)
      // 先接上断连监听：重放期间对端掐断也能走同一套清理。
      res.on('close', subscriber.onDisconnect)
      res.on('error', subscriber.onDisconnect)
      req.on('close', subscriber.onDisconnect)
      const initial = jobEventSnapshot(jobId, initialJob)
      let appended: JobEventLogEntry | null = null
      try {
        appended = record(channel, initial)
      } catch {
        appended = null
      }

      // 带 Last-Event-ID 时重放其后所有保留事件；否则只补发最新一帧当前状态。
      const requested = request.lastEventId?.trim() ?? ''
      const replay = requested
        ? options.log.eventsSince(jobId, requested)
        : (() => {
          const latest = appended ?? options.log.latest(jobId)
          return latest === undefined ? [] : [latest]
        })()
      for (const entry of replay) {
        if (!subscriber.write(frameOf(entry))) break
      }

      if (isTerminalStatus(initial.status)) {
        endSubscriber(subscriber)
        return true
      }
      // 连接在重放期间被对端掐断：不再登记订阅。
      if (subscriber.closed || res.writableEnded) return true

      channel.subscribers.add(subscriber)
      schedule(channel)
      return true
    },
    subscriberCount(jobId) {
      return channels.get(jobId)?.subscribers.size ?? 0
    },
    close() {
      closed = true
      for (const channel of [...channels.values()]) endChannel(channel)
    },
  }
}
