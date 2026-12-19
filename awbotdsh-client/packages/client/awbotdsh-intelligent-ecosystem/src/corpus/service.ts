import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pluginRoot } from '../settings.ts'
import type { InsightStore } from '../store.ts'
import type { InsightContent, InsightDatabase, InsightProduct, InsightRun, InsightSource } from '../types.ts'
import type { BigDataService } from '../bigdata/public.ts'
import { CORPUS_BATCH_LIMIT, CORPUS_DATASETS, CORPUS_SOURCE_NAME, CORPUS_SYNC_LIMIT, corpusCanContribute, corpusCanSync, corpusDatasetOf, type CorpusScope } from './constants.ts'
import type { CorpusActionResult, CorpusStatus, CorpusStore } from './types.ts'

function emptyStore (): CorpusStore {
  return { version: 1, contributed: {}, sharedImported: {}, lastSyncAt: '', lastContributeAt: '' }
}

function normalizeStore (raw: unknown): CorpusStore {
  const base = emptyStore()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<CorpusStore>
  const dict = (value: unknown): Record<string, string[]> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const out: Record<string, string[]> = {}
    for (const [key, list] of Object.entries(value as Record<string, unknown>)) {
      if (Array.isArray(list)) out[key] = list.filter((item): item is string => typeof item === 'string')
    }
    return out
  }
  const numbers = (value: unknown): Record<string, number> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const out: Record<string, number> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const num = Number(item)
      if (Number.isFinite(num)) out[key] = num
    }
    return out
  }
  return {
    version: 1,
    contributed: dict(input.contributed),
    sharedImported: numbers(input.sharedImported),
    lastSyncAt: typeof input.lastSyncAt === 'string' ? input.lastSyncAt : '',
    lastContributeAt: typeof input.lastContributeAt === 'string' ? input.lastContributeAt : '',
  }
}

function text (value: unknown, max = 4000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : typeof value === 'number' ? String(value) : ''
}

function numberValue (value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function listOf (value: unknown): string[] {
  if (Array.isArray(value)) return value.map(item => text(item, 120)).filter(Boolean)
  if (typeof value === 'string' && value.trim()) return value.split(/[,，\s]+/).map(item => item.trim()).filter(Boolean)
  return []
}

function field (row: Record<string, unknown>, name: string): unknown {
  if (name in row) return row[name]
  const payload = row.payload
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)[name]
    : undefined
}

function httpUrl (value: string): string {
  return /^https?:\/\//i.test(value) ? value : ''
}

/**
 * 共享数据层：把本机采集贡献出去，再把共享行同步回本机。
 * 现有热点/趋势分析与电商情报都读同一份本机库，因此同步后自动生效。
 */
export class CorpusService {
  private data: CorpusStore = emptyStore()
  private queue: Promise<unknown> = Promise.resolve()
  private operations: Promise<unknown> = Promise.resolve()

  private constructor (
    private readonly store: InsightStore,
    private readonly bigdata: BigDataService | null,
    private readonly file: string = join(pluginRoot(), 'corpus.json'),
  ) {}

  static async create (store: InsightStore, bigdata: BigDataService | null): Promise<CorpusService> {
    const service = new CorpusService(store, bigdata)
    try {
      service.data = normalizeStore(JSON.parse(await readFile(service.file, 'utf8')))
    } catch {
      service.data = emptyStore()
    }
    return service
  }

