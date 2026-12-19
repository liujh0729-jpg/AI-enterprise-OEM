import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  collectFromSearch,
  collectFromUrl,
  dedupeUrl,
  htmlToText,
  normalizeContentRow,
  normalizeDate,
  normalizeProductRow,
  normalizeRows,
  parseCount,
  parseDelimited,
  parseImportPayload,
  parsePrice,
  rowKey,
  splitList,
  type CollectedRow,
  type CollectDeps,
} from '../src/collect.ts'
import { InsightCollector, subscriptionDue, type CollectorDeps } from '../src/collector.ts'
import { InsightStore } from '../src/store.ts'
import type { LlmRunner } from '../src/llm.ts'
import type {
  InsightCounterKey,
  InsightContent,
  InsightDatabase,
  InsightProduct,
  InsightRun,
  InsightSettings,
  InsightSource,
  InsightSubscription,
} from '../src/types.ts'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const DAY = 86_400_000
const iso = (offsetMs = 0): string => new Date(NOW + offsetMs).toISOString()

const settings: InsightSettings = {
  parserSelection: null,
  collectionEnabled: true,
  autoCollectEnabled: true,
  maxItemsPerRun: 10,
  mediaApiEnabled: false,
}

function emptyDb(overrides: Partial<InsightDatabase> = {}): InsightDatabase {
  return {
    version: 1,
    counters: { sources: 0, subscriptions: 0, runs: 0, contents: 0, products: 0, reports: 0, prospects: 0 },
    sources: [],
    subscriptions: [],
    runs: [],
    contents: [],
    products: [],
    reports: [],
    favorites: [],
    prospects: [],
    ...overrides,
  }
}

function countersOf(overrides: Partial<InsightDatabase> = {}): InsightDatabase {
  return emptyDb(overrides)
}

function sourceOf(overrides: Partial<InsightSource> = {}): InsightSource {
  return {
    id: 1,
    name: '示例列表页',
    scope: 'trend',
    purpose: 'trend-element',
    kind: 'customSite',
    platform: 'custom',
    keyword: '',
    urlTemplate: 'https://example.com/list',
    siteUrl: '',
    pageObject: 'custom',
    loginRequired: false,
    status: 'active',
    note: '',
    createdAt: iso(-DAY),
    updatedAt: iso(-DAY),
    ...overrides,
  }
}

function subscriptionOf(overrides: Partial<InsightSubscription> = {}): InsightSubscription {
  return {
    id: 1,
    name: '每日趋势',
    scope: 'trend',
    purpose: 'trend-element',
    sourceIds: [1],
    frequency: 'daily',
    status: 'active',
    lastRunAt: null,
    createdAt: iso(-DAY),
    updatedAt: iso(-DAY),
    ...overrides,
  }
}

function contentOf(id: number, overrides: Partial<InsightContent> = {}): InsightContent {
  return {
    id,
    kind: 'content',
    sourceId: 0,
    runId: 0,
    subscriptionId: 0,
    purpose: 'hotspot',
    title: `内容 ${id}`,
    url: `https://example.com/content/${id}`,
    platform: 'xiaohongshu',
    author: '',
    summary: '',
    keywords: [],
    tags: [],
    sentiment: '',
    likes: 0,
    comments: 0,
    shares: 0,
    views: 0,
    publishedAt: iso(-3_600_000),
    collectedAt: iso(-3_600_000),
    ...overrides,
  }
}

function productOf(id: number, overrides: Partial<InsightProduct> = {}): InsightProduct {
  return {
    id,
    kind: 'product',
    sourceId: 0,
    runId: 0,
    subscriptionId: 0,
    purpose: 'trend-element',
    title: `商品 ${id}`,
    url: `https://shop.example/item/${id}`,
    platform: 'taobao',
    shop: '',
    price: 100,
    sales: 10,
    reviews: 1,
    imageUrl: '',
    elementTags: ['针织'],
    colors: ['#aabbcc'],
    listedAt: iso(-3_600_000),
    collectedAt: iso(-3_600_000),
    ...overrides,
  }
}

function runOf(id: number): InsightRun {
  return {
    id,
    scope: 'trend',
    purpose: 'trend-element',
    sourceId: 1,
    subscriptionId: 0,
    mode: 'manual',
    status: 'SUCCESS',
    startedAt: iso(-DAY),
    finishedAt: iso(-DAY),
    itemCount: 1,
    inserted: 1,
    skipped: 0,
    error: '',
    query: '历史批次',
    url: 'https://example.com/list',
  }
}

type StoreHooks = {
  before?: (draft: InsightDatabase, index: number) => void
  after?: (draft: InsightDatabase, index: number) => void
}

/** 内存版数据层：跳过落盘，让超限与异常场景可以低成本构造。 */
function memoryStore(initial: InsightDatabase, hooks: StoreHooks = {}): InsightStore {
  let db = structuredClone(initial)
  let calls = 0
  const methods = {
    snapshot: (): InsightDatabase => structuredClone(db),
    mutate: async <T>(work: (draft: InsightDatabase) => T | Promise<T>): Promise<T> => {
      const index = calls
      calls += 1
      const draft = structuredClone(db)
      hooks.before?.(draft, index)
      const result = await work(draft)
      hooks.after?.(draft, index)
      db = draft
      return result
    },
    nextId: (draft: InsightDatabase, key: InsightCounterKey): number => {
      const next = (draft.counters[key] || 0) + 1
      draft.counters[key] = next
      return next
    },
  }
  return Object.assign(Object.create(InsightStore.prototype) as InsightStore, methods)
}

type CollectFetch = NonNullable<CollectDeps['web']['fetch']>
type CollectSearch = NonNullable<CollectDeps['web']['search']>

function htmlBody(text: string): Awaited<ReturnType<CollectFetch>> {
  return { statusCode: 200, truncated: false, body: { kind: 'html', content: text } }
}

const pageHtml = '<div>' + '公开商品列表页正文，包含可抽取的展示值。'.repeat(4) + '</div>'

const extractedRows: CollectedRow[] = [{
  kind: 'product',
  title: '针织开衫',
  url: 'https://shop.example/item/1',
  platform: 'custom',
  shop: '示例店',
  price: 199,
  sales: 12_000,
  reviews: 300,
  imageUrl: '',
  elementTags: ['针织', '秋冬'],
  colors: ['#aabbcc'],
  listedAt: iso(-3_600_000),
}]

