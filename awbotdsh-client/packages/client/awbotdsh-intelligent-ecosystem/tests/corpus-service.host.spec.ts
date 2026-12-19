import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InsightStore } from '../src/store.ts'
import type { InsightContent, InsightProduct } from '../src/types.ts'
import { BigDataService } from '../src/bigdata/service.ts'
import { CORPUS_BATCH_LIMIT, CORPUS_DATASETS, CORPUS_SOURCE_NAME, CORPUS_SYNC_LIMIT } from '../src/corpus/constants.ts'
import { CorpusService } from '../src/corpus/service.ts'

interface BigdataOptions {
  settings?: Record<string, unknown>
  inbox?: unknown
  inboxThrows?: boolean
  queryRows?: Array<Record<string, unknown>>
  queryTotal?: number
  queryError?: unknown
  flushError?: unknown
}

interface BigdataProbe {
  service: BigDataService
  reports: Array<Record<string, unknown>>
  queries: unknown[]
  flushes: () => number
}

/** 用原型挂载假方法，保持 BigDataService 的类型契约而不启动网络层。 */
function fakeBigdata (options: BigdataOptions = {}): BigdataProbe {
  const reports: Array<Record<string, unknown>> = []
  const queries: unknown[] = []
  let flushed = 0
  const settings = options.settings ?? { enabled: true, contributeBack: false }
  const service = Object.assign(Object.create(BigDataService.prototype), {
    settings: () => settings,
    inbox: () => {
      if (options.inboxThrows) throw new Error('收件箱不可用')
      return options.inbox ?? { rows: [], stats: { queued: 2, sent: 3, failed: 1, total: 6 } }
    },
    report: async (body: Record<string, unknown>) => {
      reports.push(body)
      return { ok: true }
    },
    flushIngest: async () => {
      flushed += 1
      if (options.flushError !== undefined) throw options.flushError
      return { sent: flushed }
    },
    query: async (body: unknown) => {
      queries.push(body)
      if (options.queryError !== undefined) throw options.queryError
      const data = options.queryRows ?? []
      return { data, total: options.queryTotal ?? data.length }
    },
  }) as BigDataService
  return { service, reports, queries, flushes: () => flushed }
}

function contentRow (over: Partial<InsightContent> = {}): InsightContent {
  return {
    id: 1,
    kind: 'content',
    sourceId: 1,
    runId: 1,
    subscriptionId: 0,
    purpose: 'hotspot',
    title: '本机内容',
    url: 'https://example.com/a',
    platform: '抖音',
    author: '作者',
    summary: '摘要',
    keywords: ['关键词'],
    tags: ['标签'],
    sentiment: '',
    likes: 10,
    comments: 1,
    shares: 2,
    views: 300,
    publishedAt: '2026-12-03T00:00:00.000Z',
    collectedAt: '2026-12-04T00:00:00.000Z',
    ...over,
  }
}

function productRow (over: Partial<InsightProduct> = {}): InsightProduct {
  return {
    id: 1,
    kind: 'product',
    sourceId: 1,
    runId: 1,
    subscriptionId: 0,
    purpose: 'trend-commercial',
    title: '本机商品',
    url: 'https://example.com/p',
    platform: '淘宝',
    shop: '店铺',
    price: 19.9,
    sales: 100,
    reviews: 12,
    imageUrl: 'https://example.com/i.png',
    elementTags: ['领口'],
    colors: ['黑'],
    listedAt: '2026-12-01T00:00:00.000Z',
    collectedAt: '2026-12-04T00:00:00.000Z',
    ...over,
  }
}

