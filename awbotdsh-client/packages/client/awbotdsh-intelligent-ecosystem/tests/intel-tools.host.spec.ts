import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InsightStore } from '../src/store.ts'
import type { IntelCreatorResult, IntelDigest, IntelFeedResult } from '../src/intel/types.ts'
import { IntelService } from '../src/intel/service.ts'
import { intelTools, shrink } from '../src/intel/tools.ts'

const feedResult: IntelFeedResult = {
  items: Array.from({ length: 25 }, (_, index) => ({
    id: index + 1,
    title: `标题<${index}>`,
    url: `https://example.com/${index}`,
    platform: '抖音',
    author: '作者',
    summary: '摘要 & 更多',
    tags: [],
    keywords: [],
    likes: index,
    comments: 0,
    shares: 0,
    views: 0,
    publishedAt: '2026-12-04T00:00:00.000Z',
    collectedAt: '2026-12-04T00:00:00.000Z',
    interaction: index,
    score: index,
    favorite: false,
  })),
  total: 25,
  offset: 0,
  limit: 50,
  hasMore: false,
  method: 'smart',
  generatedAt: '2026-12-04T00:00:00.000Z',
}

const creatorResult: IntelCreatorResult = {
  items: [{
    id: '抖音:作者',
    platform: '抖音',
    author: '作者',
    contentCount: 3,
    highCount: 1,
    maxLikes: 900,
    totalInteraction: 55,
    latestPublishedAt: '2026-12-04T00:00:00.000Z',
    tags: ['美食'],
    sampleUrl: 'https://example.com/1',
    sampleTitle: '样本',
    favorite: true,
  }],
  total: 1,
  page: 1,
  pageSize: 20,
  hasMore: false,
}

const digestResult: IntelDigest = {
  date: '2026-12-04',
  generatedAt: '2026-12-04T00:00:00.000Z',
  periodHours: 24,
  fallback: true,
  totalContents: 1,
  platforms: [{ platform: '抖音', count: 1 }],
  tags: [{ tag: '美食', count: 1 }],
  topContents: feedResult.items.slice(0, 1),
  topCreators: creatorResult.items,
  summary: ['日报摘要'],
  note: '互动量不等于销量',
}

/** 用原型挂载假方法，保持 IntelService 的类型契约。 */
function stubIntel (over: Partial<Record<'feed' | 'creators' | 'digest', unknown>> = {}): IntelService {
  return Object.assign(Object.create(IntelService.prototype), {
    feed: vi.fn(() => feedResult),
    creators: vi.fn(() => creatorResult),
    digest: vi.fn(() => digestResult),
    ...over,
  }) as IntelService
}

function toolNamed (intel: IntelService, name: string) {
  const tool = intelTools(intel).find(item => item.name === name)
  if (!tool) throw new Error(`tool missing: ${name}`)
  return tool
}

const exec = { signal: new AbortController().signal } as never

describe('shrink', () => {
  it('collapses oversized arrays into a total plus a head', () => {
    expect(shrink(Array.from({ length: 4 }, (_, index) => index), 2)).toEqual({ total: 4, items: [0, 1] })
    expect(shrink([1, 2], 5)).toEqual([1, 2])
    expect(shrink([], 5)).toEqual([])
  })

  it('keeps the paging total when the items array is also capped', () => {
    const result = shrink({ total: 57, items: Array.from({ length: 25 }, (_, index) => index) }, 20) as Record<string, unknown>
    // 结果自身的翻页总数不能被数组裁剪的 total（本页条数）覆盖。
    expect(result.total).toBe(57)
    expect((result.items as Record<string, unknown>).itemsTotal).toBe(25)
    expect((result.items as { items: number[] }).items).toHaveLength(20)
  })

  it('walks objects and stops below the depth ceiling', () => {
    const deep = { a: { b: { c: { d: { e: 1 } } } } }
    expect(shrink(deep, 5)).toEqual({ a: { b: { c: { d: { e: 1 } } } } })
    expect(shrink(deep, 5, 3)).toEqual(deep)
  })

  it('passes scalars and null through', () => {
    expect(shrink(null)).toBeNull()
    expect(shrink(0)).toBe(0)
    expect(shrink('文本')).toBe('文本')
    expect(shrink(true, 5)).toBe(true)
  })
})