function llmReturning(value: unknown): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'test', model: 'test' }),
    complete: async () => '',
    json: async () => value,
  }
}

function collectDeps(input: {
  fetch?: CollectFetch
  search?: CollectSearch
  reply?: unknown
  signal?: AbortSignal
} = {}): CollectDeps {
  return {
    web: {
      fetch: input.fetch ?? (async () => htmlBody(pageHtml)),
      search: input.search ?? (async () => ({ sources: [] })),
    },
    llm: llmReturning(input.reply ?? []),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
}

describe('collect text helpers', () => {
  it('strips page noise, decodes entities and honours the character limit', () => {
    const html = '<html><head><style>.a{color:red}</style></head><body>'
      + '<script>var a = 1</script><noscript>降级</noscript><!-- 注释 -->'
      + '<p>正文 &amp; 摘要 &lt;tag&gt; &quot;quoted&quot; &#39;single&#39; &nbsp;done</p></body></html>'
    expect(htmlToText(html)).toBe('正文 & 摘要 <tag> "quoted" \'single\' done')
    expect(htmlToText('<p>abcdefghij</p>', 3)).toBe('abc')
  })

  it('parses displayed counts from numbers and unit strings', () => {
    expect(parseCount(1234)).toBe(1234)
    expect(parseCount(Number.NaN)).toBeNull()
    expect(parseCount(-5)).toBeNull()
    expect(parseCount(null)).toBeNull()
    expect(parseCount('暂无')).toBeNull()
    expect(parseCount('1,234')).toBe(1234)
    expect(parseCount('1.2万')).toBe(12_000)
    expect(parseCount('2w')).toBe(20_000)
    expect(parseCount('3W')).toBe(30_000)
    expect(parseCount('4亿')).toBe(400_000_000)
    expect(parseCount('5k')).toBe(5000)
    expect(parseCount('6 K')).toBe(6000)
    expect(parseCount('7')).toBe(7)
    expect(parseCount('9'.repeat(400))).toBeNull()
  })

  it('parses displayed prices and rounds to cents', () => {
    expect(parsePrice(199.9)).toBe(199.9)
    expect(parsePrice(199.999)).toBe(200)
    expect(parsePrice(Number.NaN)).toBeNull()
    expect(parsePrice(-1)).toBeNull()
    expect(parsePrice(true)).toBeNull()
    expect(parsePrice('面议')).toBeNull()
    expect(parsePrice('￥1,234.5')).toBe(1234.5)
    expect(parsePrice('¥2万')).toBe(20_000)
    expect(parsePrice('$3w')).toBe(30_000)
    expect(parsePrice('€4W')).toBe(40_000)
    expect(parsePrice('£5亿')).toBe(500_000_000)
    expect(parsePrice('6k')).toBe(6000)
    expect(parsePrice('7K')).toBe(7000)
    expect(parsePrice('8')).toBe(8)
    expect(parsePrice('9'.repeat(400))).toBeNull()
  })

  it('normalizes epoch and textual dates without guessing', () => {
    expect(normalizeDate(1_700_000_000)).toBe('2023-11-14T22:13:20.000Z')
    expect(normalizeDate(1_700_000_000_000)).toBe('2023-11-14T22:13:20.000Z')
    // A value above 1e12 is read as epoch millis, so an implausible digit run still lands
    // on a real date; only values outside the Date range fall back to empty.
    expect(normalizeDate(9_999_999_999_999)).toBe('2286-11-20T17:46:39.999Z')
    expect(normalizeDate(8_640_000_000_000_001)).toBe('')
    expect(normalizeDate(Number.NaN)).toBe('')
    expect(normalizeDate({ })).toBe('')
    expect(normalizeDate('   ')).toBe('')
    expect(normalizeDate('1700000000')).toBe('2023-11-14T22:13:20.000Z')
    expect(normalizeDate('1700000000000')).toBe('2023-11-14T22:13:20.000Z')
    expect(normalizeDate('9999999999999')).toBe('2286-11-20T17:46:39.999Z')
    expect(normalizeDate('99999999999999999')).toBe('')
    expect(normalizeDate('2026-12-01 10:00')).toContain('2026-12-01T')
    expect(normalizeDate('2026-12-01T10:00:00Z')).toBe('2026-12-01T10:00:00.000Z')
    expect(normalizeDate('昨天')).toBe('')
  })

  it('splits tag-ish values into deduped lists', () => {
    expect(splitList(['针织', ' 针织 ', '', 12])).toEqual(['针织', '12'])
    expect(splitList(12)).toEqual([])
    expect(splitList('a,，、b|c/d#e;；a')).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(splitList(Array.from({ length: 30 }, (_item, index) => `t${index}`))).toHaveLength(20)
  })

  it('drops tracking parameters before building the dedupe anchor', () => {
    expect(dedupeUrl('')).toBe('')
    expect(dedupeUrl('not a url')).toBe('not a url')
    expect(dedupeUrl('https://A.example/p?utm_source=1&spm=x&share_y=1&from_z=1&_source=w&id=2#frag'))
      .toBe('https://a.example/p?id=2')
    expect(rowKey(extractedRows[0]!)).toBe('url:https://shop.example/item/1')
    expect(rowKey({ ...extractedRows[0]!, url: '', title: ' 针织开衫 ' })).toBe('product:custom:针织开衫')
  })

  it('parses delimited text across delimiters, quotes and blank lines', () => {
    expect(parseDelimited('')).toEqual([])
    expect(parseDelimited('标题')).toEqual([])
    expect(parseDelimited('标题,链接\n只有表头')).toEqual([{ title: '只有表头', url: '' }])
    const semicolons = parseDelimited('﻿标题;链接;标签\n甲;https://a.example;x；y')
    expect(semicolons).toEqual([{ title: '甲', url: 'https://a.example', tags: 'x；y' }])
    const tabs = parseDelimited('title\turl\n"带""引号"\t2')
    expect(tabs[0]?.title).toBe('带"引号')
    const crlf = parseDelimited('a,b,c\r\n1,2\r\n\r\n3,4,5\r\n')
    expect(crlf).toEqual([{ a: '1', b: '2', c: '' }, { a: '3', b: '4', c: '5' }])
    expect(parseDelimited('a,b\n1,2\n')).toEqual([{ a: '1', b: '2' }])
    expect(parseDelimited(',b\n1,2')).toEqual([{ b: '2' }])
  })

  it('parses import payloads in json and delimited forms', () => {
    expect(parseImportPayload('')).toEqual([])
    expect(parseImportPayload('[1,"x",{"title":"A"}]')).toEqual([{ title: 'A' }])
    expect(parseImportPayload('{"rows":[{"title":"B"}]}')).toEqual([{ title: 'B' }])
    expect(parseImportPayload('{"data":[{"title":"C"}]}')).toEqual([{ title: 'C' }])
    expect(parseImportPayload('{"contents":[{"title":"D"}]}')).toEqual([{ title: 'D' }])
    expect(parseImportPayload('{"products":[{"title":"E"}]}')).toEqual([{ title: 'E' }])
    expect(parseImportPayload('{"items":[3,{"title":"F"}]}')).toEqual([{ title: 'F' }])
    expect(parseImportPayload('"scalar"')).toEqual([])
    expect(() => parseImportPayload('{"foo":1}')).toThrow('记录数组')
    expect(() => parseImportPayload('{oops', 'json')).toThrow('JSON 解析失败')
    expect(() => parseImportPayload('{"a":1', 'json')).toThrow('JSON 解析失败')
    expect(parseImportPayload('标题,链接\n甲,https://a.example', 'csv')).toEqual([{ title: '甲', url: 'https://a.example' }])
  })

  it('normalizes content rows with fallbacks and empty guards', () => {
    expect(normalizeContentRow({ title: '  ', url: '' })).toBeNull()
    expect(normalizeContentRow({ name: '名称', url: undefined }, { url: 'https://fallback.example/1' })).toMatchObject({
      title: '名称',
      url: 'https://fallback.example/1',
      platform: 'unknown',
    })
    const row = normalizeContentRow({
      url: 'https://example.com/x',
      platform: '',
      author: 42,
      summary: 'x'.repeat(3000),
      keywords: ['a', 'b'],
      tags: '标签1、标签2',
      sentiment: 'positive',
      likes: '1.2万',
      comments: 3,
      shares: null,
      views: 'x',
      publishedAt: '2026-12-01 10:00',
    }, { platform: 'weibo' })
    if (!row) throw new Error('content row missing')
    expect(row.title).toBe('https://example.com/x')
    expect(row.platform).toBe('weibo')
    expect(row.author).toBe('42')
    expect(row.summary).toHaveLength(1200)
    expect(row.keywords).toEqual(['a', 'b'])
    expect(row.tags).toEqual(['标签1', '标签2'])
    expect(row.likes).toBe(12_000)
    expect(row.comments).toBe(3)
    expect(row.shares).toBe(0)
    expect(row.views).toBe(0)
    expect(row.publishedAt).toContain('2026-12-01T')
  })

  it('normalizes product rows with fallbacks and empty guards', () => {
    expect(normalizeProductRow({ title: '', url: '   ' })).toBeNull()
    const row = normalizeProductRow({
      title: '针织衫',
      link: 'https://shop.example/2',
      平台: 'tmall',
      店铺: '店',
      价格: '￥199',
      销量: '1万',
      comments: '12',
      image: 'https://img.example/1.png',
      tags: '针织/秋冬',
      色彩: '黑,白',
      上新时间: '2026-11-30',
    })
    if (!row) throw new Error('product row missing')
    expect(row.platform).toBe('tmall')
    expect(row.shop).toBe('店')
    expect(row.price).toBe(199)
    expect(row.sales).toBe(10_000)
    expect(row.reviews).toBe(12)
    expect(row.imageUrl).toBe('https://img.example/1.png')
    expect(row.elementTags).toEqual(['针织', '秋冬'])
    expect(row.colors).toEqual(['黑', '白'])
    expect(row.listedAt).toContain('2026-11-30')
    expect(normalizeProductRow({ title: 'T', url: 'https://shop.example/4' }, { platform: '' })).toMatchObject({ platform: 'unknown' })
  })

  it('routes rows to the kind implied by the collection purpose', () => {
    const rows = [{ title: '针织开衫', url: 'https://shop.example/3', price: '99' }, { url: '' }]
    expect(normalizeRows(rows, 'trend-element')).toHaveLength(1)
    expect(normalizeRows(rows, 'hotspot')[0]).toMatchObject({ kind: 'content', title: '针织开衫' })
  })
})

describe('collectFromUrl', () => {
  it('extracts rows from a readable html page', async () => {
    const rows = await collectFromUrl(
      collectDeps({ reply: [{ title: '针织开衫', url: 'https://shop.example/item/1', price: '199' }, 7, null] }),
      { url: 'https://example.com/list', purpose: 'trend-element', platform: 'custom', limit: 1 },
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'product', title: '针织开衫' })
  })

  it('reads plain text bodies and accepts wrapped model replies', async () => {
    const rows = await collectFromUrl(
      collectDeps({
        fetch: async () => ({
          statusCode: 200,
          truncated: true,
          body: { kind: 'text', content: '纯文本正文，长度足够进入抽取环节。'.repeat(3) },
        }),
        reply: { items: [{ title: 'A', url: 'https://shop.example/a' }] },
      }),
      { url: 'https://example.com/list', purpose: 'trend-element' },
    )
    expect(rows.map(row => row.title)).toEqual(['A'])
    const fromRows = await collectFromUrl(
      collectDeps({ reply: { rows: [{ title: 'B', url: 'https://shop.example/b' }] } }),
      { url: 'https://example.com/list', purpose: 'trend-element' },
    )
    expect(fromRows.map(row => row.title)).toEqual(['B'])
    const fromData = await collectFromUrl(
      collectDeps({ reply: { data: [{ title: 'C', url: 'https://shop.example/c' }] } }),
      { url: 'https://example.com/list', purpose: 'trend-element' },
    )
    expect(fromData.map(row => row.title)).toEqual(['C'])
  })

  it('returns nothing when the model cannot supply rows', async () => {
    expect(await collectFromUrl(
      collectDeps({ reply: { other: 1 } }),
      { url: 'https://example.com/list', purpose: 'trend-element' },
    )).toEqual([])
    expect(await collectFromUrl(
      collectDeps({ reply: 'not json' }),
      { url: 'https://example.com/list', purpose: 'trend-element' },
    )).toEqual([])
  })

  it('reports unreadable pages and stops on short bodies', async () => {
    await expect(collectFromUrl(
      collectDeps({ fetch: async () => ({ statusCode: 403, truncated: false, body: { kind: 'text', content: 'x'.repeat(200) } }) }),
      { url: 'https://example.com/list', purpose: 'trend-element' },
    )).rejects.toThrow('HTTP 403')
    const short = await collectFromUrl(
      collectDeps({ fetch: async () => ({ statusCode: 200, truncated: false, body: { kind: 'html', content: '<p>短</p>' } }) }),
      { url: 'https://example.com/list', purpose: 'trend-element' },
    )
    expect(short).toEqual([])
  })

  it('refuses non-public URLs before fetching them', async () => {
    let fetched = 0
    const deps = collectDeps({
      fetch: async () => {
        fetched += 1
        return htmlBody(pageHtml)
      },
    })
    for (const url of ['http://127.0.0.1:8080/admin', 'http://169.254.169.254/latest/meta-data', 'file:///etc/passwd', 'http://192.168.1.1/']) {
      await expect(collectFromUrl(deps, { url, purpose: 'trend-element' }), url).rejects.toThrow('拒绝抓取')
    }
    expect(fetched).toBe(0)
  })
})

