import { readFile } from 'node:fs/promises'
import { storeFile } from './settings.ts'
import type { InsightCounterKey, InsightDatabase } from './types.ts'
import { writeJsonFile } from './shared/json-store.ts'

function emptyDatabase(): InsightDatabase {
  return {
    version: 1,
    counters: {
      sources: 0,
      subscriptions: 0,
      runs: 0,
      contents: 0,
      products: 0,
      reports: 0,
      prospects: 0,
    },
    sources: [],
    subscriptions: [],
    runs: [],
    contents: [],
    products: [],
    reports: [],
    favorites: [],
    prospects: [],
  }
}

/**
 * 计数器收敛：只保留非负整数，且不小于该集合现存的最大 id。
 * 旧文件或手改文件里计数器可能缺失、落后或写成字符串（"3"），直接相加会重号或拼成 "31"。
 */
function counterOf(value: unknown, rows: ReadonlyArray<{ id?: unknown }>): number {
  const raw = Math.floor(Number(value))
  let max = 0
  for (const row of rows) {
    const id = Number(row?.id)
    if (Number.isInteger(id) && id > max) max = id
  }
  return Math.max(max, Number.isFinite(raw) && raw > 0 ? raw : 0)
}

/** 读取旧文件时补齐缺失集合，避免结构演进后整库不可用。 */
function normalizeDatabase(raw: unknown): InsightDatabase {
  const base = emptyDatabase()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<InsightDatabase>
  const counters: Partial<InsightDatabase['counters']> = input.counters && typeof input.counters === 'object' ? input.counters : {}
  const sources = Array.isArray(input.sources) ? input.sources : []
  const subscriptions = Array.isArray(input.subscriptions) ? input.subscriptions : []
  const runs = Array.isArray(input.runs) ? input.runs : []
  const contents = Array.isArray(input.contents) ? input.contents : []
  const products = Array.isArray(input.products) ? input.products : []
  const reports = Array.isArray(input.reports) ? input.reports : []
  const prospects = Array.isArray(input.prospects) ? input.prospects : []
  return {
    version: 1,
    counters: {
      sources: counterOf(counters.sources, sources),
      subscriptions: counterOf(counters.subscriptions, subscriptions),
      runs: counterOf(counters.runs, runs),
      contents: counterOf(counters.contents, contents),
      products: counterOf(counters.products, products),
      reports: counterOf(counters.reports, reports),
      prospects: counterOf(counters.prospects, prospects),
    },
    sources,
    subscriptions,
    runs,
    contents,
    products,
    reports,
    favorites: Array.isArray(input.favorites) ? input.favorites : [],
    prospects,
  }
}

/**
 * 本地 JSON 数据库：进程内常驻，写操作串行化并原子落盘。
 * 路由、定时采集与 Agent 工具共用同一个实例，避免并发覆盖。
 */
export class InsightStore {
  private data: InsightDatabase | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string = storeFile()) {}

  async init(): Promise<void> {
    try {
      this.data = normalizeDatabase(JSON.parse(await readFile(this.file, 'utf8')))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // 只有文件不存在或内容不是 JSON 才按空库初始化；权限/占用等读失败必须上抛，不能清库。
      if (code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      this.data = emptyDatabase()
      await this.persist(this.data)
    }
  }

  /** 返回深拷贝，调用方修改不会污染内存库。 */
  snapshot(): InsightDatabase {
    if (!this.data) throw new Error('智慧分析数据库尚未初始化')
    return structuredClone(this.data)
  }

  /** 串行执行一次写事务；回调抛错时不落盘。 */
  async mutate<T>(work: (db: InsightDatabase) => T | Promise<T>): Promise<T> {
    const task = this.queue.then(async () => {
      if (!this.data) throw new Error('智慧分析数据库尚未初始化')
      const draft = structuredClone(this.data)
      const result = await work(draft)
      await this.persist(draft)
      this.data = draft
      return result
    })
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  nextId(db: InsightDatabase, key: InsightCounterKey): number {
    const next = (db.counters[key] || 0) + 1
    db.counters[key] = next
    return next
  }

  private async persist(db: InsightDatabase): Promise<void> {
    await writeJsonFile(this.file, db)
  }
}
