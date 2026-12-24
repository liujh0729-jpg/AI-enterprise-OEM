import {
  COLLECTION_LIMITS,
  PURPOSE_SCOPES,
  STORE_LIMITS,
  platformLabel,
  resolveUrlTemplate,
} from './constants.ts'
import {
  collectFromSearch,
  collectFromUrl,
  normalizeRows,
  parseImportPayload,
  rowKey,
  type CollectedProduct,
  type CollectedRow,
  type CollectDeps,
} from './collect.ts'
import type { LlmRunner } from './llm.ts'
import { collectFromMedia, mediaPlatformOf, type MediaApiBridge } from './media-collect.ts'
import type { InsightStore } from './store.ts'
import type {
  InsightDatabase,
  InsightProduct,
  InsightPurpose,
  InsightRun,
  InsightRunMode,
  InsightScope,
  InsightSettings,
  InsightSource,
  InsightSubscription,
} from './types.ts'

export interface CollectorDeps {
  web: CollectDeps['web']
  llm: LlmRunner
  store: InsightStore
  readSettings: () => InsightSettings
  /** awbotdsh-api-link 的媒体接口；插件未安装时返回 null。 */
  media?: () => MediaApiBridge | null
  logger?: { info(message: string): void; warn(message: string): void }
}

export interface RunSummary {
  id: number
  scope: InsightScope
  sourceId: number
  sourceName: string
  subscriptionId: number
  mode: InsightRunMode
  status: InsightRun['status']
  inserted: number
  skipped: number
  itemCount: number
  error: string
  startedAt: string
  finishedAt: string | null
}

const DAY = 86_400_000

function emptyRun(input: {
  id: number
  scope: InsightScope
  purpose: InsightPurpose
  sourceId: number
  subscriptionId: number
  mode: InsightRunMode
  query?: string
  url?: string
}): InsightRun {
  return {
    id: input.id,
    scope: input.scope,
    purpose: input.purpose,
    sourceId: input.sourceId,
    subscriptionId: input.subscriptionId,
    mode: input.mode,
    status: 'RUNNING',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    itemCount: 0,
    inserted: 0,
    skipped: 0,
    error: '',
    query: input.query ?? '',
    url: input.url ?? '',
  }
}

function summaryOf(run: InsightRun, sourceName: string): RunSummary {
  return {
    id: run.id,
    scope: run.scope,
    sourceId: run.sourceId,
    sourceName,
    subscriptionId: run.subscriptionId,
    mode: run.mode,
    status: run.status,
    inserted: run.inserted,
    skipped: run.skipped,
    itemCount: run.itemCount,
    error: run.error,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  }
}

function sourceNameOf(db: InsightDatabase, sourceId: number): string {
  if (sourceId <= 0) return '手动导入'
  return db.sources.find(source => source.id === sourceId)?.name || `源头 #${sourceId}`
}

/** 趋势升级字段：只把实际存在的值写到商品行上，缺失的保持不落键（旧数据兼容）。 */
function productAttrsOf(row: CollectedProduct): Partial<InsightProduct> {
  const attrs: Partial<InsightProduct> = {}
  if (row.category) attrs.category = row.category
  if (row.brand) attrs.brand = row.brand
  if (row.style) attrs.style = row.style
  if (row.fabric) attrs.fabric = row.fabric
  if (row.silhouette) attrs.silhouette = row.silhouette
  if (row.pattern) attrs.pattern = row.pattern
  if (row.craft) attrs.craft = row.craft
  if (row.length) attrs.length = row.length
  if (row.sizes && row.sizes.length) attrs.sizes = row.sizes
  if (row.salesAmount !== undefined && row.salesAmount !== null) attrs.salesAmount = row.salesAmount
  if (row.favorites !== undefined && row.favorites !== null) attrs.favorites = row.favorites
  if (row.rating !== undefined && row.rating !== null) attrs.rating = row.rating
  return attrs
}

function dueAt(subscription: InsightSubscription): number {
  if (subscription.frequency === 'manual') return Number.POSITIVE_INFINITY
  const last = Date.parse(subscription.lastRunAt ?? '')
  if (!Number.isFinite(last)) return 0
  return last + (subscription.frequency === 'daily' ? DAY : 7 * DAY)
}

export function subscriptionDue(subscription: InsightSubscription, now = Date.now()): boolean {
  if (subscription.status !== 'active' || subscription.frequency === 'manual') return false
  return dueAt(subscription) <= now
}