describe('collectFromSearch', () => {
  const sources = [
    { url: 'https://weibo.com/1', title: ' 早C晚A 讨论 ', summary: '讨论摘要', publishedAt: '2026-12-01 09:00' },
    { url: 'https://weibo.com/2', title: '', snippet: '只给摘要的一条' },
    { url: 'https://weibo.com/3' },
    { url: 'https://weibo.com/4', title: '第四条', summary: '' },
  ]

  it('builds candidate rows then enriches them with the model', async () => {
    const rows = await collectFromSearch(
      collectDeps({
        search: async () => ({ sources }),
        reply: [
          { keywords: '早C晚A, 护肤', tags: '#话题', sentiment: 'positive', summary: '模型摘要', likes: '1.2万', comments: 3, shares: '4', views: 5 },
          { keywords: [], summary: '' },
          5,
        ],
      }),
      { query: '早C晚A 微博', platform: 'weibo', purpose: 'hotspot', limit: 4 },
    )
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({
      keywords: ['早C晚A', '护肤'],
      tags: ['话题'],
      sentiment: 'positive',
      summary: '模型摘要',
      likes: 12_000,
      comments: 3,
      shares: 4,
      views: 5,
      publishedAt: '2026-12-01T01:00:00.000Z',
    })
    expect(rows[1]).toMatchObject({ title: 'https://weibo.com/2', keywords: [], summary: '只给摘要的一条', likes: 0 })
    expect(rows[2]).toMatchObject({ title: 'https://weibo.com/3', platform: 'weibo', summary: '' })
    expect(rows[3]).toMatchObject({ title: '第四条' })
  })

  it('keeps the base rows when the model is unavailable', async () => {
    const deps = collectDeps({ search: async () => ({ sources }) })
    deps.llm = { ...llmReturning([]), json: async () => { throw new Error('模型不可用') } }
    const rows = await collectFromSearch(deps, { query: '早C晚A', purpose: 'hotspot' })
    expect(rows).toHaveLength(4)
    expect(rows[1]).toMatchObject({ title: 'https://weibo.com/2', platform: 'unknown', keywords: [] })
  })

  it('ignores non-array enrichment payloads', async () => {
    const rows = await collectFromSearch(
      collectDeps({ search: async () => ({ sources }), reply: { nope: true } }),
      { query: '早C晚A', purpose: 'hotspot' },
    )
    expect(rows).toHaveLength(4)
    const [head] = rows
    if (head?.kind !== 'content') throw new Error('content row missing')
    expect(head.keywords).toEqual([])
  })

  it('returns nothing for empty results or non-hotspot purposes', async () => {
    expect(await collectFromSearch(collectDeps(), { query: 'x', purpose: 'hotspot' })).toEqual([])
    expect(await collectFromSearch(
      collectDeps({ search: async () => ({ sources }) }),
      { query: 'x', purpose: 'trend-element' },
    )).toEqual([])
  })
})