  private persist (): Promise<void> {
    const task = this.queue.then(async () => {
      // 在队列里才序列化：调用方先算好的 payload 会覆盖排在它前面那次写入的新状态。
      const payload = `${JSON.stringify(this.data, null, 2)}\n`
      await mkdir(dirname(this.file), { recursive: true })
      const temp = `${this.file}.tmp-${Date.now()}`
      await writeFile(temp, payload, { mode: 0o600 })
      try {
        await rename(temp, this.file)
      } catch {
        await rm(this.file, { force: true })
        await rename(temp, this.file)
      }
    })
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  /** 贡献/同步都会读写 this.data 并排队落盘；并发进来会重复上报同一批行，这里串行执行。 */
  private serialize<T> (work: () => Promise<T>): Promise<T> {
    // 单独一条链：若复用落盘队列，work 里 await persist() 会等待自己而死锁。
    const task = this.operations.then(work, work)
    this.operations = task.then(() => undefined, () => undefined)
    return task
  }

  status (): CorpusStatus {
    const db = this.store.snapshot()
    const settings = this.bigdata ? this.bigdata.settings() : {}
    let inbox = null
    if (this.bigdata) {
      try {
        inbox = (this.bigdata.inbox(1).stats as CorpusStatus['inbox']) ?? null
      } catch {
        inbox = null
      }
    }
    return {
      enabled: settings.enabled === true,
      contributeBack: settings.contributeBack === true || settings.contribute_back === true,
      local: { contents: db.contents.length, products: db.products.length },
      contributed: {
        contents: this.data.contributed[CORPUS_DATASETS.hotspot]?.length ?? 0,
        products: this.data.contributed[CORPUS_DATASETS.trend]?.length ?? 0,
      },
      sharedImported: {
        contents: this.data.sharedImported[CORPUS_DATASETS.hotspot] ?? 0,
        products: this.data.sharedImported[CORPUS_DATASETS.trend] ?? 0,
      },
      lastSyncAt: this.data.lastSyncAt,
      lastContributeAt: this.data.lastContributeAt,
      inbox,
      message: this.bigdata
        ? '共享数据是可选来源：采集后可按需贡献；查询共享层前需先完成分片存储与做种义务。'
        : '共享数据未启用（可选）：本机采集、导入与分析不受影响。',
    }
  }

  /** 把本机尚未贡献的行写入 P2P 收件箱；是否真正上传取决于回流开关。 */
  async contribute (scope: CorpusScope): Promise<CorpusActionResult> {
    if (!this.bigdata) throw new Error('大数据模块未启用，无法贡献共享数据')
    const dataset = CORPUS_DATASETS[scope]
    if (!corpusCanContribute(dataset)) {
      throw new Error(`「${corpusDatasetOf(scope)?.label ?? dataset}」属于敏感数据，只保存在本机，不参与共享网络`)
    }
    return this.serialize(() => this.contributeNow(scope, dataset))
  }

  private async contributeNow (scope: CorpusScope, dataset: string): Promise<CorpusActionResult> {
    const bigdata = this.bigdata as BigDataService
    const db = this.store.snapshot()
    const done = new Set(this.data.contributed[dataset] ?? [])
    const rows = scope === 'hotspot'
      ? db.contents.map(row => ({ key: `content:${row.url || row.id}`, payload: contentPayload(row), url: row.url }))
      : db.products.map(row => ({ key: `product:${row.url || row.id}`, payload: productPayload(row), url: row.url }))
    let queued = 0
    for (const row of rows) {
      if (queued >= CORPUS_BATCH_LIMIT) break
      if (done.has(row.key)) continue
      await bigdata.report({
        dataset,
        op: 'upsert',
        natural_key: row.key,
        payload: row.payload,
        provenance: {
          source_type: 'public_web',
          collection_method: 'AWBotDSH 智慧分析公开页面采集',
          source_urls: httpUrl(row.url) ? [row.url] : [],
          legal_confirm: true,
        },
      })
      done.add(row.key)
      queued += 1
    }
    this.data.contributed[dataset] = [...done]
    this.data.lastContributeAt = new Date().toISOString()
    await this.persist()
    let uploaded = false
    let message = queued ? `已入队 ${queued} 条` : '没有新的本机数据需要贡献'
    if (queued && this.status().contributeBack) {
      try {
        await bigdata.flushIngest()
        uploaded = true
        message += '，并已尝试上传共享网络'
      } catch (error) {
        message += `；上传失败：${error instanceof Error ? error.message : String(error)}`
      }
    } else if (queued) {
      message += '；回流开关未开启，稍后可在「大数据」页开启并上报'
    }
    return { scope, queued, imported: 0, skipped: 0, uploaded, message, status: this.status() }
  }

  /** 从共享层查询并导入本机库；已有 URL 去重，可重复执行。 */
  async sync (scope: CorpusScope): Promise<CorpusActionResult> {
    if (!this.bigdata) throw new Error('大数据模块未启用，无法查询共享数据')
    const dataset = CORPUS_DATASETS[scope]
    if (!corpusCanSync(dataset)) {
      throw new Error(`「${corpusDatasetOf(scope)?.label ?? dataset}」属于敏感数据，只保存在本机，不从共享网络同步`)
    }
    return this.serialize(() => this.syncNow(scope, dataset))
  }

  private async syncNow (scope: CorpusScope, dataset: string): Promise<CorpusActionResult> {
    const bigdata = this.bigdata as BigDataService
    let result: { data: Array<Record<string, unknown>>; total: number }
    try {
      const raw = await bigdata.query({
        dataset,
        filters: {},
        limit: CORPUS_SYNC_LIMIT,
        scene: '智慧分析共享数据同步',
      })
      result = { data: raw.data, total: raw.total }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`共享层暂不可用：${message}。需先加入大数据网络并完成分片存储与做种义务。`)
    }
    const imported = await this.store.mutate(db => scope === 'hotspot'
      ? importContents(db, result.data, this.store)
      : importProducts(db, result.data, this.store))
    this.data.sharedImported[dataset] = (this.data.sharedImported[dataset] ?? 0) + imported.inserted
    this.data.lastSyncAt = new Date().toISOString()
    await this.persist()
    return {
      scope,
      queued: 0,
      imported: imported.inserted,
      skipped: imported.skipped,
      uploaded: false,
      message: imported.inserted
        ? `已从共享层导入 ${imported.inserted} 条，去重 ${imported.skipped} 条`
        : `共享层暂无新数据（返回 ${result.total} 条，均已存在）`,
      status: this.status(),
    }
  }
}

