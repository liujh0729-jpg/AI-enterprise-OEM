import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InsightStore } from '../src/store.ts'
import type { InsightContent, InsightDatabase, InsightRun, InsightSource } from '../src/types.ts'
import { CORPUS_SOURCE_NAME } from '../src/corpus/constants.ts'
import {
  buildCreatorResult,
  buildCreators,
  buildDigest,
  buildFeed,
  buildIntelStatus,
  freshnessOf,
  interactionOf,
  scoreOf,
} from '../src/intel/analysis.ts'
import { IntelService } from '../src/intel/service.ts'

const NOW = Date.parse('2026-12-04T00:00:00.000Z')

function content (over: Partial<InsightContent> = {}): InsightContent {
  return {
    id: 1,
    kind: 'content',
    sourceId: 1,
    runId: 1,
    subscriptionId: 0,
    purpose: 'hotspot',
    title: '标题',
    url: 'https://example.com/1',
    platform: '抖音',
    author: '作者',
    summary: '',
    keywords: [],
    tags: [],
    sentiment: '',
    likes: 0,
    comments: 0,
    shares: 0,
    views: 0,
    publishedAt: '2026-12-03T00:00:00.000Z',
    collectedAt: '2026-12-04T00:00:00.000Z',
    ...over,
  }
}