/**
 * 采集执行器：网页抓取/搜索、手动导入与定时任务共用同一条去重落库链路。
 * 定时任务只在客户端进程存活时运行，关掉后下次启动继续按 lastRunAt 判断。
 */
export class InsightCollector {
  private timer: ReturnType<typeof setInterval> | undefined
  private firstTimer: ReturnType<typeof setTimeout> | undefined
  private ticking = false
  private queue: Promise<unknown> = Promise.resolve()
  private readonly controllers = new Set<AbortController>()

  constructor(private readonly deps: CollectorDeps) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => { this.tickInBackground() }, 60_000)
    this.timer.unref()
    this.firstTimer = setTimeout(() => { this.tickInBackground() }, 5000)
    this.firstTimer.unref()
  }

  /**
   * 定时入口：`tick` 会落盘，数据库被占用、目录只读或磁盘写满都会让它抛错。
   * 定时器回调没有调用方可以接住这个拒绝，泄漏出去就是宿主进程的未处理拒绝；
   * 这里只记录并跳过本轮，显式调用 `tick()` 的路径仍按原样拿到错误。
   */
  private tickInBackground(): void {
    void this.tick().catch((error: unknown) => {
      this.deps.logger?.warn(`智慧分析定时采集异常，本轮跳过：${error instanceof Error ? error.message : String(error)}`)
    })
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    if (this.firstTimer) clearTimeout(this.firstTimer)
    this.firstTimer = undefined
    for (const controller of this.controllers) controller.abort()
    this.controllers.clear()
  }

  /** 每次采集持有取消句柄：插件卸载或工具超时会中止在途网页/模型请求。 */
  private acquire(signal?: AbortSignal): AbortController {
    const controller = new AbortController()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', () => { controller.abort() }, { once: true })
    }
    this.controllers.add(controller)
    return controller
  }

  /** 单飞：路由、工具与定时任务不会同时写库。 */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = this.queue.then(work, work)
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  private async newRun(input: {
    scope: InsightScope
    purpose: InsightPurpose
    sourceId: number
    subscriptionId: number
    mode: InsightRunMode
    query?: string
    url?: string
  }): Promise<InsightRun> {
    return this.deps.store.mutate((db) => {
      const id = this.deps.store.nextId(db, 'runs')
      const run = emptyRun({ ...input, id })
      db.runs.push(run)
      if (db.runs.length > STORE_LIMITS.runs) db.runs.splice(0, db.runs.length - STORE_LIMITS.runs)
      return structuredClone(run)
    })
  }

  private async finishRun(
    runId: number,
    patch: Partial<Pick<InsightRun, 'status' | 'itemCount' | 'inserted' | 'skipped' | 'error' | 'finishedAt' | 'query' | 'url'>>,
  ): Promise<InsightRun> {
    return this.deps.store.mutate((db) => {
      const run = db.runs.find(item => item.id === runId)
      if (!run) throw new Error(`采集批次 #${runId} 不存在`)
      Object.assign(run, patch)
      return structuredClone(run)
    })
  }

  /** 去重落库：内容按 URL 幂等，商品同样；重复行计入 skipped。 */
  private async persistRows(input: {
    runId: number
    scope: InsightScope
    purpose: InsightPurpose
    sourceId: number
    subscriptionId: number
    rows: CollectedRow[]
  }): Promise<{ inserted: number; skipped: number; itemCount: number }> {
    const now = new Date().toISOString()
    return this.deps.store.mutate((db) => {
      const existing = new Set<string>()
      for (const row of db.contents) {
        existing.add(rowKey({
          kind: 'content',
          title: row.title,
          url: row.url,
          platform: row.platform,
          author: row.author,
          summary: row.summary,
          keywords: row.keywords,
          tags: row.tags,
          sentiment: row.sentiment,
          likes: row.likes,
          comments: row.comments,
          shares: row.shares,
          views: row.views,
          publishedAt: row.publishedAt,
        }))
      }
      for (const row of db.products) {
        existing.add(rowKey({
          kind: 'product',
          title: row.title,
          url: row.url,
          platform: row.platform,
          shop: row.shop,
          price: row.price,
          sales: row.sales,
          reviews: row.reviews,
          imageUrl: row.imageUrl,
          elementTags: row.elementTags,
          colors: row.colors,
          listedAt: row.listedAt,
          ...productAttrsOf(row),
        }))
      }
      let inserted = 0
      let skipped = 0
      for (const row of input.rows) {
        const key = rowKey(row)
        if (existing.has(key)) {
          skipped += 1
          continue
        }
        existing.add(key)
        if (row.kind === 'content') {
          const id = this.deps.store.nextId(db, 'contents')
          db.contents.push({
            id,
            kind: 'content',
            sourceId: input.sourceId,
            runId: input.runId,
            subscriptionId: input.subscriptionId,
            purpose: input.purpose,
            title: row.title,
            url: row.url,
            platform: row.platform,
            author: row.author,
            summary: row.summary,
            keywords: row.keywords,
            tags: row.tags,
            sentiment: row.sentiment,
            likes: row.likes,
            comments: row.comments,
            shares: row.shares,
            views: row.views,
            publishedAt: row.publishedAt,
            collectedAt: now,
          })
        } else {
          const id = this.deps.store.nextId(db, 'products')
          db.products.push({
            id,
            kind: 'product',
            sourceId: input.sourceId,
            runId: input.runId,
            subscriptionId: input.subscriptionId,
            purpose: input.purpose,
            title: row.title,
            url: row.url,
            platform: row.platform,
            shop: row.shop,
            price: row.price,
            sales: row.sales,
            reviews: row.reviews,
            imageUrl: row.imageUrl,
            elementTags: row.elementTags,
            colors: row.colors,
            listedAt: row.listedAt || now,
            collectedAt: now,
            ...productAttrsOf(row),
          })
        }
        inserted += 1
      }
      if (db.contents.length > STORE_LIMITS.contents) {
        db.contents.splice(0, db.contents.length - STORE_LIMITS.contents)
      }
      if (db.products.length > STORE_LIMITS.products) {
        db.products.splice(0, db.products.length - STORE_LIMITS.products)
      }
      const run = db.runs.find(item => item.id === input.runId)
      if (run) {
        run.itemCount = input.rows.length
        run.inserted = inserted
        run.skipped = skipped
      }
      return { inserted, skipped, itemCount: input.rows.length }
    })
  }

  private sourceUrl(source: InsightSource): string {
    const template = source.urlTemplate.trim() || (source.siteUrl.trim() ? source.siteUrl.trim() : '')
    return template ? resolveUrlTemplate(template, source.keyword) : ''
  }

  private async collectSource(
    source: InsightSource,
    subscription: InsightSubscription | null,
    mode: InsightRunMode,
    limit: number,
    signal?: AbortSignal,
  ): Promise<RunSummary> {
    const purpose = subscription && PURPOSE_SCOPES[subscription.purpose] === source.scope
      ? subscription.purpose
      : source.purpose
    const url = this.sourceUrl(source)
    const query = source.keyword.trim() || source.name
    const isSocialSearch = source.kind === 'platformSearch' || source.kind === 'topic'
    const run = await this.newRun({
      scope: source.scope,
      purpose,
      sourceId: source.id,
      subscriptionId: subscription?.id ?? 0,
      mode,
      query,
      url,
    })
    try {
      if (source.status !== 'active') {
        const skippedRun = await this.finishRun(run.id, {
          status: 'SKIPPED',
          error: '源头已暂停，未执行采集',
          finishedAt: new Date().toISOString(),
        })
        return summaryOf(skippedRun, source.name)
      }
      const deps: CollectDeps = {
        web: this.deps.web,
        llm: this.deps.llm,
        signal,
      }
      let rows: CollectedRow[] = []
      if (isSocialSearch && !url) {
        if (!source.keyword.trim()) {
          throw new Error('该数据源没有关键词或 URL 模板，无法搜索采集；请在数据源里补充关键词')
        }
        // 三平台的热点搜索源可改走媒体接口；其余平台或未开启时保持网页搜索。
        const mediaApi = purpose === 'hotspot'
          && this.deps.readSettings().mediaApiEnabled
          && mediaPlatformOf(source.platform) !== null
          ? this.deps.media?.() ?? null
          : null
        rows = mediaApi
          ? await collectFromMedia(mediaApi, {
            platform: source.platform,
            keyword: source.keyword,
            limit,
            signal,
          })
          : await collectFromSearch(deps, {
            query: `${source.keyword} ${platformLabel(source.platform)}`.trim(),
            platform: source.platform,
            purpose,
            limit,
          })
      } else {
        if (!url) {
          throw new Error('该数据源没有可抓取的 URL：请填写站点地址或含 {keyword} 的 URL 模板')
        }
        rows = await collectFromUrl(deps, {
          url,
          platform: source.platform || 'custom',
          purpose,
          limit,
        })
      }
      const counted = await this.persistRows({
        runId: run.id,
        scope: source.scope,
        purpose,
        sourceId: source.id,
        subscriptionId: subscription?.id ?? 0,
        rows,
      })
      const status = rows.length === 0
        ? 'FAILED'
        : counted.inserted === 0
          ? 'PARTIAL'
          : 'SUCCESS'
      const finished = await this.finishRun(run.id, {
        status,
        itemCount: counted.itemCount,
        inserted: counted.inserted,
        skipped: counted.skipped,
        error: rows.length === 0 ? '页面没有抽取到可落库的条目：可能结构未知或需要登录，请补充 URL 模板或改用手动导入' : '',
        url,
        finishedAt: new Date().toISOString(),
      })
      return summaryOf(finished, source.name)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.deps.logger?.warn(`智慧分析采集失败（${source.name}）：${message}`)
      const failed = await this.finishRun(run.id, {
        status: 'FAILED',
        error: message,
        url,
        finishedAt: new Date().toISOString(),
      })
      return summaryOf(failed, source.name)
    }
  }

  /** 立即采集：可按源头或订阅限定；未限定时采集本工具下全部启用源头。 */
  async collectNow(input: {
    scope: InsightScope
    sourceId?: number | undefined
    subscriptionId?: number | undefined
    signal?: AbortSignal | undefined
  }): Promise<{ scope: InsightScope; runs: RunSummary[]; inserted: number; failed: number }> {
    return this.enqueue(async () => {
      const db = this.deps.store.snapshot()
      const settings = this.deps.readSettings()
      let sources: InsightSource[]
      let subscription: InsightSubscription | null = null
      if (input.sourceId) {
        const source = db.sources.find(item => item.id === input.sourceId)
        if (!source) throw new Error(`数据源 #${input.sourceId} 不存在`)
        if (source.scope !== input.scope) throw new Error('该数据源不属于当前工具')
        sources = [source]
      } else if (input.subscriptionId) {
        const found = db.subscriptions.find(item => item.id === input.subscriptionId)
        if (!found) throw new Error(`订阅 #${input.subscriptionId} 不存在`)
        if (found.scope !== input.scope) throw new Error('该订阅不属于当前工具')
        subscription = found
        sources = db.sources.filter(source => found.sourceIds.includes(source.id))
      } else {
        sources = db.sources.filter(source => source.scope === input.scope && source.status === 'active')
      }
      if (!sources.length) {
        throw new Error(input.scope === 'hotspot'
          ? '没有启用中的数据源：请先在「采集数据源」添加关键词搜索页、话题页或自定义网站源头'
          : '没有启用中的数据源：请先在「采集数据源」添加电商列表页或自定义网站源头')
      }
      const limit = Math.min(settings.maxItemsPerRun, COLLECTION_LIMITS.maxItemsPerRunLimit)
      const runs: RunSummary[] = []
      const controller = this.acquire(input.signal)
      try {
        for (const source of sources) {
          runs.push(await this.collectSource(source, subscription, 'manual', limit, controller.signal))
        }
      } finally {
        this.controllers.delete(controller)
      }
      if (subscription) {
        await this.deps.store.mutate((mut) => {
          const target = mut.subscriptions.find(item => item.id === subscription.id)
          if (target) target.lastRunAt = new Date().toISOString()
        })
      }
      return {
        scope: input.scope,
        runs,
        inserted: runs.reduce((sum, run) => sum + run.inserted, 0),
        failed: runs.filter(run => run.status === 'FAILED').length,
      }
    })
  }

  /** 手动导入 CSV/JSON：不经过网络，直接进入同一套去重与批次留痕。 */
  async importText(input: {
    scope: InsightScope
    text: string
    format?: string
    sourceId?: number | undefined
    purpose?: InsightPurpose | undefined
  }): Promise<RunSummary> {
    return this.enqueue(async () => {
      const db = this.deps.store.snapshot()
      const sourceId = input.sourceId ?? 0
      let purpose: InsightPurpose = input.scope === 'hotspot' ? 'hotspot' : 'trend-element'
      if (sourceId > 0) {
        const source = db.sources.find(item => item.id === sourceId)
        if (!source) throw new Error(`数据源 #${sourceId} 不存在`)
        if (source.scope !== input.scope) throw new Error('该数据源不属于当前工具')
        purpose = source.purpose
      } else if (input.purpose) {
        if (PURPOSE_SCOPES[input.purpose] !== input.scope) throw new Error('采集目的不属于当前工具')
        purpose = input.purpose
      }
      const rawRows = parseImportPayload(input.text, input.format ?? 'auto')
      if (!rawRows.length) {
        throw new Error('没有识别到可导入的记录：请检查表头（title/url 等）或 JSON 数组')
      }
      const rows = normalizeRows(rawRows, purpose)
      if (!rows.length) throw new Error('导入记录缺少标题或链接，未写入任何行')
      const run = await this.newRun({
        scope: input.scope,
        purpose,
        sourceId,
        subscriptionId: 0,
        mode: 'import',
        query: '手动导入',
      })
      const counted = await this.persistRows({
        runId: run.id,
        scope: input.scope,
        purpose,
        sourceId,
        subscriptionId: 0,
        rows,
      })
      const finished = await this.finishRun(run.id, {
        status: 'SUCCESS',
        itemCount: counted.itemCount,
        inserted: counted.inserted,
        skipped: counted.skipped,
        finishedAt: new Date().toISOString(),
      })
      return summaryOf(finished, sourceNameOf(db, sourceId))
    })
  }

  /** 抓取单个 URL 并抽取：用于「从当前链接导入」。 */
  async importUrl(input: {
    scope: InsightScope
    url: string
    purpose?: InsightPurpose | undefined
    sourceId?: number | undefined
    signal?: AbortSignal | undefined
  }): Promise<RunSummary> {
    return this.enqueue(async () => {
      const db = this.deps.store.snapshot()
      const sourceId = input.sourceId ?? 0
      let purpose: InsightPurpose = input.scope === 'hotspot' ? 'hotspot' : 'trend-element'
      let platform = 'custom'
      if (sourceId > 0) {
        const source = db.sources.find(item => item.id === sourceId)
        if (!source) throw new Error(`数据源 #${sourceId} 不存在`)
        if (source.scope !== input.scope) throw new Error('该数据源不属于当前工具')
        purpose = source.purpose
        platform = source.platform
      } else if (input.purpose) {
        if (PURPOSE_SCOPES[input.purpose] !== input.scope) throw new Error('采集目的不属于当前工具')
        purpose = input.purpose
      }
      const settings = this.deps.readSettings()
      const run = await this.newRun({
        scope: input.scope,
        purpose,
        sourceId,
        subscriptionId: 0,
        mode: 'manual',
        query: input.url,
        url: input.url,
      })
      const controller = this.acquire(input.signal)
      try {
        const rows = await collectFromUrl(
          { web: this.deps.web, llm: this.deps.llm, signal: controller.signal },
          {
            url: input.url,
            purpose,
            platform,
            limit: Math.min(settings.maxItemsPerRun, COLLECTION_LIMITS.maxItemsPerRunLimit),
          },
        )
        const counted = await this.persistRows({
          runId: run.id,
          scope: input.scope,
          purpose,
          sourceId,
          subscriptionId: 0,
          rows,
        })
        const finished = await this.finishRun(run.id, {
          status: rows.length ? (counted.inserted ? 'SUCCESS' : 'PARTIAL') : 'FAILED',
          itemCount: counted.itemCount,
          inserted: counted.inserted,
          skipped: counted.skipped,
          error: rows.length ? '' : '页面没有抽取到可落库的条目，请确认页面公开可见',
          finishedAt: new Date().toISOString(),
        })
        return summaryOf(finished, sourceNameOf(db, sourceId))
      } catch (error) {
        const failed = await this.finishRun(run.id, {
          status: 'FAILED',
          error: error instanceof Error ? error.message : String(error),
          finishedAt: new Date().toISOString(),
        })
        return summaryOf(failed, sourceNameOf(db, sourceId))
      } finally {
        this.controllers.delete(controller)
      }
    })
  }

  /** 定时任务：每分钟检查一次，只跑一个到期订阅，避免同时打满网络。 */
  async tick(now = Date.now()): Promise<void> {
    if (this.ticking) return
    const settings = this.deps.readSettings()
    if (!settings.collectionEnabled || !settings.autoCollectEnabled) return
    this.ticking = true
    try {
      const db = this.deps.store.snapshot()
      const due = db.subscriptions
        .filter(subscription => subscriptionDue(subscription, now))
        .sort((left, right) => dueAt(left) - dueAt(right))[0]
      if (!due) return
      try {
        await this.collectNow({ scope: due.scope, subscriptionId: due.id })
        this.deps.logger?.info(`智慧分析定时采集完成：${due.name}`)
      } catch (error) {
        this.deps.logger?.warn(`智慧分析定时采集失败（${due.name}）：${error instanceof Error ? error.message : String(error)}`)
      }
      await this.deps.store.mutate((mut) => {
        const target = mut.subscriptions.find(item => item.id === due.id)
        if (target) target.lastRunAt = new Date(now).toISOString()
      })
    } finally {
      this.ticking = false
    }
  }

}