function contentPayload (row: InsightContent): Record<string, unknown> {
  return {
    url: row.url,
    title: row.title,
    platform: row.platform,
    author: row.author,
    summary: row.summary,
    keywords: row.keywords,
    tags: row.tags,
    likes: row.likes,
    comments: row.comments,
    shares: row.shares,
    views: row.views,
    published_at: row.publishedAt,
    collected_at: row.collectedAt,
  }
}

function productPayload (row: InsightProduct): Record<string, unknown> {
  return {
    url: row.url,
    title: row.title,
    platform: row.platform,
    shop: row.shop,
    price: row.price,
    sales: row.sales,
    reviews: row.reviews,
    image_url: row.imageUrl,
    element_tags: row.elementTags,
    colors: row.colors,
    listed_at: row.listedAt,
    collected_at: row.collectedAt,
  }
}

function ensureSource (db: InsightDatabase, scope: CorpusScope, store: InsightStore): InsightSource {
  const existing = db.sources.find(source => source.scope === scope && source.name === CORPUS_SOURCE_NAME)
  if (existing) {
    existing.status = 'active'
    existing.updatedAt = new Date().toISOString()
    return existing
  }
  const now = new Date().toISOString()
  const source: InsightSource = {
    id: store.nextId(db, 'sources'),
    name: CORPUS_SOURCE_NAME,
    scope,
    purpose: scope === 'hotspot' ? 'hotspot' : 'trend-commercial',
    kind: 'customSite',
    platform: 'p2p',
    keyword: '',
    urlTemplate: '',
    siteUrl: '',
    pageObject: 'custom',
    loginRequired: false,
    status: 'active',
    note: '来自共享数据层同步，可在「大数据」页查看贡献与同步状态',
    createdAt: now,
    updatedAt: now,
  }
  db.sources.push(source)
  return source
}

function startRun (db: InsightDatabase, scope: CorpusScope, sourceId: number, store: InsightStore, total: number): InsightRun {
  const now = new Date().toISOString()
  const run: InsightRun = {
    id: store.nextId(db, 'runs'),
    scope,
    purpose: scope === 'hotspot' ? 'hotspot' : 'trend-commercial',
    sourceId,
    subscriptionId: 0,
    mode: 'import',
    status: 'SUCCESS',
    startedAt: now,
    finishedAt: now,
    itemCount: total,
    inserted: 0,
    skipped: 0,
    error: '',
    query: `P2P:${CORPUS_DATASETS[scope]}`,
    url: '',
  }
  db.runs.push(run)
  return run
}