function source (over: Partial<InsightSource> = {}): InsightSource {
  return {
    id: 1,
    name: '本机采集源',
    scope: 'hotspot',
    purpose: 'hotspot',
    kind: 'customSite',
    platform: 'douyin',
    keyword: '',
    urlTemplate: '',
    siteUrl: '',
    pageObject: 'custom',
    loginRequired: false,
    status: 'active',
    note: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

function run (over: Partial<InsightRun> = {}): InsightRun {
  return {
    id: 1,
    scope: 'hotspot',
    purpose: 'hotspot',
    sourceId: 1,
    subscriptionId: 0,
    mode: 'manual',
    status: 'SUCCESS',
    startedAt: '2026-12-03T10:00:00.000Z',
    finishedAt: '2026-12-03T11:00:00.000Z',
    itemCount: 1,
    inserted: 1,
    skipped: 0,
    error: '',
    query: '',
    url: '',
    ...over,
  }
}

/** 三条覆盖不同平台、标签与脏时间戳的内容行。 */
function sampleRows (): InsightContent[] {
  return [
    content({
      id: 1,
      title: '穿搭A',
      platform: '抖音',
      author: '甲',
      summary: '夏季穿搭清单',
      tags: ['服饰'],
      keywords: ['夏装'],
      likes: 100,
      comments: 2,
      shares: 1,
      publishedAt: '2026-12-04T00:00:00.000Z',
      collectedAt: '2026-12-04T00:00:00.000Z',
    }),
    content({
      id: 2,
      title: '家居B',
      platform: '小红书',
      author: '乙',
      likes: 9000,
      publishedAt: '',
      collectedAt: '不是时间',
    }),
    content({
      id: 3,
      title: '美食C',
      platform: '抖音',
      author: '  ',
      likes: 5,
      publishedAt: '2026-01-01T00:00:00.000Z',
      collectedAt: '2026-01-02T00:00:00.000Z',
    }),
  ]
}

describe('intel scoring helpers', () => {
  it('clamps negative interaction counts', () => {
    expect(interactionOf({ likes: -10, comments: -3, shares: -1 })).toBe(0)
    expect(interactionOf({ likes: 999, comments: 0, shares: 0 })).toBeCloseTo(30, 0)
  })

  it('falls back to the collected time and to a neutral factor when unparseable', () => {
    const published = freshnessOf(NOW, '2026-12-03T00:00:00.000Z', '2026-12-04T00:00:00.000Z')
    const collected = freshnessOf(NOW, '', '2026-12-03T00:00:00.000Z')
    expect(collected).toBe(published)
    expect(freshnessOf(NOW, 'not-a-date', 'also-not')).toBe(0.5)
    expect(freshnessOf(NOW, '2027-01-01T00:00:00.000Z', '')).toBe(1)
  })

  it('multiplies interaction by freshness in scoreOf', () => {
    const fresh = content({ likes: 1000, publishedAt: '2026-12-04T00:00:00.000Z' })
    const stale = content({ likes: 1000, publishedAt: '2026-01-01T00:00:00.000Z' })
    const broken = content({ likes: 1000, publishedAt: 'x', collectedAt: '' })
    expect(scoreOf(fresh, NOW)).toBeGreaterThan(scoreOf(stale, NOW))
    expect(scoreOf(broken, NOW)).toBeCloseTo(interactionOf(broken) * 0.5, 6)
  })
})

describe('buildFeed', () => {
  it('applies defaults when the query is empty', () => {
    const result = buildFeed([], {}, [])
    expect(result).toMatchObject({ items: [], total: 0, offset: 0, limit: 50, hasMore: false, method: 'smart' })
    expect(Number.isNaN(Date.parse(result.generatedAt))).toBe(false)
  })

  it('filters by platform, likes, window, tag and keyword', () => {
    const rows = sampleRows()
    expect(buildFeed(rows, { platform: '抖音' }, [], NOW).items.map(item => item.id)).toEqual([1, 3])
    expect(buildFeed(rows, { minLikes: '50' }, [], NOW).items.map(item => item.id)).toEqual([1, 2])
    expect(buildFeed(rows, { minLikes: '-5' }, [], NOW).items.map(item => item.id)).toEqual([1, 2, 3])
    expect(buildFeed(rows, { days: '1' }, [], NOW).items.map(item => item.id)).toEqual([1, 2])
    expect(buildFeed(rows, { days: 'abc' }, [], NOW).items.map(item => item.id)).toEqual([1, 2, 3])
    expect(buildFeed(rows, { tag: '服饰' }, [], NOW).items.map(item => item.id)).toEqual([1])
    expect(buildFeed(rows, { tag: '家居' }, [], NOW).items.map(item => item.id)).toEqual([2])
    expect(buildFeed(rows, { q: '夏装' }, [], NOW).items.map(item => item.id)).toEqual([1])
    expect(buildFeed(rows, { q: '夏季穿搭' }, [], NOW).items.map(item => item.id)).toEqual([1])
    expect(buildFeed(rows, { q: '  ' }, [], NOW).total).toBe(3)
    expect(buildFeed(rows, { q: '不存在' }, [], NOW).items).toEqual([])
  })

  it('honours the favorites flag in both encodings and marks rows', () => {
    const rows = sampleRows()
    const favorites = [
      { kind: 'content' as const, id: '1', createdAt: '' },
      { kind: 'creator' as const, id: '抖音:甲', createdAt: '' },
    ]
    expect(buildFeed(rows, { favoritesOnly: '1' }, favorites, NOW).items.map(item => item.id)).toEqual([1])
    expect(buildFeed(rows, { favoritesOnly: 'true' }, favorites, NOW).items.map(item => item.id)).toEqual([1])
    const ignored = buildFeed(rows, { favoritesOnly: '0' }, favorites, NOW)
    expect(ignored.items.map(item => item.id)).toEqual([1, 2, 3])
    expect(ignored.items[0]?.favorite).toBe(true)
    expect(ignored.items[1]?.favorite).toBe(false)
  })

  it('sorts by each supported method including unparseable timestamps', () => {
    const rows = sampleRows()
    expect(buildFeed(rows, { sort: 'heat' }, [], NOW).items.map(item => item.id)).toEqual([2, 1, 3])
    expect(buildFeed(rows, { sort: 'published' }, [], NOW).items.map(item => item.id)).toEqual([1, 3, 2])
    expect(buildFeed(rows, { sort: 'recent' }, [], NOW).items.map(item => item.id)).toEqual([1, 3, 2])
    expect(buildFeed(rows, { sort: 'smart' }, [], NOW).items.map(item => item.id)).toEqual([1, 2, 3])
    expect(buildFeed(rows, { sort: 'nope' }, [], NOW).method).toBe('smart')
  })

  it('pages through results and reports hasMore', () => {
    const rows = sampleRows()
    const first = buildFeed(rows, { sort: 'heat', offset: '0', limit: '2' }, [], NOW)
    expect(first.items.map(item => item.id)).toEqual([2, 1])
    expect(first.hasMore).toBe(true)
    const last = buildFeed(rows, { sort: 'heat', offset: '2', limit: '2' }, [], NOW)
    expect(last.items.map(item => item.id)).toEqual([3])
    expect(last.hasMore).toBe(false)
    expect(buildFeed(rows, { limit: '5000' }, [], NOW).limit).toBe(200)
    expect(buildFeed(rows, { limit: '-3' }, [], NOW).limit).toBe(1)
    expect(buildFeed(rows, { offset: '-3' }, [], NOW).offset).toBe(0)
  })

  it('projects the stored fields onto the intel row', () => {
    const item = buildFeed(sampleRows(), { platform: '抖音', limit: '1' }, [], NOW).items[0]
    expect(item).toMatchObject({
      id: 1,
      title: '穿搭A',
      url: 'https://example.com/1',
      platform: '抖音',
      author: '甲',
      summary: '夏季穿搭清单',
      tags: ['服饰'],
      keywords: ['夏装'],
      likes: 100,
      comments: 2,
      shares: 1,
      views: 0,
      favorite: false,
    })
    expect(typeof item?.interaction).toBe('number')
    expect(typeof item?.score).toBe('number')
  })
})

describe('buildCreators', () => {
  it('groups by platform and author, skipping blank authors', () => {
    const rows = [
      content({ id: 1, author: '  ', likes: 10 }),
      content({ id: 2, author: '小王', likes: 5000, tags: ['美食'], publishedAt: '2026-12-02T00:00:00.000Z' }),
      content({ id: 3, author: '小王', likes: 10, tags: ['美食', '探店'], publishedAt: 'bad-date' }),
      content({ id: 4, author: '小王', likes: 8000, tags: ['美食'], publishedAt: '2026-12-03T00:00:00.000Z', url: 'https://example.com/best', title: '最佳' }),
      content({ id: 5, author: '小李', platform: '小红书', likes: 1000, publishedAt: '' }),
    ]
    const creators = buildCreators(rows, [{ kind: 'creator', id: '小红书:小李', createdAt: '' }])
    const wang = creators.find(item => item.author === '小王')
    const li = creators.find(item => item.author === '小李')
    expect(creators).toHaveLength(2)
    expect(wang).toMatchObject({
      id: '抖音:小王',
      platform: '抖音',
      contentCount: 3,
      highCount: 2,
      maxLikes: 8000,
      latestPublishedAt: '2026-12-03T00:00:00.000Z',
      sampleUrl: 'https://example.com/best',
      sampleTitle: '最佳',
      favorite: false,
    })
    expect(wang?.tags).toEqual(['美食', '探店'])
    expect(li).toMatchObject({
      id: '小红书:小李',
      favorite: true,
      latestPublishedAt: '',
      sampleUrl: 'https://example.com/1',
      contentCount: 1,
      maxLikes: 1000,
    })
    expect(li?.totalInteraction).toBeGreaterThan(0)
  })

  it('keeps the first row as the sample when nothing outranks it', () => {
    const creators = buildCreators([content({ id: 1, author: '小王', likes: 10 })], [])
    expect(creators[0]).toMatchObject({ contentCount: 1, highCount: 0, sampleTitle: '标题', tags: [] })
  })

  it('caps the tag list at the three most frequent tags', () => {
    const tags = ['甲', '乙', '丙', '丁', '甲', '乙', '甲']
    const creators = buildCreators([content({ author: '小王', tags })], [])
    expect(creators[0]?.tags).toEqual(['甲', '乙', '丙'])
  })

  it('returns nothing without a usable author', () => {
    expect(buildCreators([], [])).toEqual([])
  })
})

describe('buildCreatorResult', () => {
  const rows = [
    content({ id: 1, author: '头部', likes: 9000, tags: ['美食'], publishedAt: '2026-12-04T00:00:00.000Z' }),
    content({ id: 2, author: '头部', likes: 8000, tags: ['美食'], publishedAt: '2026-12-03T00:00:00.000Z' }),
    content({ id: 3, author: '中部', likes: 7000, tags: ['家居'], publishedAt: '2026-12-02T00:00:00.000Z' }),
    content({ id: 4, author: '尾部', platform: '小红书', likes: 100, tags: ['探店'], publishedAt: '2026-12-01T00:00:00.000Z' }),
  ]

  it('defaults to quality ranking on the first page', () => {
    const result = buildCreatorResult(rows, {}, [])
    expect(result).toMatchObject({ total: 3, page: 1, pageSize: 20, hasMore: false })
    expect(result.items.map(item => item.author)).toEqual(['头部', '中部', '尾部'])
  })

  it('filters by platform, keyword and favorites', () => {
    expect(buildCreatorResult(rows, { platform: '小红书' }, []).items.map(item => item.author)).toEqual(['尾部'])
    expect(buildCreatorResult(rows, { q: '美食' }, []).items.map(item => item.author)).toEqual(['头部'])
    expect(buildCreatorResult(rows, { q: '  ' }, []).total).toBe(3)
    expect(buildCreatorResult(rows, { q: '无匹配' }, []).items).toEqual([])
    expect(buildCreatorResult(rows, { q: '小红书' }, []).items.map(item => item.author)).toEqual(['尾部'])
    const favorites = [{ kind: 'creator' as const, id: '抖音:中部', createdAt: '' }]
    expect(buildCreatorResult(rows, { favoritesOnly: '1' }, favorites).items.map(item => item.author)).toEqual(['中部'])
    expect(buildCreatorResult(rows, { favoritesOnly: 'true' }, favorites).items.map(item => item.author)).toEqual(['中部'])
    expect(buildCreatorResult(rows, { favoritesOnly: 'no' }, favorites).total).toBe(3)
  })

  it('sorts by recent, interaction and the quality tie-breakers', () => {
    expect(buildCreatorResult(rows, { sort: 'recent' }, []).items.map(item => item.author)).toEqual(['头部', '中部', '尾部'])
    expect(buildCreatorResult(rows, { sort: 'interaction' }, []).items.map(item => item.author)).toEqual(['头部', '中部', '尾部'])
    expect(buildCreatorResult(rows, { sort: 'weird' }, []).items.map(item => item.author)).toEqual(['头部', '中部', '尾部'])
    const undated = [
      content({ id: 1, author: '有日期', likes: 1000, publishedAt: '2026-12-04T00:00:00.000Z' }),
      content({ id: 2, author: '无日期', likes: 1000, publishedAt: '' }),
      content({ id: 3, author: '坏日期', likes: 1000, publishedAt: 'not-a-date' }),
    ]
    expect(buildCreatorResult(undated, { sort: 'recent' }, []).items.map(item => item.author)).toEqual(['有日期', '无日期', '坏日期'])
    const byCount = [
      content({ id: 1, author: '甲', likes: 9000 }),
      content({ id: 2, author: '乙', likes: 9000 }),
      content({ id: 3, author: '乙', likes: 10 }),
    ]
    expect(buildCreatorResult(byCount, { sort: 'quality' }, []).items.map(item => item.author)).toEqual(['乙', '甲'])
    const byInteraction = [
      content({ id: 1, author: '甲', likes: 9000 }),
      content({ id: 2, author: '乙', likes: 8000 }),
      content({ id: 3, author: '丙', likes: 10 }),
    ]
    expect(buildCreatorResult(byInteraction, { sort: 'quality' }, []).items.map(item => item.author)).toEqual(['甲', '乙', '丙'])
  })

  it('pages the creator list', () => {
    const page = buildCreatorResult(rows, { page: '2', pageSize: '1' }, [])
    expect(page).toMatchObject({ page: 2, pageSize: 1, hasMore: true })
    expect(page.items.map(item => item.author)).toEqual(['中部'])
    expect(buildCreatorResult(rows, { page: '0', pageSize: '0' }, [])).toMatchObject({ page: 1, pageSize: 20 })
    expect(buildCreatorResult(rows, { pageSize: '5000' }, []).pageSize).toBe(100)
    expect(buildCreatorResult(rows, { pageSize: '-1' }, []).pageSize).toBe(1)
    expect(buildCreatorResult(rows, { page: '-1' }, []).page).toBe(1)
  })
})

describe('buildDigest', () => {
  it('summarises the last 24 hours and marks the fallback off', () => {
    const digest = buildDigest(sampleRows(), [{ kind: 'content', id: '2', createdAt: '' }], NOW)
    expect(digest).toMatchObject({ periodHours: 24, fallback: false, totalContents: 1 })
    expect(digest.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(digest.platforms).toEqual([{ platform: '抖音', count: 1 }])
    expect(digest.tags).toEqual([{ tag: '服饰', count: 1 }, { tag: '夏装', count: 1 }])
    expect(digest.topContents.map(item => item.id)).toEqual([1])
    expect(digest.topContents[0]?.favorite).toBe(false)
    expect(digest.summary[0]).toContain('近 24 小时采集 1 条内容')
    expect(digest.summary.join('')).toContain('高频标签')
    expect(digest.summary.at(-1)).toContain('数据来自本机采集与共享层同步')
  })

  it('ranks creators and the single hottest content', () => {
    const rows = [
      content({ id: 1, title: '爆款', author: '小王', likes: 9000, platform: '抖音' }),
      content({ id: 2, title: '次热', author: '小王', likes: 5000, platform: '' }),
      content({ id: 3, title: '另一个', author: '小李', likes: 4000, platform: '小红书' }),
    ]
    const digest = buildDigest(rows, [{ kind: 'content', id: '1', createdAt: '' }], NOW)
    expect(digest.topContents[0]).toMatchObject({ title: '爆款', favorite: true })
    expect(digest.platforms).toEqual([
      { platform: '抖音', count: 1 },
      { platform: '未知', count: 1 },
      { platform: '小红书', count: 1 },
    ])
    expect(digest.summary.join('')).toContain('高互动达人：小王')
    expect(digest.summary.join('')).toContain('热度最高：爆款')
  })

  it('falls back to the most recent collection when nothing is fresh', () => {
    const rows = [
      content({ id: 1, collectedAt: '2026-11-01T00:00:00.000Z' }),
      content({ id: 2, collectedAt: 'bad-date' }),
      content({ id: 3, collectedAt: '', publishedAt: '2026-01-05T00:00:00.000Z' }),
    ]
    const digest = buildDigest(rows, [], NOW)
    expect(digest.fallback).toBe(true)
    expect(digest.summary[0]).toContain('近 24 小时暂无新采集')
    expect(digest.totalContents).toBe(3)
    expect(digest.topContents.map(item => item.id)).toEqual([1, 2, 3])
  })

  it('summarises an empty pool without inventing highlights', () => {
    const digest = buildDigest([], [])
    expect(digest.fallback).toBe(true)
    expect(digest.totalContents).toBe(0)
    expect(digest.platforms).toEqual([])
    expect(digest.tags).toEqual([])
    expect(digest.topContents).toEqual([])
    expect(digest.topCreators).toEqual([])
    expect(digest.summary).toHaveLength(2)
  })

  it('keeps unparseable rows only inside the fallback pool', () => {
    const digest = buildDigest([content({ id: 1, collectedAt: 'nope', publishedAt: 'nope' })], [], NOW)
    expect(digest.fallback).toBe(true)
    expect(digest.totalContents).toBe(1)
    expect(digest.tags).toEqual([])
  })

  it('omits creator highlights when no row carries an author', () => {
    const digest = buildDigest([content({ id: 1, author: '', likes: 100 })], [], NOW)
    expect(digest.fallback).toBe(false)
    expect(digest.topCreators).toEqual([])
    expect(digest.summary.join('')).not.toContain('高互动达人')
    expect(digest.summary[0]).toContain('0 个高频标签')
  })

  it('caps the fallback pool at fifty rows', () => {
    const rows = Array.from({ length: 60 }, (_, index) => content({
      id: index + 1,
      author: `作者${index}`,
      likes: index,
      collectedAt: new Date(NOW - (index + 40) * 3_600_000).toISOString(),
    }))
    const digest = buildDigest(rows, [], NOW)
    expect(digest.fallback).toBe(true)
    expect(digest.totalContents).toBe(50)
    expect(digest.topContents).toHaveLength(10)
    expect(digest.platforms).toEqual([{ platform: '抖音', count: 50 }])
  })
})

describe('buildIntelStatus', () => {
  it('splits local and shared rows and orders sources by count', () => {
    const contents = [
      content({ id: 1, sourceId: 1 }),
      content({ id: 2, sourceId: 1 }),
      content({ id: 3, sourceId: 1 }),
      content({ id: 4, sourceId: 2 }),
      content({ id: 5, sourceId: 99 }),
    ]
    const sources = [
      source({ id: 1, name: '本机采集源' }),
      source({ id: 2, name: CORPUS_SOURCE_NAME }),
      source({ id: 3, name: '停用源', status: 'paused' }),
      source({ id: 4, name: '趋势源', scope: 'trend' }),
    ]
    const status = buildIntelStatus(contents, sources, [], [])
    expect(status).toMatchObject({
      contents: 5,
      creators: 1,
      activeSources: 2,
      lastRunAt: '',
      favorites: 0,
      localContents: 4,
      sharedContents: 1,
    })
    expect(status.sources).toEqual([
      { name: '本机采集源', count: 3 },
      { name: CORPUS_SOURCE_NAME, count: 1 },
      { name: '手动导入', count: 1 },
    ])
  })

  it('reads the latest hotspot run time and falls back to the start time', () => {
    const finished = buildIntelStatus([], [source()], [run({ finishedAt: '2026-12-03T12:00:00.000Z' })], [])
    expect(finished.lastRunAt).toBe('2026-12-03T12:00:00.000Z')
    const running = buildIntelStatus([], [source()], [run({ finishedAt: null })], [])
    expect(running.lastRunAt).toBe('2026-12-03T10:00:00.000Z')
    const trendOnly = buildIntelStatus([], [source()], [run({ scope: 'trend', finishedAt: '' })], [])
    expect(trendOnly.lastRunAt).toBe('')
    const blank = buildIntelStatus([], [], [run({ scope: 'trend', startedAt: '', finishedAt: '' })], [{ kind: 'content', id: '1', createdAt: '' }])
    expect(blank).toMatchObject({ lastRunAt: '', favorites: 1, creators: 0, sources: [] })
  })
})

describe('IntelService over a real store', () => {
  let home = ''
  let previousHome: string | undefined
  let store: InsightStore | null = null

  beforeEach(async () => {
    previousHome = process.env.DSH_HOME
    home = await mkdtemp(join(tmpdir(), 'awbotdsh-insight-'))
    process.env.DSH_HOME = home
    store = new InsightStore(join(home, 'store.json'))
    await store.init()
    await store.mutate((db) => {
      db.sources.push(source({ id: 1, name: CORPUS_SOURCE_NAME }))
      db.counters.sources = 1
      db.contents.push(content({ id: 1, sourceId: 1, title: '共享导入的爆款', likes: 2000 }))
      db.contents.push(content({ id: 2, sourceId: 1, title: '本机内容', author: '小王', likes: 50 }))
      db.counters.contents = 2
      db.runs.push(run({ id: 1 }))
      db.counters.runs = 1
    })
  })

  afterEach(async () => {
    store = null
    process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  it('exposes status, feed, creators and digest from the local database', () => {
    if (!store) throw new Error('store missing')
    const intel = IntelService.create(store)
    expect(intel.status()).toMatchObject({ contents: 2, creators: 2, sharedContents: 2, localContents: 0, favorites: 0, lastRunAt: '2026-12-03T11:00:00.000Z' })
    expect(intel.feed({ limit: '10', sort: 'heat' }).items.map(item => item.title)).toEqual(['共享导入的爆款', '本机内容'])
    expect(intel.creators({ pageSize: '10' }).items.map(item => item.author)).toEqual(['作者', '小王'])
    const digest = intel.digest()
    expect(digest.periodHours).toBe(24)
    expect(digest.totalContents).toBeLessThanOrEqual(2)
    expect(intel.favorites()).toEqual([])
  })

  it('adds, replaces and removes favorites', async () => {
    if (!store) throw new Error('store missing')
    const intel = IntelService.create(store)
    const added = await intel.toggleFavorite('content', '1', true)
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({ kind: 'content', id: '1' })
    const replaced = await intel.toggleFavorite('creator', '抖音:小王', true)
    expect(replaced).toHaveLength(2)
    expect(replaced.map(item => item.kind).sort()).toEqual(['content', 'creator'])
    const kept = await intel.toggleFavorite('content', '2', true)
    expect(kept).toHaveLength(3)
    const removed = await intel.toggleFavorite('content', '1', false)
    expect(removed.map(item => item.id).sort()).toEqual(['2', '抖音:小王'])
    expect(intel.favorites().map(item => item.id).sort()).toEqual(['2', '抖音:小王'])
    const off = await intel.toggleFavorite('content', '2', false)
    expect(off.map(item => item.id)).toEqual(['抖音:小王'])
    const cleared = await intel.toggleFavorite('creator', '抖音:小王', false)
    expect(cleared).toEqual([])
    expect(intel.feed({ favoritesOnly: '1' }).items).toEqual([])
    expect(intel.status()).toMatchObject({ favorites: 0 })
  })

  it('rejects a favorite toggle without a target id', async () => {
    if (!store) throw new Error('store missing')
    const intel = IntelService.create(store)
    await expect(intel.toggleFavorite('content', '', true)).rejects.toThrow('缺少收藏对象 id')
  })

  it('tolerates a legacy database without a favorites collection', async () => {
    const db: Partial<InsightDatabase> = {
      contents: [content({ id: 7, title: '旧库内容' })],
      products: [],
      sources: [],
      runs: [],
    }
    const legacy = Object.assign(Object.create(InsightStore.prototype), {
      snapshot: () => db as InsightDatabase,
      mutate: async (work: (draft: InsightDatabase) => unknown) => work(db as InsightDatabase),
    }) as InsightStore
    const intel = IntelService.create(legacy)
    expect(intel.favorites()).toBeUndefined()
    await expect(intel.toggleFavorite('creator', '抖音:作者', true)).resolves.toEqual([
      { kind: 'creator', id: '抖音:作者', createdAt: expect.any(String) as string },
    ])
    expect(intel.status()).toMatchObject({ contents: 1, sharedContents: 0, localContents: 1, favorites: 1 })
    expect(intel.creators({ favoritesOnly: '1' }).total).toBe(1)
    expect(intel.digest().topContents.map(item => item.id)).toEqual([7])
  })
})