describe('subscription scheduling', () => {
  it('marks only active non-manual plans past their window', () => {
    expect(subscriptionDue(subscriptionOf({ frequency: 'manual' }), NOW)).toBe(false)
    expect(subscriptionDue(subscriptionOf({ status: 'paused' }), NOW)).toBe(false)
    expect(subscriptionDue(subscriptionOf({ lastRunAt: null }), NOW)).toBe(true)
    expect(subscriptionDue(subscriptionOf({ lastRunAt: iso(-3_600_000) }), NOW)).toBe(false)
    expect(subscriptionDue(subscriptionOf({ frequency: 'weekly', lastRunAt: iso(-3_600_000) }), NOW)).toBe(false)
    expect(subscriptionDue(subscriptionOf({ frequency: 'weekly', lastRunAt: iso(-8 * DAY) }), NOW)).toBe(true)
    expect(subscriptionDue(subscriptionOf({ lastRunAt: 'not-a-date' }), NOW)).toBe(true)
  })
})

describe('InsightCollector', () => {
  let root = ''
  let log: string[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'awbotdsh-insight-'))
    process.env.DSH_HOME = join(root, 'home')
    log = []
  })

  afterEach(async () => {
    vi.useRealTimers()
    delete process.env.DSH_HOME
    await rm(root, { recursive: true, force: true })
  })

  function makeCollector(input: {
    db?: InsightDatabase
    store?: InsightStore
    hooks?: StoreHooks
    fetch?: CollectFetch
    search?: CollectSearch
    llm?: LlmRunner
    settings?: InsightSettings
    logger?: boolean
  } = {}): { collector: InsightCollector; store: InsightStore } {
    const store = input.store ?? memoryStore(input.db ?? emptyDb({ sources: [sourceOf()] }), input.hooks ?? {})
    const fetchStub: CollectFetch = input.fetch ?? (async () => htmlBody(pageHtml))
    const searchStub: CollectSearch = input.search ?? (async () => ({ sources: [] }))
    const deps: CollectorDeps = {
      web: { fetch: fetchStub, search: searchStub },
      llm: input.llm ?? llmReturning(extractedRows),
      store,
      readSettings: () => input.settings ?? settings,
      ...(input.logger === false ? {} : {
        logger: {
          info: (message: string) => { log.push(`info:${message}`) },
          warn: (message: string) => { log.push(`warn:${message}`) },
        },
      }),
    }
    return { collector: new InsightCollector(deps), store }
  }

  it('collects an active source and records the run summary', async () => {
    const { collector, store } = makeCollector()
    const result = await collector.collectNow({ scope: 'trend' })
    expect(result).toMatchObject({ scope: 'trend', inserted: 1, failed: 0 })
    expect(result.runs[0]).toMatchObject({
      status: 'SUCCESS',
      sourceName: '示例列表页',
      itemCount: 1,
      inserted: 1,
      skipped: 0,
      mode: 'manual',
      error: '',
    })
    expect(result.runs[0]?.finishedAt).toBeTruthy()
    const db = store.snapshot()
    expect(db.products).toHaveLength(1)
    expect(db.runs[0]).toMatchObject({ status: 'SUCCESS', query: '示例列表页', url: 'https://example.com/list' })
    collector.dispose()
  })

  it('keeps the single-flight queue alive after a rejection', async () => {
    const { collector } = makeCollector()
    await expect(collector.collectNow({ scope: 'trend', sourceId: 404 })).rejects.toThrow('数据源 #404 不存在')
    const second = await collector.collectNow({ scope: 'trend' })
    expect(second.inserted).toBe(1)
    collector.dispose()
  })

  it('rejects scope mismatches and empty source sets with actionable text', async () => {
    const trend = makeCollector()
    await expect(trend.collector.collectNow({ scope: 'hotspot', sourceId: 1 })).rejects.toThrow('该数据源不属于当前工具')
    await expect(trend.collector.collectNow({ scope: 'trend', sourceId: 1 })).resolves.toMatchObject({ inserted: 1 })
    trend.collector.dispose()

    const empty = makeCollector({ db: emptyDb() })
    await expect(empty.collector.collectNow({ scope: 'hotspot' })).rejects.toThrow('请先在「采集数据源」添加关键词搜索页')
    await expect(empty.collector.collectNow({ scope: 'trend' })).rejects.toThrow('请先在「采集数据源」添加电商列表页')
    empty.collector.dispose()
  })

  it('collects the sources attached to a subscription and stamps its run time', async () => {
    const db = countersOf({
      sources: [sourceOf(), sourceOf({ id: 2, name: '另一页', urlTemplate: 'https://example.com/other' })],
      subscriptions: [subscriptionOf({ sourceIds: [1, 2] })],
      counters: { sources: 2, subscriptions: 1, runs: 0, contents: 0, products: 0, reports: 0, prospects: 0 },
    })
    const { collector, store } = makeCollector({ db })
    const result = await collector.collectNow({ scope: 'trend', subscriptionId: 1 })
    // Both attached sources run: the fixture returns the same row for each url, so the
    // second source contributes a dedupe skip instead of a second insert.
    expect(result.runs.map(run => run.sourceName)).toEqual(['示例列表页', '另一页'])
    expect(result.inserted).toBe(1)
    expect(store.snapshot().subscriptions[0]?.lastRunAt).toBeTruthy()
    await expect(collector.collectNow({ scope: 'trend', subscriptionId: 99 })).rejects.toThrow('订阅 #99 不存在')
    collector.dispose()
  })

  it('reports a subscription scoped to another tool', async () => {
    const db = countersOf({ subscriptions: [subscriptionOf({ scope: 'hotspot' })] })
    const { collector } = makeCollector({ db })
    await expect(collector.collectNow({ scope: 'trend', subscriptionId: 1 })).rejects.toThrow('该订阅不属于当前工具')
    collector.dispose()
  })

  it('uses the site address when the url template is blank', async () => {
    const db = countersOf({ sources: [sourceOf({ urlTemplate: '   ', siteUrl: 'https://example.com/list?q={keyword}', keyword: '针织' })] })
    const { collector, store } = makeCollector({ db })
    const result = await collector.collectNow({ scope: 'trend', sourceId: 1 })
    expect(result.runs[0]?.status).toBe('SUCCESS')
    expect(store.snapshot().runs[0]?.url).toBe('https://example.com/list?q=%E9%92%88%E7%BB%87')
    collector.dispose()
  })

  it('skips a paused source without touching the network', async () => {
    const db = countersOf({ sources: [sourceOf({ status: 'paused' })] })
    let fetched = 0
    const { collector, store } = makeCollector({
      db,
      fetch: async () => { fetched += 1; return htmlBody('<p>不应被抓取</p>') },
    })
    // An explicit sourceId reaches the paused branch; an unscoped run drops inactive
    // sources before collecting and throws the empty-source error instead.
    const result = await collector.collectNow({ scope: 'trend', sourceId: 1 })
    expect(fetched).toBe(0)
    expect(result.runs[0]).toMatchObject({ status: 'SKIPPED', error: '源头已暂停，未执行采集' })
    expect(result.failed).toBe(0)
    expect(store.snapshot().runs[0]?.finishedAt).toBeTruthy()
    collector.dispose()
  })

  it('searches platform topics when the source has no crawlable url', async () => {
    const db = countersOf({
      sources: [sourceOf({
        scope: 'hotspot',
        purpose: 'hotspot',
        kind: 'platformSearch',
        platform: 'weibo',
        keyword: '早C晚A',
        urlTemplate: '',
        siteUrl: '',
      })],
    })
    const { collector, store } = makeCollector({
      db,
      search: async () => ({ sources: [{ url: 'https://weibo.com/1', title: '早C晚A 讨论', snippet: '摘要' }] }),
      llm: llmReturning([{ url: 'https://weibo.com/1', keywords: '早C晚A' }]),
    })
    const result = await collector.collectNow({ scope: 'hotspot' })
    expect(result.inserted).toBe(1)
    expect(store.snapshot().contents[0]).toMatchObject({ title: '早C晚A 讨论', keywords: ['早C晚A'], purpose: 'hotspot' })
    collector.dispose()
  })

  it('fails a topic source that lacks both keyword and url template', async () => {
    const db = countersOf({
      sources: [sourceOf({ scope: 'hotspot', purpose: 'hotspot', kind: 'topic', keyword: '  ', urlTemplate: '', siteUrl: '' })],
    })
    const { collector, store } = makeCollector({ db })
    const result = await collector.collectNow({ scope: 'hotspot' })
    expect(result.failed).toBe(1)
    expect(result.runs[0]?.error).toContain('没有关键词')
    expect(store.snapshot().runs[0]?.status).toBe('FAILED')
    collector.dispose()
  })

  it('fails a crawlable source without any url', async () => {
    const db = countersOf({ sources: [sourceOf({ urlTemplate: '', siteUrl: '', platform: '' })] })
    const { collector } = makeCollector({ db })
    const result = await collector.collectNow({ scope: 'trend' })
    expect(result.runs[0]?.error).toContain('没有可抓取的 URL')
    expect(result.runs[0]?.sourceName).toBe('示例列表页')
    collector.dispose()
  })

  it('marks a run failed when the page yields nothing extractable', async () => {
    const { collector } = makeCollector({ llm: llmReturning([]) })
    const result = await collector.collectNow({ scope: 'trend' })
    expect(result.runs[0]).toMatchObject({ status: 'FAILED', itemCount: 0, inserted: 0 })
    expect(result.runs[0]?.error).toContain('手动导入')
    collector.dispose()
  })

  it('marks a run partial when every row already exists', async () => {
    const db = countersOf({
      sources: [sourceOf()],
      products: [productOf(1, { title: '针织开衫', url: 'https://shop.example/item/1' })],
      counters: { sources: 1, subscriptions: 0, runs: 0, contents: 0, products: 1, reports: 0, prospects: 0 },
    })
    const { collector } = makeCollector({ db })
    const result = await collector.collectNow({ scope: 'trend' })
    expect(result.runs[0]).toMatchObject({ status: 'PARTIAL', inserted: 0, skipped: 1, itemCount: 1 })
    expect(result.inserted).toBe(0)
    collector.dispose()
  })

  it('turns a thrown page error into a failed run and warns once', async () => {
    const { collector } = makeCollector({
      fetch: async () => { throw new Error('网络不可达') },
    })
    const result = await collector.collectNow({ scope: 'trend' })
    expect(result.runs[0]).toMatchObject({ status: 'FAILED', error: '网络不可达' })
    expect(log).toHaveLength(1)
    expect(log[0]).toContain('智慧分析采集失败（示例列表页）：网络不可达')
    collector.dispose()
  })

  it('reports non-error rejections without a logger attached', async () => {
    const { collector } = makeCollector({
      logger: false,
      fetch: async () => { throw '页面抓取失败' },
    })
    const result = await collector.collectNow({ scope: 'trend' })
    expect(result.runs[0]).toMatchObject({ status: 'FAILED', error: '页面抓取失败' })
    expect(log).toEqual([])
    collector.dispose()
  })

  it('keeps the counts when the batch record is missing during persisting', async () => {
    const db = countersOf({ sources: [sourceOf()] })
    const { collector, store } = makeCollector({
      db,
      hooks: {
        before: (draft, index) => { if (index === 1) draft.runs.length = 0 },
        after: (draft, index) => { if (index === 1) draft.runs.push(runOf(1)) },
      },
    })
    const result = await collector.collectNow({ scope: 'trend' })
    expect(result.runs[0]).toMatchObject({ status: 'SUCCESS', inserted: 1, itemCount: 1 })
    expect(store.snapshot().runs).toHaveLength(1)
    collector.dispose()
  })

  it('rejects the batch when its run record disappears before persisting', async () => {
    const db = countersOf({ sources: [sourceOf()] })
    const store = memoryStore(db)
    const collector = new InsightCollector({
      web: {
        fetch: async () => {
          await store.mutate((draft) => { draft.runs.length = 0 })
          return htmlBody(pageHtml)
        },
        search: async () => ({ sources: [] }),
      },
      llm: llmReturning(extractedRows),
      store,
      readSettings: () => settings,
      logger: {
        info: (message: string) => { log.push(`info:${message}`) },
        warn: (message: string) => { log.push(`warn:${message}`) },
      },
    })
    await expect(collector.collectNow({ scope: 'trend' })).rejects.toThrow('不存在')
    collector.dispose()
  })

  it('aborts the page request when the caller signal fires', async () => {
    const controller = new AbortController()
    const { collector } = makeCollector({
      fetch: (_request, signal) => new Promise((_resolve, reject) => {
        if (signal?.aborted) reject(new Error('页面请求已取消'))
        else signal?.addEventListener('abort', () => { reject(new Error('页面请求已取消')) }, { once: true })
      }),
    })
    const running = collector.collectNow({ scope: 'trend', signal: controller.signal })
    controller.abort()
    collector.dispose()
    const result = await running
    expect(result.runs[0]).toMatchObject({ status: 'FAILED', error: '页面请求已取消' })
  })

  it('drops the cancellation handle immediately for an aborted signal', async () => {
    const controller = new AbortController()
    controller.abort()
    const { collector } = makeCollector()
    const result = await collector.collectNow({ scope: 'trend', signal: controller.signal })
    expect(result.runs[0]?.status).toBe('SUCCESS')
    collector.dispose()
  })

  it('imports csv rows into a deduped batch', async () => {
    const { collector, store } = makeCollector({ db: emptyDb() })
    const first = await collector.importText({
      scope: 'hotspot',
      text: '标题,链接,点赞\n护肤讨论,https://example.com/a,1.2万\n , , \n',
      format: 'csv',
    })
    expect(first).toMatchObject({ sourceName: '手动导入', status: 'SUCCESS', inserted: 1, skipped: 0, itemCount: 1 })
    const second = await collector.importText({ scope: 'hotspot', text: JSON.stringify([{ title: '护肤讨论', url: 'https://example.com/a' }]) })
    expect(second).toMatchObject({ inserted: 0, skipped: 1, status: 'SUCCESS' })
    const db = store.snapshot()
    expect(db.contents).toHaveLength(1)
    expect(db.contents[0]).toMatchObject({ likes: 12_000, purpose: 'hotspot', sourceId: 0 })
    collector.dispose()
  })

  it('imports trend rows with an explicit purpose and source attribution', async () => {
    const db = countersOf({ sources: [sourceOf({ id: 3, name: '商品源' })], counters: { sources: 3, subscriptions: 0, runs: 0, contents: 0, products: 0, reports: 0, prospects: 0 } })
    const { collector, store } = makeCollector({ db })
    const bySource = await collector.importText({
      scope: 'trend',
      sourceId: 3,
      text: '[{"title":"针织衫","url":"https://shop.example/9","price":"199"}]',
    })
    expect(bySource).toMatchObject({ sourceName: '商品源', inserted: 1 })
    const byPurpose = await collector.importText({
      scope: 'trend',
      purpose: 'trend-color',
      text: '[{"title":"阔腿裤","url":"https://shop.example/10"}]',
    })
    expect(byPurpose).toMatchObject({ inserted: 1, sourceName: '手动导入' })
    expect(store.snapshot().products[1]?.purpose).toBe('trend-color')
    collector.dispose()
  })

  it('rejects imports that cannot be attributed or parsed', async () => {
    const db = countersOf({ sources: [sourceOf({ id: 3, scope: 'trend' })], counters: { sources: 3, subscriptions: 0, runs: 0, contents: 0, products: 0, reports: 0, prospects: 0 } })
    const { collector } = makeCollector({ db })
    await expect(collector.importText({ scope: 'trend', sourceId: 42, text: '[]' })).rejects.toThrow('数据源 #42 不存在')
    await expect(collector.importText({ scope: 'hotspot', sourceId: 3, text: '[]' })).rejects.toThrow('该数据源不属于当前工具')
    await expect(collector.importText({ scope: 'trend', purpose: 'hotspot', text: '[]' })).rejects.toThrow('采集目的不属于当前工具')
    await expect(collector.importText({ scope: 'trend', text: '   ' })).rejects.toThrow('没有识别到可导入的记录')
    await expect(collector.importText({ scope: 'trend', text: '[{"note":"无标题"}]' })).rejects.toThrow('缺少标题或链接')
    collector.dispose()
  })

  it('imports a single url and reports every outcome', async () => {
    // The empty url is served a body too short to extract, so that call reaches the
    // FAILED arm instead of re-answering with the shared fixture page.
    const { collector, store } = makeCollector({
      db: emptyDb(),
      fetch: async request => htmlBody(request.url.endsWith('/empty') ? '<p>短</p>' : pageHtml),
    })
    const first = await collector.importUrl({ scope: 'trend', url: 'https://example.com/page' })
    expect(first).toMatchObject({ sourceName: '手动导入', status: 'SUCCESS', inserted: 1, error: '' })
    expect(store.snapshot().products[0]).toMatchObject({ url: 'https://shop.example/item/1', sourceId: 0 })
    const again = await collector.importUrl({ scope: 'trend', url: 'https://example.com/page' })
    expect(again).toMatchObject({ status: 'PARTIAL', inserted: 0, skipped: 1 })
    const empty = await collector.importUrl({ scope: 'trend', purpose: 'trend-element', url: 'https://example.com/empty' })
    expect(empty).toMatchObject({ status: 'FAILED', inserted: 0 })
    expect(empty.error).toContain('页面没有抽取到可落库的条目')
    collector.dispose()
  })

  it('imports a url through a configured source', async () => {
    const db = countersOf({ sources: [sourceOf({ id: 5, name: '采集源' })], counters: { sources: 5, subscriptions: 0, runs: 0, contents: 0, products: 0, reports: 0, prospects: 0 } })
    const { collector, store } = makeCollector({ db })
    const result = await collector.importUrl({ scope: 'trend', sourceId: 5, url: 'https://example.com/page' })
    expect(result.sourceName).toBe('采集源')
    expect(store.snapshot().products[0]?.sourceId).toBe(5)
    await expect(collector.importUrl({ scope: 'trend', sourceId: 55, url: 'https://example.com/page' })).rejects.toThrow('数据源 #55 不存在')
    await expect(collector.importUrl({ scope: 'hotspot', sourceId: 5, url: 'https://example.com/page' })).rejects.toThrow('该数据源不属于当前工具')
    await expect(collector.importUrl({ scope: 'trend', purpose: 'hotspot', url: 'https://example.com/page' })).rejects.toThrow('采集目的不属于当前工具')
    collector.dispose()
  })

  it('reports an unreadable url import without a logger', async () => {
    const { collector } = makeCollector({
      db: emptyDb(),
      logger: false,
      fetch: async () => { throw '抓取超时' },
    })
    const result = await collector.importUrl({ scope: 'hotspot', url: 'https://example.com/page' })
    expect(result).toMatchObject({ status: 'FAILED', error: '抓取超时', sourceName: '手动导入' })
    expect(result.finishedAt).toBeTruthy()
    expect(log).toEqual([])
    collector.dispose()
  })

  it('runs the earliest due subscription and leaves the others alone', async () => {
    const db = countersOf({
      sources: [sourceOf()],
      subscriptions: [
        subscriptionOf({ id: 1, name: '每日趋势', frequency: 'daily', lastRunAt: iso(-2 * DAY) }),
        subscriptionOf({ id: 2, name: '每周趋势', frequency: 'weekly', lastRunAt: iso(-9 * DAY) }),
        subscriptionOf({ id: 3, name: '未到期', frequency: 'daily', lastRunAt: iso(-60_000) }),
      ],
      counters: { sources: 1, subscriptions: 3, runs: 0, contents: 0, products: 0, reports: 0, prospects: 0 },
    })
    const { collector, store } = makeCollector({ db })
    await collector.tick(NOW)
    const snapshot = store.snapshot()
    expect(snapshot.products).toHaveLength(1)
    expect(snapshot.subscriptions.find(item => item.id === 2)?.lastRunAt).toBe(new Date(NOW).toISOString())
    expect(snapshot.subscriptions.find(item => item.id === 1)?.lastRunAt).toBe(iso(-2 * DAY))
    expect(snapshot.subscriptions.find(item => item.id === 3)?.lastRunAt).toBe(iso(-60_000))
    expect(log.some(line => line.startsWith('info:'))).toBe(true)
    await collector.tick(NOW)
    expect(snapshot.subscriptions.find(item => item.id === 1)?.lastRunAt).toBe(iso(-2 * DAY))
    expect(log.filter(line => line.startsWith('warn:'))).toEqual([])
    collector.dispose()
  })

  it('ignores ticks while a tick is running or collection is off', async () => {
    const db = countersOf({ sources: [sourceOf()], subscriptions: [subscriptionOf()] })
    const busy = makeCollector({ db: structuredClone(db) })
    const running = busy.collector.tick(NOW)
    await busy.collector.tick(NOW)
    await running
    expect(busy.store.snapshot().products).toHaveLength(1)

    const idle = makeCollector({ db: structuredClone(db), settings: { ...settings, collectionEnabled: false } })
    await idle.collector.tick(NOW)
    expect(idle.store.snapshot().products).toHaveLength(0)

    const manual = makeCollector({ db: structuredClone(db), settings: { ...settings, autoCollectEnabled: false } })
    await manual.collector.tick(NOW)
    expect(manual.store.snapshot().products).toHaveLength(0)

    const noneDue = makeCollector({ db: countersOf({ subscriptions: [subscriptionOf({ frequency: 'manual' })] }) })
    await noneDue.collector.tick(NOW)
    expect(noneDue.store.snapshot().subscriptions[0]?.lastRunAt).toBeNull()

    for (const item of [busy, idle, manual, noneDue]) item.collector.dispose()
  })

  it('stamps the plan even when its only source is paused', async () => {
    const db = countersOf({ sources: [sourceOf({ status: 'paused' })], subscriptions: [subscriptionOf()] })
    const { collector, store } = makeCollector({ db })
    await collector.tick(NOW)
    const snapshot = store.snapshot()
    expect(snapshot.runs[0]?.status).toBe('SKIPPED')
    expect(snapshot.subscriptions[0]?.lastRunAt).toBe(new Date(NOW).toISOString())
    collector.dispose()
  })

  it('logs a readable warning when the scheduled run throws a plain value', async () => {
    const db = countersOf({ sources: [sourceOf()], subscriptions: [subscriptionOf()] })
    const inner = memoryStore(db)
    let snapshots = 0
    const store: InsightStore = Object.assign(Object.create(InsightStore.prototype) as InsightStore, {
      snapshot: (): InsightDatabase => {
        snapshots += 1
        if (snapshots === 2) throw '调度失败'
        return inner.snapshot()
      },
      mutate: <T>(work: (draft: InsightDatabase) => T | Promise<T>): Promise<T> => inner.mutate(work),
      nextId: (draft: InsightDatabase, key: InsightCounterKey): number => inner.nextId(draft, key),
    })
    const { collector } = makeCollector({ store })
    await collector.tick(NOW)
    expect(snapshots).toBe(2)
    expect(log.some(line => line.includes('智慧分析定时采集失败（每日趋势）：调度失败'))).toBe(true)
    expect(store.snapshot().subscriptions[0]?.lastRunAt).toBe(new Date(NOW).toISOString())
    collector.dispose()
  })

  it('skips the plan stamp when the subscription disappears during the run', async () => {
    const db = countersOf({ sources: [sourceOf()], subscriptions: [subscriptionOf()] })
    const store = memoryStore(db)
    const collector = new InsightCollector({
      web: {
        fetch: async () => {
          await store.mutate((draft) => { draft.subscriptions.length = 0 })
          return htmlBody(pageHtml)
        },
        search: async () => ({ sources: [] }),
      },
      llm: llmReturning(extractedRows),
      store,
      readSettings: () => settings,
      logger: {
        info: (message: string) => { log.push(`info:${message}`) },
        warn: (message: string) => { log.push(`warn:${message}`) },
      },
    })
    await collector.tick(NOW)
    expect(store.snapshot().subscriptions).toEqual([])
    expect(store.snapshot().products).toHaveLength(1)
    collector.dispose()
  })

  it('starts and stops the scheduler without leaking timers', async () => {
    vi.useFakeTimers()
    const { collector } = makeCollector({ settings: { ...settings, collectionEnabled: false } })
    collector.start()
    collector.start()
    await vi.advanceTimersByTimeAsync(61_000)
    collector.dispose()
    collector.dispose()
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })

  it('trims the retained batches, contents and products to the store limits', async () => {
    const runs = Array.from({ length: 2001 }, (_item, index) => runOf(index + 1))
    const batchCollector = makeCollector({
      db: countersOf({
        sources: [sourceOf()],
        runs,
        counters: { sources: 1, subscriptions: 0, runs: 2001, contents: 0, products: 0, reports: 0, prospects: 0 },
      }),
    })
    await batchCollector.collector.importText({ scope: 'trend', text: '[{"title":"批次","url":"https://shop.example/trim"}]' })
    expect(batchCollector.store.snapshot().runs).toHaveLength(2000)
    batchCollector.collector.dispose()

    const contents = Array.from({ length: 20_000 }, (_item, index) => contentOf(index + 1))
    const contentCollector = makeCollector({
      db: countersOf({
        contents,
        counters: { sources: 0, subscriptions: 0, runs: 0, contents: 20_000, products: 0, reports: 0, prospects: 0 },
      }),
    })
    await contentCollector.collector.importText({ scope: 'hotspot', text: '[{"title":"新内容","url":"https://example.com/new"}]' })
    expect(contentCollector.store.snapshot().contents).toHaveLength(20_000)
    expect(contentCollector.store.snapshot().contents.at(-1)).toMatchObject({ title: '新内容' })
    contentCollector.collector.dispose()

    const products = Array.from({ length: 20_000 }, (_item, index) => productOf(index + 1))
    const productCollector = makeCollector({
      db: countersOf({
        sources: [sourceOf()],
        products,
        counters: { sources: 1, subscriptions: 0, runs: 0, contents: 0, products: 20_000, reports: 0, prospects: 0 },
      }),
    })
    await productCollector.collector.collectNow({ scope: 'trend' })
    expect(productCollector.store.snapshot().products).toHaveLength(20_000)
    productCollector.collector.dispose()
  })

  it('labels a legacy source record that lost its name', async () => {
    const file = join(root, 'store.json')
    await writeFile(file, JSON.stringify({
      version: 1,
      counters: { sources: 1, subscriptions: 0, runs: 0, contents: 0, products: 0, reports: 0, prospects: 0 },
      sources: [{
        id: 1,
        name: null,
        scope: 'trend',
        purpose: 'trend-element',
        kind: 'customSite',
        platform: 'custom',
        keyword: '',
        urlTemplate: '',
        siteUrl: '',
        pageObject: 'custom',
        loginRequired: false,
        status: 'active',
        note: '',
        createdAt: iso(-DAY),
        updatedAt: iso(-DAY),
      }],
      subscriptions: [],
      runs: [],
      contents: [],
      products: [],
      reports: [],
    }), 'utf8')
    const store = new InsightStore(file)
    await store.init()
    const { collector } = makeCollector({ store })
    // Attribution through sourceId is the only surface that renders a stored source's
    // name; an unattributed import is labelled 手动导入 regardless of the source table.
    const result = await collector.importText({ scope: 'trend', sourceId: 1, text: '[{"title":"遗留行","url":"https://shop.example/legacy"}]' })
    expect(result.sourceName).toBe('源头 #1')
    expect(result.inserted).toBe(1)
    collector.dispose()
  })
})