function importContents (
  db: InsightDatabase,
  rows: Array<Record<string, unknown>>,
  store: InsightStore,
): { inserted: number; skipped: number } {
  const source = ensureSource(db, 'hotspot', store)
  const run = startRun(db, 'hotspot', source.id, store, rows.length)
  const seen = new Set(db.contents.map(row => row.url || `${row.platform}:${row.title}`).filter(Boolean))
  let inserted = 0
  let skipped = 0
  for (const row of rows) {
    const title = text(field(row, 'title'), 500)
    const url = text(field(row, 'url'), 2000)
    const platform = text(field(row, 'platform'), 60) || 'p2p'
    const key = url || `${platform}:${title}`
    if (!title || seen.has(key)) {
      skipped += 1
      continue
    }
    seen.add(key)
    const now = new Date().toISOString()
    db.contents.push({
      id: store.nextId(db, 'contents'),
      kind: 'content',
      sourceId: source.id,
      runId: run.id,
      subscriptionId: 0,
      purpose: 'hotspot',
      title,
      url,
      platform,
      author: text(field(row, 'author'), 200),
      summary: text(field(row, 'summary'), 4000),
      keywords: listOf(field(row, 'keywords')),
      tags: listOf(field(row, 'tags')),
      sentiment: '',
      likes: numberValue(field(row, 'likes')),
      comments: numberValue(field(row, 'comments')),
      shares: numberValue(field(row, 'shares')),
      views: numberValue(field(row, 'views')),
      publishedAt: text(field(row, 'published_at') ?? field(row, 'publishedAt'), 60),
      collectedAt: text(field(row, 'collected_at') ?? field(row, 'collectedAt'), 60) || now,
    })
    inserted += 1
  }
  run.inserted = inserted
  run.skipped = skipped
  return { inserted, skipped }
}

function importProducts (
  db: InsightDatabase,
  rows: Array<Record<string, unknown>>,
  store: InsightStore,
): { inserted: number; skipped: number } {
  const source = ensureSource(db, 'trend', store)
  const run = startRun(db, 'trend', source.id, store, rows.length)
  const seen = new Set(db.products.map(row => row.url || `${row.platform}:${row.title}`).filter(Boolean))
  let inserted = 0
  let skipped = 0
  for (const row of rows) {
    const title = text(field(row, 'title'), 500)
    const url = text(field(row, 'url'), 2000)
    const platform = text(field(row, 'platform'), 60) || 'p2p'
    const key = url || `${platform}:${title}`
    if (!title || seen.has(key)) {
      skipped += 1
      continue
    }
    seen.add(key)
    const price = field(row, 'price')
    const sales = field(row, 'sales')
    const reviews = field(row, 'reviews')
    const now = new Date().toISOString()
    db.products.push({
      id: store.nextId(db, 'products'),
      kind: 'product',
      sourceId: source.id,
      runId: run.id,
      subscriptionId: 0,
      purpose: 'trend-commercial',
      title,
      url,
      platform,
      shop: text(field(row, 'shop'), 200),
      price: price === null || price === undefined || price === '' ? null : numberValue(price),
      sales: sales === null || sales === undefined || sales === '' ? null : numberValue(sales),
      reviews: reviews === null || reviews === undefined || reviews === '' ? null : numberValue(reviews),
      imageUrl: text(field(row, 'image_url') ?? field(row, 'imageUrl'), 2000),
      elementTags: listOf(field(row, 'element_tags') ?? field(row, 'elementTags')),
      colors: listOf(field(row, 'colors')),
      listedAt: text(field(row, 'listed_at') ?? field(row, 'listedAt'), 60),
      collectedAt: text(field(row, 'collected_at') ?? field(row, 'collectedAt'), 60) || now,
    })
    inserted += 1
  }
  run.inserted = inserted
  run.skipped = skipped
  return { inserted, skipped }
}
