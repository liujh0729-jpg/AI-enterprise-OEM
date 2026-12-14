/**
 * Job 事件日志（ARCHITECTURE.md §4.4 / §5.3 / §5.4）：append-only、可重放。
 *
 * 事件按 job 落在 `$DSH_HOME/awbotdsh-media/jobs/events/<jobId>.jsonl`，
 * 一行一个 `JobEvent`（含 `id`），id 在每个 job 内单调递增；SSE 必须先
 * {@link JobEventLog.append} 落盘再写帧，`Last-Event-ID` 据此重放。
 *
 * 日志在 job 终态后仍保留，用两个上限收敛占用：每个 job 最近
 * {@link JOB_EVENT_MAX_PER_JOB} 条、最多 {@link JOB_EVENT_MAX_AGE_MS}。
 * 超过上限时做一次原子重写（临时文件 + rename），文件本身仍保持
 * 「按 id 升序追加」的语义；读取时顺带裁剪，损坏行只跳过不报错。
 *
 * 同进程内一个 {@link JobEventLog} 实例是同一份序列：`job-events.ts` 的 hub
 * 用它给所有订阅者发同一个 id。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  isJobEventName,
  isJobStatus,
  type JobEventName,
  type JobEventPayload,
  type JobStatus,
} from '../contract/job.js'
import { pluginRoot } from '../settings.js'

/** 每个 job 保留的最近事件数。 */
export const JOB_EVENT_MAX_PER_JOB = 500

/** 事件保留时长：30 天。 */
export const JOB_EVENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/** 失败摘要：只够客户端展示，不携带适配器对象或本机路径。 */
export interface JobEventErrorSummary {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
}

/**
 * 事件载荷：契约 {@link JobEventPayload} 的 ID 与必要摘要，
 * 加 SSE 客户端已经消费的 `progress`/`error` 展示字段。
 */
export interface JobEventLogPayload extends JobEventPayload {
  readonly status: JobStatus
  readonly progress: string
  readonly error?: JobEventErrorSummary
}

/** 持久化的一帧事件；`data:` 与 `id:` 都从这里来。 */
export interface JobEventLogEntry {
  readonly id: string
  readonly jobId: string
  readonly name: JobEventName
  readonly at: string
  readonly payload: JobEventLogPayload
}

/** {@link JobEventLog} 的配置；默认目录是 `$DSH_HOME/awbotdsh-media/jobs/events`。 */
export interface JobEventLogOptions {
  readonly dir?: string
  readonly maxEventsPerJob?: number
  readonly maxAgeMs?: number
  /** 时钟（毫秒），便于测试过期裁剪；默认 `Date.now`。 */
  readonly now?: () => number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 事件 id 是正整数序列；不认识的形状按「无 id」处理。 */
function numericId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/u.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** 从磁盘读回的一行 → 事件；字段缺一或事件名不在契约内都丢弃。 */
function entryOf(value: unknown): JobEventLogEntry | null {
  if (!isRecord(value)) return null
  const id = numericId(value.id)
  if (id === null) return null
  const jobId = typeof value.jobId === 'string' ? value.jobId : ''
  const name = typeof value.name === 'string' && isJobEventName(value.name) ? value.name : null
  const at = typeof value.at === 'string' ? value.at : ''
  const rawPayload = isRecord(value.payload) ? value.payload : null
  if (!jobId || name === null || !at || rawPayload === null) return null
  const payload: JobEventLogPayload = {
    jobId: typeof rawPayload.jobId === 'string' ? rawPayload.jobId : jobId,
    status: isJobStatus(rawPayload.status) ? rawPayload.status : 'running',
    progress: typeof rawPayload.progress === 'string' ? rawPayload.progress : '',
    ...(isRecord(rawPayload.error) && typeof rawPayload.error.message === 'string'
      ? {
          error: {
            code: typeof rawPayload.error.code === 'string' ? rawPayload.error.code : 'JOB_FAILED',
            message: rawPayload.error.message,
            retryable: rawPayload.error.retryable === true,
          },
        }
      : {}),
  }
  return { id: String(id), jobId, name, at, payload }
}

/** 逐行解析文件内容；损坏行跳过，返回按 id 升序的事件。 */
function parseLines(text: string): JobEventLogEntry[] {
  const entries: JobEventLogEntry[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    const entry = entryOf(parsed)
    if (entry !== null) entries.push(entry)
  }
  return entries.sort((left, right) => Number(left.id) - Number(right.id))
}

/**
 * 一个 job 一份 JSONL 的 append-only 事件日志。
 *
 * 读路径有内存缓存，写路径先落盘再更新缓存：调用方拿到 id 时事件已经可重放。
 */
export class JobEventLog {
  private readonly options: JobEventLogOptions
  private readonly cache = new Map<string, JobEventLogEntry[]>()

  constructor(options: JobEventLogOptions = {}) {
    this.options = options
  }

  /** 事件目录；默认 `$DSH_HOME/awbotdsh-media/jobs/events`。 */
  dir(): string {
    return this.options.dir ?? join(pluginRoot(), 'jobs', 'events')
  }