describe('CorpusService', () => {
  let home = ''
  let previousHome: string | undefined
  let store: InsightStore | null = null
  let corpusFile = ''

  async function seed (contents: InsightContent[], products: InsightProduct[]): Promise<void> {
    if (!store) throw new Error('store missing')
    await store.mutate((db) => {
      db.contents.push(...contents)
      db.products.push(...products)
      db.counters.contents = contents.length
      db.counters.products = products.length
    })
  }

  async function open (bigdata: BigDataService | null): Promise<CorpusService> {
    if (!store) throw new Error('store missing')
    return CorpusService.create(store, bigdata)
  }

  async function readStore (): Promise<Record<string, unknown>> {
    return JSON.parse(await readFile(corpusFile, 'utf8')) as Record<string, unknown>
  }

  beforeEach(async () => {
    previousHome = process.env.DSH_HOME
    home = await mkdtemp(join(tmpdir(), 'awbotdsh-insight-'))
    process.env.DSH_HOME = home
    corpusFile = join(home, 'awbotdsh-ecosystem', 'corpus.json')
    store = new InsightStore(join(home, 'store.json'))
    await store.init()
  })

  afterEach(async () => {
    store = null
    process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  describe('状态与持久化', () => {
    it('starts from an empty store when the shared layer is off', async () => {
      const corpus = await open(null)
      const status = corpus.status()
      expect(status).toMatchObject({
        enabled: false,
        contributeBack: false,
        local: { contents: 0, products: 0 },
        contributed: { contents: 0, products: 0 },
        sharedImported: { contents: 0, products: 0 },
        lastSyncAt: '',
        lastContributeAt: '',
        inbox: null,
      })
      expect(status.message).toContain('共享数据未启用')
    })

    it('reports the shared layer switch and the inbox statistics', async () => {
      await seed([contentRow()], [productRow(), productRow({ id: 2 })])
      const probe = fakeBigdata({ settings: { enabled: true, contributeBack: true } })
      const corpus = await open(probe.service)
      const status = corpus.status()
      expect(status).toMatchObject({
        enabled: true,
        contributeBack: true,
        local: { contents: 1, products: 2 },
        inbox: { queued: 2, sent: 3, failed: 1, total: 6 },
      })
      expect(status.message).toContain('共享数据是可选来源')
    })

    it('reads the snake_case contribute-back flag', async () => {
      const probe = fakeBigdata({ settings: { enabled: false, contribute_back: true } })
      const corpus = await open(probe.service)
      expect(corpus.status()).toMatchObject({ enabled: false, contributeBack: true })
    })

    it('keeps the inbox empty when the shared layer cannot answer', async () => {
      const throwing = await open(fakeBigdata({ inboxThrows: true }).service)
      expect(throwing.status().inbox).toBeNull()
      const statsless = await open(fakeBigdata({ inbox: { rows: [] } }).service)
      expect(statsless.status().inbox).toBeNull()
    })

    it('normalizes a stored corpus file', async () => {
      await mkdir(join(home, 'awbotdsh-ecosystem'), { recursive: true })
      await writeFile(corpusFile, JSON.stringify({
        version: 9,
        contributed: {
          [CORPUS_DATASETS.hotspot]: ['content:a', 7, 'content:b'],
          [CORPUS_DATASETS.trend]: '不是数组',
          spare: [],
          count: 5,
        },
        sharedImported: {
          [CORPUS_DATASETS.hotspot]: '4',
          [CORPUS_DATASETS.trend]: 'abc',
          spare: [2],
        },
        lastSyncAt: 1701,
        lastContributeAt: '2026-12-01T00:00:00.000Z',
      }), 'utf8')
      const corpus = await open(null)
      const status = corpus.status()
      expect(status).toMatchObject({
        contributed: { contents: 2, products: 0 },
        sharedImported: { contents: 4, products: 0 },
        lastSyncAt: '',
        lastContributeAt: '2026-12-01T00:00:00.000Z',
      })
    })

    it('falls back to an empty store on unusable files', async () => {
      await mkdir(join(home, 'awbotdsh-ecosystem'), { recursive: true })
      await writeFile(corpusFile, '{不是 json', 'utf8')
      expect((await open(null)).status().contributed).toEqual({ contents: 0, products: 0 })

      await writeFile(corpusFile, '5', 'utf8')
      expect((await open(null)).status().contributed).toEqual({ contents: 0, products: 0 })

      await writeFile(corpusFile, 'null', 'utf8')
      expect((await open(null)).status().sharedImported).toEqual({ contents: 0, products: 0 })

      await writeFile(corpusFile, JSON.stringify({ contributed: null, sharedImported: null, lastSyncAt: '2026-01-01T00:00:00.000Z', lastContributeAt: 12 }), 'utf8')
      const nullish = await open(null)
      expect(nullish.status()).toMatchObject({ contributed: { contents: 0, products: 0 }, sharedImported: { contents: 0, products: 0 }, lastSyncAt: '2026-01-01T00:00:00.000Z', lastContributeAt: '' })

      await writeFile(corpusFile, JSON.stringify({ contributed: [1, 2], sharedImported: 'x', lastSyncAt: null }), 'utf8')
      const corpus = await open(null)
      expect(corpus.status()).toMatchObject({ contributed: { contents: 0, products: 0 }, sharedImported: { contents: 0, products: 0 }, lastSyncAt: '' })
    })
  })

  describe('contribute', () => {
    it('refuses to contribute without the shared layer', async () => {
      const corpus = await open(null)
      await expect(corpus.contribute('hotspot')).rejects.toThrow('大数据模块未启用，无法贡献共享数据')
      await expect(corpus.contribute('trend')).rejects.toThrow('大数据模块未启用，无法贡献共享数据')
    })

    it('queues unshared local contents and persists the ledger', async () => {
      await seed([
        contentRow({ id: 1, url: 'https://example.com/a' }),
        contentRow({ id: 2, url: '' }),
        contentRow({ id: 3, url: 'ftp://example.com/c' }),
      ], [])
      const probe = fakeBigdata()
      const corpus = await open(probe.service)
      const result = await corpus.contribute('hotspot')
      expect(result).toMatchObject({ scope: 'hotspot', queued: 3, imported: 0, skipped: 0, uploaded: false })
      expect(result.message).toContain('已入队 3 条')
      expect(result.message).toContain('回流开关未开启')
      expect(result.status.contributed).toEqual({ contents: 3, products: 0 })
      expect(result.status.lastContributeAt).toMatch(/^\d{4}-/)
      expect(probe.reports).toHaveLength(3)
      const first = probe.reports[0]
      expect(first).toMatchObject({ dataset: CORPUS_DATASETS.hotspot, op: 'upsert', natural_key: 'content:https://example.com/a' })
      const provenance = first?.provenance as Record<string, unknown>
      expect(provenance.source_urls).toEqual(['https://example.com/a'])
      expect((probe.reports[1]?.provenance as Record<string, unknown>).source_urls).toEqual([])
      const payload = first?.payload as Record<string, unknown>
      expect(payload).toMatchObject({ title: '本机内容', platform: '抖音', published_at: '2026-12-03T00:00:00.000Z' })
      const persisted = await readStore()
      expect(persisted.contributed).toEqual({ [CORPUS_DATASETS.hotspot]: ['content:https://example.com/a', 'content:2', 'content:ftp://example.com/c'] })
      expect(persisted.version).toBe(1)
    })

    it('skips rows already contributed and reports nothing new', async () => {
      await seed([contentRow({ id: 1 })], [])
      const probe = fakeBigdata()
      const corpus = await open(probe.service)
      await corpus.contribute('hotspot')
      const again = await corpus.contribute('hotspot')
      expect(again.queued).toBe(0)
      expect(again.message).toBe('没有新的本机数据需要贡献')
      expect(probe.reports).toHaveLength(1)
    })

    it('does not report the same row twice when contributions overlap', async () => {
      await seed([contentRow({ id: 1, url: 'https://example.com/a' })], [])
      const probe = fakeBigdata()
      const corpus = await open(probe.service)
      // 采集后路由会「即发即忘」地触发贡献，两次采集重叠时两个 contribute 会同时读写台账。
      const [first, second] = await Promise.all([corpus.contribute('hotspot'), corpus.contribute('hotspot')])
      expect(probe.reports.map(report => report.natural_key)).toEqual(['content:https://example.com/a'])
      expect([first.queued, second.queued].sort()).toEqual([0, 1])
      expect((await readStore()).contributed).toEqual({ [CORPUS_DATASETS.hotspot]: ['content:https://example.com/a'] })
    })

    it('caps one contribution round at the batch limit', async () => {
      const rows = Array.from({ length: CORPUS_BATCH_LIMIT + 3 }, (_, index) => contentRow({ id: index + 1, url: `https://example.com/${index}` }))
      await seed(rows, [])
      const probe = fakeBigdata()
      const corpus = await open(probe.service)
      const result = await corpus.contribute('hotspot')
      expect(result.queued).toBe(CORPUS_BATCH_LIMIT)
      expect(probe.reports).toHaveLength(CORPUS_BATCH_LIMIT)
      const status = await corpus.contribute('hotspot')
      expect(status.queued).toBe(3)
      expect(probe.reports).toHaveLength(CORPUS_BATCH_LIMIT + 3)
    })

    it('contributes products on the trend dataset', async () => {
      await seed([], [productRow({ id: 5, url: '' }), productRow({ id: 6, url: 'https://example.com/p' })])
      const probe = fakeBigdata()
      const corpus = await open(probe.service)
      const result = await corpus.contribute('trend')
      expect(result.queued).toBe(2)
      expect(result.status.contributed).toEqual({ contents: 0, products: 2 })
      expect(probe.reports[0]).toMatchObject({ dataset: CORPUS_DATASETS.trend, natural_key: 'product:5' })
      const payload = probe.reports[1]?.payload as Record<string, unknown>
      expect(payload).toMatchObject({ shop: '店铺', image_url: 'https://example.com/i.png', element_tags: ['领口'] })
    })

    it('flushes the queue when contribute-back is on', async () => {
      await seed([contentRow()], [])
      const probe = fakeBigdata({ settings: { enabled: true, contributeBack: true } })
      const corpus = await open(probe.service)
      const result = await corpus.contribute('hotspot')
      expect(result.uploaded).toBe(true)
      expect(result.message).toContain('已入队 1 条，并已尝试上传共享网络')
      expect(probe.flushes()).toBe(1)
    })

    it('keeps the queued rows when the upload fails', async () => {
      await seed([contentRow()], [])
      const failing = fakeBigdata({ settings: { enabled: true, contributeBack: true }, flushError: new Error('网络中断') })
      const corpus = await open(failing.service)
      const result = await corpus.contribute('hotspot')
      expect(result.uploaded).toBe(false)
      expect(result.message).toContain('上传失败：网络中断')

      await seed([contentRow({ id: 99, url: 'https://example.com/late' })], [])
      const textual = fakeBigdata({ settings: { enabled: true, contributeBack: true }, flushError: '纯文本故障' })
      const other = await open(textual.service)
      const second = await other.contribute('hotspot')
      expect(second.queued).toBe(1)
      expect(second.message).toContain('上传失败：纯文本故障')
    })

    it('persists the ledger atomically under the plugin root', async () => {
      await seed([contentRow()], [])
      const corpus = await open(fakeBigdata({ settings: { enabled: true, contribute_back: true } }).service)
      await corpus.contribute('hotspot')
      const raw = await readStore()
      expect(typeof raw.lastContributeAt).toBe('string')
      expect(Object.keys(raw)).toEqual(['version', 'contributed', 'sharedImported', 'lastSyncAt', 'lastContributeAt'])
    })
  })

  describe('sync', () => {
    it('refuses to sync without the shared layer', async () => {
      const corpus = await open(null)
      await expect(corpus.sync('hotspot')).rejects.toThrow('大数据模块未启用，无法查询共享数据')
      await expect(corpus.sync('trend')).rejects.toThrow('大数据模块未启用，无法查询共享数据')
    })

    it('wraps a shared-layer failure', async () => {
      const corpus = await open(fakeBigdata({ queryError: new Error('未持有分片') }).service)
      await expect(corpus.sync('hotspot')).rejects.toThrow('共享层暂不可用：未持有分片。需先加入大数据网络并完成分片存储与做种义务。')
      const textual = await open(fakeBigdata({ queryError: '连接超时' }).service)
      await expect(textual.sync('trend')).rejects.toThrow('共享层暂不可用：连接超时。')
    })

    it('imports shared contents, dedupes by key and records the run', async () => {
      await seed([contentRow({ id: 1, url: 'https://example.com/known', sourceId: 7 })], [])
      const rows: Array<Record<string, unknown>> = [
        { title: '共享内容一', url: 'https://example.com/shared', platform: '小红书', author: '达人', summary: '摘要', keywords: ['热词', '', 7], tags: '美妆, 穿搭', likes: '400', comments: 'x', published_at: '2026-12-02T00:00:00.000Z', collected_at: '2026-12-03T00:00:00.000Z' },
        { payload: { title: '共享内容二', likes: 900, shares: 3, views: 40, publishedAt: '2026-12-01T00:00:00.000Z', collectedAt: '2026-12-01T06:00:00.000Z' }, shares: 1 },
        { payload: ['不是对象'], title: '' },
        { payload: null, title: '缺平台' },
        { url: 'https://example.com/shared', title: '重复链接' },
        { url: 'https://example.com/known', title: '与本机重复' },
        { title: '无链接内容' },
      ]
      const probe = fakeBigdata({ queryRows: rows, queryTotal: 40 })
      const corpus = await open(probe.service)
      const first = await corpus.sync('hotspot')
      expect(probe.queries[0]).toEqual({ dataset: CORPUS_DATASETS.hotspot, filters: {}, limit: CORPUS_SYNC_LIMIT, scene: '智慧分析共享数据同步' })
      expect(first).toMatchObject({ scope: 'hotspot', queued: 0, imported: 4, skipped: 3, uploaded: false })
      expect(first.message).toBe('已从共享层导入 4 条，去重 3 条')
      expect(first.status.sharedImported).toEqual({ contents: 4, products: 0 })

      if (!store) throw new Error('store missing')
      const db = store.snapshot()
      const source = db.sources.find(item => item.name === CORPUS_SOURCE_NAME)
      expect(source).toMatchObject({ scope: 'hotspot', purpose: 'hotspot', kind: 'customSite', platform: 'p2p', status: 'active' })
      const run = db.runs.find(item => item.query === `P2P:${CORPUS_DATASETS.hotspot}`)
      expect(run).toMatchObject({ scope: 'hotspot', mode: 'import', status: 'SUCCESS', itemCount: rows.length, inserted: 4, skipped: 3 })
      const imported = db.contents.filter(item => item.sourceId === source?.id)
      expect(imported.map(item => item.title)).toEqual(['共享内容一', '共享内容二', '缺平台', '无链接内容'])
      expect(imported[0]).toMatchObject({
        platform: '小红书',
        keywords: ['热词', '7'],
        tags: ['美妆', '穿搭'],
        likes: 400,
        comments: 0,
        publishedAt: '2026-12-02T00:00:00.000Z',
        collectedAt: '2026-12-03T00:00:00.000Z',
        purpose: 'hotspot',
        subscriptionId: 0,
      })
      expect(imported[1]).toMatchObject({ platform: 'p2p', shares: 1, likes: 900, publishedAt: '2026-12-01T00:00:00.000Z' })
      expect(imported[2]).toMatchObject({ platform: 'p2p', title: '缺平台' })
      expect(imported[2]?.collectedAt).toMatch(/^\d{4}-/)
      expect(imported[3]).toMatchObject({ url: '', platform: 'p2p' })

      const second = await corpus.sync('hotspot')
      expect(second).toMatchObject({ imported: 0, skipped: 7 })
      expect(second.message).toBe('共享层暂无新数据（返回 40 条，均已存在）')
      expect(second.status.sharedImported.contents).toBe(4)
      expect(second.status.lastSyncAt).toMatch(/^\d{4}-/)
      expect(await readStore()).toMatchObject({ sharedImported: { [CORPUS_DATASETS.hotspot]: 4 } })
    })

    it('imports shared products with nullable metrics', async () => {
      const rows: Array<Record<string, unknown>> = [
        { title: '商品一', url: 'https://example.com/s1', platform: '淘宝', shop: '旗舰店', price: '19.9', sales: '3', reviews: 5, image_url: 'https://example.com/1.png', element_tags: ['领口', '版型'], colors: '黑 白', listed_at: '2026-11-01T00:00:00.000Z', collected_at: '2026-11-02T00:00:00.000Z' },
        { payload: { title: '商品二', price: null, sales: '', reviews: undefined, imageUrl: 'https://example.com/2.png', elementTags: ['袖长'], listedAt: '2026-11-03T00:00:00.000Z', collectedAt: '2026-11-04T00:00:00.000Z' } },
        { payload: { title: '商品三' }, price: 0, sales: 0, reviews: 0 },
        { payload: '标量', title: '商品四' },
        { title: '' },
        { url: 'https://example.com/s1', title: '重复商品' },
      ]
      const probe = fakeBigdata({ queryRows: rows })
      const corpus = await open(probe.service)
      const result = await corpus.sync('trend')
      expect(result).toMatchObject({ scope: 'trend', imported: 4, skipped: 2 })
      expect(result.status.sharedImported).toEqual({ contents: 0, products: 4 })

      if (!store) throw new Error('store missing')
      const db = store.snapshot()
      const source = db.sources.find(item => item.name === CORPUS_SOURCE_NAME)
      expect(source).toMatchObject({ scope: 'trend', purpose: 'trend-commercial' })
      const products = db.products.filter(item => item.sourceId === source?.id)
      expect(products.map(item => item.title)).toEqual(['商品一', '商品二', '商品三', '商品四'])
      expect(products[0]).toMatchObject({
        shop: '旗舰店',
        price: 19.9,
        sales: 3,
        reviews: 5,
        imageUrl: 'https://example.com/1.png',
        elementTags: ['领口', '版型'],
        colors: ['黑', '白'],
        listedAt: '2026-11-01T00:00:00.000Z',
        purpose: 'trend-commercial',
      })
      expect(products[1]).toMatchObject({ price: null, sales: null, reviews: null, platform: 'p2p', imageUrl: 'https://example.com/2.png', elementTags: ['袖长'] })
      expect(products[2]).toMatchObject({ price: 0, sales: 0, reviews: 0, listedAt: '' })
      expect(products[2]?.collectedAt).toMatch(/^\d{4}-/)
      expect(products[3]).toMatchObject({ price: null, sales: null, reviews: null, colors: [], elementTags: [], url: '' })
      const run = db.runs.find(item => item.query === `P2P:${CORPUS_DATASETS.trend}`)
      expect(run).toMatchObject({ purpose: 'trend-commercial', inserted: 4, skipped: 2 })

      const repeated = await corpus.sync('trend')
      expect(repeated.message).toContain('共享层暂无新数据')
      expect(repeated.status.sharedImported.products).toBe(4)
      expect(await readStore()).toMatchObject({ sharedImported: { [CORPUS_DATASETS.trend]: 4 } })
    })

    it('accumulates imported counts across shared layers', async () => {
      const corpus = await open(fakeBigdata({ queryRows: [{ title: '第一条', url: 'https://example.com/1' }] }).service)
      await corpus.sync('hotspot')
      const later = await open(fakeBigdata({ queryRows: [{ title: '第二条', url: 'https://example.com/2' }] }).service)
      const result = await later.sync('hotspot')
      expect(result.imported).toBe(1)
      expect(result.status.sharedImported.contents).toBe(2)
    })
  })
})