describe('intel agent tools', () => {
  it('registers the three deferred tools', () => {
    const tools = intelTools(stubIntel())
    expect(tools.map(tool => tool.name)).toEqual([
      'intelligent_work_intel_feed',
      'intelligent_work_intel_digest',
      'intelligent_work_intel_creators',
    ])
    for (const tool of tools) expect(tool.deferLoading).toBe(true)
  })

  it('renders escaped json for model output', () => {
    const rendered = toolNamed(stubIntel(), 'intelligent_work_intel_feed').output.render({}, { html: '<a>&b</a>' })
    expect(rendered).toEqual([{ type: 'text', text: '{"html":"\\u003ca\\u003e\\u0026b\\u003c/a\\u003e"}' }])
  })

  it('normalizes the feed query before reading the store', async () => {
    const intel = stubIntel()
    const value = await toolNamed(intel, 'intelligent_work_intel_feed').execute({ limit: 99, sort: 'heat' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(intel.feed).toHaveBeenCalledWith({
      q: undefined,
      platform: undefined,
      tag: undefined,
      days: undefined,
      minLikes: undefined,
      sort: 'heat',
      limit: '50',
    })
    // 外层 total 是翻页总数；数组被裁剪时的条数记在 items.itemsTotal。
    expect(value).toMatchObject({ ok: true, total: 25, method: 'smart', items: { itemsTotal: 25 } })
  })

  it('clamps feed limits and stringifies typed arguments', async () => {
    const intel = stubIntel()
    await toolNamed(intel, 'intelligent_work_intel_feed').execute({ limit: 0, days: 7, minLikes: 3 }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(intel.feed).toHaveBeenCalledWith({
      q: undefined,
      platform: undefined,
      tag: undefined,
      days: '7',
      minLikes: '3',
      sort: 'smart',
      limit: '20',
    })
    await toolNamed(intel, 'intelligent_work_intel_feed').execute({ limit: -4 }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(intel.feed).toHaveBeenLastCalledWith(expect.objectContaining({ limit: '1' }))
  })

  it('escapes angle brackets and ampersands in feed payloads', async () => {
    const intel = stubIntel()
    const raw = toolNamed(intel, 'intelligent_work_intel_feed').output.render({}, { q: '<&>' })
    expect(raw).toEqual([{ type: 'text', text: '{"q":"\\u003c\\u0026\\u003e"}' }])
  })

  it('returns the digest payload unchanged in kind', async () => {
    const intel = stubIntel()
    const value = await toolNamed(intel, 'intelligent_work_intel_digest').execute({}, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(intel.digest).toHaveBeenCalledTimes(1)
    expect(value).toMatchObject({ ok: true, date: '2026-12-04', fallback: true, summary: ['日报摘要'] })
  })

  it('normalizes the creator query', async () => {
    const intel = stubIntel()
    const value = await toolNamed(intel, 'intelligent_work_intel_creators').execute({ page: 3, platform: '小红书', q: '小王' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(intel.creators).toHaveBeenCalledWith({
      q: '小王',
      platform: '小红书',
      sort: 'quality',
      page: '3',
    })
    expect(value).toMatchObject({ ok: true, total: 1, page: 1, pageSize: 20 })
  })

  it('defaults the creator page and falls back to the quality sort', async () => {
    const intel = stubIntel()
    await toolNamed(intel, 'intelligent_work_intel_creators').execute({ page: 0, sort: 'recent' }, exec)
    // oxlint-disable-next-line typescript/unbound-method -- vi mock property, not a class method
    expect(intel.creators).toHaveBeenCalledWith({
      q: undefined,
      platform: undefined,
      sort: 'recent',
      page: '1',
    })
  })

  it('surfaces store failures instead of swallowing them', async () => {
    const intel = stubIntel({ feed: vi.fn(() => { throw new Error('数据库未初始化') }) })
    await expect(toolNamed(intel, 'intelligent_work_intel_feed').execute({}, exec)).rejects.toThrow('数据库未初始化')
    const digestIntel = stubIntel({ digest: vi.fn(() => { throw new Error('日报失败') }) })
    await expect(toolNamed(digestIntel, 'intelligent_work_intel_digest').execute({}, exec)).rejects.toThrow('日报失败')
    const creatorIntel = stubIntel({ creators: vi.fn(() => { throw new Error('达人失败') }) })
    await expect(toolNamed(creatorIntel, 'intelligent_work_intel_creators').execute({}, exec)).rejects.toThrow('达人失败')
  })

  it('rejects arguments that violate the declared parameter types', async () => {
    const intel = stubIntel()
    await expect(toolNamed(intel, 'intelligent_work_intel_feed').execute({ limit: 'many' }, exec)).rejects.toBeTruthy()
  })
})

describe('intel agent tools over an empty corpus', () => {
  let home = ''
  let previousHome: string | undefined
  let store: InsightStore | null = null

  beforeEach(async () => {
    previousHome = process.env.DSH_HOME
    home = await mkdtemp(join(tmpdir(), 'awbotdsh-insight-'))
    process.env.DSH_HOME = home
    store = new InsightStore(join(home, 'store.json'))
    await store.init()
  })

  afterEach(async () => {
    store = null
    process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  it('answers every tool with an empty local database', async () => {
    if (!store) throw new Error('store missing')
    const intel = IntelService.create(store)
    const feed = await toolNamed(intel, 'intelligent_work_intel_feed').execute({ q: '空库' }, exec)
    expect(feed).toMatchObject({ ok: true, items: [], total: 0, offset: 0, limit: 20, hasMore: false, method: 'smart' })
    const creators = await toolNamed(intel, 'intelligent_work_intel_creators').execute({ sort: 'interaction' }, exec)
    expect(creators).toMatchObject({ ok: true, items: [], total: 0, page: 1, pageSize: 20, hasMore: false })
    const digest = await toolNamed(intel, 'intelligent_work_intel_digest').execute({}, exec)
    expect(digest).toMatchObject({ ok: true, periodHours: 24, fallback: true, totalContents: 0 })
  })
})