  /** 一个 job 的日志文件；jobId 编码后作为文件名，不拼路径分隔符。 */
  fileOf(jobId: string): string {
    return join(this.dir(), `${encodeURIComponent(jobId)}.jsonl`)
  }

  /** 保留上限：条数。 */
  maxEventsPerJob(): number {
    return this.options.maxEventsPerJob ?? JOB_EVENT_MAX_PER_JOB
  }

  /** 保留上限：时长（毫秒）。 */
  maxAgeMs(): number {
    return this.options.maxAgeMs ?? JOB_EVENT_MAX_AGE_MS
  }

  /** 读取一个 job 的全部保留事件（按 id 升序）；顺带按上限裁剪。 */
  read(jobId: string): readonly JobEventLogEntry[] {
    const entries = this.load(jobId)
    const kept = this.pruneEntries(entries)
    if (kept.length !== entries.length) this.rewrite(jobId, kept)
    return [...(this.cache.get(jobId) ?? kept)]
  }

  /** 最新一帧；没有历史时返回 undefined。 */
  latest(jobId: string): JobEventLogEntry | undefined {
    const entries = this.read(jobId)
    return entries[entries.length - 1]
  }

  /**
   * `Last-Event-ID` 重放：返回 id 严格大于 `lastEventId` 的保留事件。
   * id 缺失或形状不认识时返回全部保留事件（宁可重放也不丢状态）。
   */
  eventsSince(jobId: string, lastEventId: string | null | undefined): JobEventLogEntry[] {
    const entries = this.read(jobId)
    const last = numericId(lastEventId)
    if (last === null) return [...entries]
    return entries.filter(entry => {
      const id = numericId(entry.id)
      return id !== null && id > last
    })
  }

  /**
   * 追加一帧并返回带新 id 的完整事件。
   *
   * 先 `appendFileSync` 落盘、再更新缓存；写入失败直接抛出，
   * 调用方（SSE hub）据此保证「没落盘的不发送」。
   */
  append(jobId: string, name: JobEventName, payload: JobEventLogPayload): JobEventLogEntry {
    const entries = [...this.read(jobId)]
    const nextId = (numericId(entries[entries.length - 1]?.id) ?? 0) + 1
    const entry: JobEventLogEntry = {
      id: String(nextId),
      jobId,
      name,
      at: new Date(this.options.now?.() ?? Date.now()).toISOString(),
      payload,
    }
    mkdirSync(this.dir(), { recursive: true })
    appendFileSync(this.fileOf(jobId), `${JSON.stringify(entry)}\n`, 'utf8')
    entries.push(entry)
    const kept = this.pruneEntries(entries)
    this.cache.set(jobId, kept)
    if (kept.length !== entries.length) this.rewrite(jobId, kept)
    return entry
  }

  /** 扫描事件目录，逐文件裁剪过期事件并删除空文件。 */
  pruneAll(): void {
    let names: string[]
    try {
      names = readdirSync(this.dir())
    } catch {
      return
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const jobId = decodeURIComponent(basename(name, '.jsonl'))
      const kept = this.read(jobId)
      if (kept.length === 0) {
        try {
          rmSync(this.fileOf(jobId), { force: true })
        } catch {
          // 删除失败不致命：下次裁剪会重试。
        }
      }
    }
  }

  /** 懒加载：文件不存在或不可读都视为空日志。 */
  private load(jobId: string): JobEventLogEntry[] {
    const cached = this.cache.get(jobId)
    if (cached !== undefined) return cached
    let entries: JobEventLogEntry[] = []
    const file = this.fileOf(jobId)
    if (existsSync(file)) {
      try {
        entries = parseLines(readFileSync(file, 'utf8'))
      } catch {
        entries = []
      }
    }
    this.cache.set(jobId, entries)
    return entries
  }

  /** 按条数与时长裁剪；无法判定时间的条目保留。 */
  private pruneEntries(entries: readonly JobEventLogEntry[]): JobEventLogEntry[] {
    const cutoff = (this.options.now?.() ?? Date.now()) - this.maxAgeMs()
    const fresh = entries.filter(entry => {
      const at = Date.parse(entry.at)
      return Number.isNaN(at) || at >= cutoff
    })
    const max = this.maxEventsPerJob()
    return fresh.length > max ? fresh.slice(fresh.length - max) : fresh
  }

  /** 原子重写：临时文件 + rename，避免半截文件被重放。 */
  private rewrite(jobId: string, entries: readonly JobEventLogEntry[]): void {
    const file = this.fileOf(jobId)
    const tmp = `${file}.tmp`
    try {
      mkdirSync(this.dir(), { recursive: true })
      writeFileSync(tmp, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''), 'utf8')
      renameSync(tmp, file)
      this.cache.set(jobId, [...entries])
    } catch {
      // 重写失败时保留原文件与内存结果：缓存与磁盘随后会在读取时再次对齐。
    }
  }
}
