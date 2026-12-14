/**
 * 写命令的 `Idempotency-Key` 持久化（ARCHITECTURE.md §5.1）。
 *
 * 每条记录按 key + method + path 定位，落盘到
 * `$DSH_HOME/awbotdsh-media/idempotency/<sha256>.json`，TTL 24h。
 * 同一进程内相同键串行执行：后来的请求等前一个完成后直接读取已存结果，
 * 不会重复执行副作用。记录只保存成功响应（2xx）与可选的 jobId。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pluginRoot } from './settings.js'

/** 幂等记录保留时长。 */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000

/** 一次写命令的响应快照。 */
export interface IdempotentResponse {
  readonly status: number
  readonly body: unknown
  readonly jobId?: string
}

export interface IdempotencyRecord extends IdempotentResponse {
  readonly key: string
  readonly method: string
  readonly path: string
  readonly createdAt: string
  readonly expiresAt: string
}

export interface IdempotencyRunInput {
  readonly key: string
  readonly method: string
  readonly path: string
  /** 只有成功响应会落盘；失败直接上抛，不缓存。 */
  readonly execute: () => Promise<IdempotentResponse>
}

export interface IdempotencyStoreOptions {
  /** 默认 `$DSH_HOME/awbotdsh-media/idempotency`。 */
  readonly dir?: string
  readonly ttlMs?: number
  readonly now?: () => number
}

function digestOf(key: string, method: string, path: string): string {
  return createHash('sha256').update(`${key}\n${method}\n${path}`).digest('hex')
}

function isRecord(value: unknown): value is IdempotencyRecord {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Record<string, unknown>
  return typeof row.key === 'string' && typeof row.method === 'string' && typeof row.path === 'string'
    && typeof row.status === 'number' && typeof row.expiresAt === 'string' && 'body' in row
}

/**
 * 幂等记录的存储与串行执行器。
 *
 * 目录与 TTL 可注入，测试不触碰真实 `$DSH_HOME`。
 */
export class IdempotencyStore {
  private readonly dir: string
  private readonly ttlMs: number
  private readonly now: () => number
  /** 每个记录文件一条串行链；值在链尾完成后清除。 */
  private readonly locks = new Map<string, Promise<void>>()

  constructor(options: IdempotencyStoreOptions = {}) {
    this.dir = options.dir ?? join(pluginRoot(), 'idempotency')
    this.ttlMs = options.ttlMs ?? IDEMPOTENCY_TTL_MS
    this.now = options.now ?? Date.now
  }

  /**
   * 执行或重放一次写命令。
   * @param input - 调用方键、方法、路径与真正的执行函数。
   * @returns 首次执行的响应或已持久化的同一响应。
   */
  async run(input: IdempotencyRunInput): Promise<IdempotentResponse> {
    const hash = digestOf(input.key, input.method, input.path)
    return this.withLock(hash, async () => {
      const prior = await this.read(hash)
      if (prior !== undefined && prior.key === input.key && prior.method === input.method && prior.path === input.path) {
        return this.responseOf(prior)
      }
      const response = await input.execute()
      if (response.status >= 200 && response.status < 300) await this.write(hash, input, response)
      return response
    })
  }

  private responseOf(record: IdempotencyRecord): IdempotentResponse {
    return {
      status: record.status,
      body: record.body,
      ...(record.jobId === undefined ? {} : { jobId: record.jobId }),
    }
  }

  private async read(hash: string): Promise<IdempotencyRecord | undefined> {
    const file = this.fileOf(hash)
    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      // 缺失是未命中；其它读取错误同样按未命中处理，让命令继续执行。
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      return undefined
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      // 损坏的记录视为未命中，并在下次写入时被原子替换。
      return undefined
    }
    if (!isRecord(parsed)) return undefined
    if (Date.parse(parsed.expiresAt) <= this.now()) {
      await rm(file, { force: true }).catch(() => undefined)
      return undefined
    }
    return parsed
  }

  private async write(hash: string, input: IdempotencyRunInput, response: IdempotentResponse): Promise<void> {
    const now = this.now()
    const record: IdempotencyRecord = {
      key: input.key,
      method: input.method,
      path: input.path,
      status: response.status,
      body: response.body,
      ...(response.jobId === undefined ? {} : { jobId: response.jobId }),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.ttlMs).toISOString(),
    }
    const file = this.fileOf(hash)
    const temp = `${file}.${process.pid}.${now}.tmp`
    try {
      await mkdir(this.dir, { recursive: true })
      await writeFile(temp, JSON.stringify(record), 'utf8')
      await rename(temp, file)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      // 持久化失败不吞掉已成功执行的命令结果；本次请求仍返回真实响应。
      void error
    }
  }

  private fileOf(hash: string): string {
    return join(this.dir, `${hash}.json`)
  }

  /** 同一记录文件的执行串行：等待前一条链，完成后释放。 */
  private async withLock<T>(hash: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(hash) ?? Promise.resolve()
    let release: () => void = () => undefined
    const current = new Promise<void>((resolve) => { release = resolve })
    const tail = previous.then(() => current)
    this.locks.set(hash, tail)
    await previous.catch(() => undefined)
    try {
      return await work()
    } finally {
      release()
      if (this.locks.get(hash) === tail) this.locks.delete(hash)
    }
  }
}
