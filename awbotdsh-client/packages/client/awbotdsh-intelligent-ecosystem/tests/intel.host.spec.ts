import { describe, expect, it } from 'vitest'
import { InsightStore } from '../src/store.ts'
import type { InsightContent, InsightDatabase, InsightSource } from '../src/types.ts'
import { CORPUS_SOURCE_NAME } from '../src/corpus/constants.ts'
import { buildCreators, buildDigest, buildFeed, buildIntelStatus, interactionOf, scoreOf } from '../src/intel/analysis.ts'
import { IntelService } from '../src/intel/service.ts'

function row (over: Partial<InsightContent>): InsightContent {
  return {
    id: 1,
    kind: 'content',
    sourceId: 1,
    runId: 1,
    subscriptionId: 0,
    purpose: 'hotspot',
    title: 'title',
    url: 'https://example.com/1',
    platform: '抖音',
    author: '作者A',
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

const now = Date.parse('2026-12-04T00:00:00.000Z')

function sourceRow (over: Partial<InsightSource>): InsightSource {
  return {
    id: 1,
    name: 'source',
    scope: 'hotspot',
    purpose: 'hotspot',
    kind: 'platformSearch',
    platform: '',
    keyword: '',
    urlTemplate: '',
    siteUrl: '',
    pageObject: '',
    loginRequired: false,
    status: 'active',
    note: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

function emptyDb (over: Partial<InsightDatabase>): InsightDatabase {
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
    ...over,
  }
}

function fakeStore (data: InsightDatabase): InsightStore {
  const store: InsightStore = Object.create(InsightStore.prototype) as InsightStore
  Object.assign(store, {
    snapshot: () => structuredClone(data),
    mutate: (work: (db: InsightDatabase) => unknown) => Promise.resolve(work(data)),
  })
  return store
}

describe('intel analysis', () => {
  it('scores interaction and decays with age', () => {
    expect(interactionOf({ likes: 1000, comments: 0, shares: 0 })).toBeCloseTo(30.0, 1)
    const fresh = row({ likes: 1000, publishedAt: '2026-12-03T23:00:00.000Z' })
    const old = row({ likes: 1000, publishedAt: '2026-11-01T00:00:00.000Z' })
    expect(scoreOf(fresh, now)).toBeGreaterThan(scoreOf(old, now))
  })

  it('filters and sorts the feed', () => {
    const rows = [
      row({ id: 1, title: '穿搭A', platform: '抖音', likes: 100 }),
      row({ id: 2, title: '穿搭B', platform: '抖音', likes: 10000, tags: ['服饰内衣'] }),
      row({ id: 3, title: '家居C', platform: '小红书', likes: 5000, tags: ['家居家纺'] }),
    ]
    const hot = buildFeed(rows, { sort: 'heat', limit: '10' }, [], now)
    expect(hot.items.map(item => item.id)).toEqual([2, 3, 1])
    const filtered = buildFeed(rows, { platform: '抖音', tag: '服饰', limit: '10' }, [], now)
    expect(filtered.items.map(item => item.id)).toEqual([2])
    const saved = buildFeed(rows, { favoritesOnly: '1', limit: '10' }, [{ kind: 'content', id: '3', createdAt: '' }], now)
    expect(saved.items.map(item => item.id)).toEqual([3])
  })

  it('aggregates creators and marks high interaction', () => {
    const rows = [
      row({ id: 1, author: '小王', likes: 5000 }),
      row({ id: 2, author: '小王', likes: 10 }),
      row({ id: 3, author: '小李', likes: 1000 }),
    ]
    const creators = buildCreators(rows, [{ kind: 'creator', id: '抖音:小李', createdAt: '' }])
    const wang = creators.find(item => item.author === '小王')
    const li = creators.find(item => item.author === '小李')
    expect(wang).toMatchObject({ contentCount: 2, highCount: 1 })
    expect(li?.favorite).toBe(true)
  })

  it('builds a digest and falls back when there is no recent collection', () => {
    const recent = buildDigest([row({ id: 1, title: '今日爆款', likes: 1000 })], [], now)
    expect(recent.totalContents).toBe(1)
    expect(recent.topContents[0]?.title).toBe('今日爆款')
    expect(recent.fallback).toBe(false)

    const old = buildDigest([row({ id: 2, title: '旧内容', collectedAt: '2026-11-01T00:00:00.000Z' })], [], now)
    expect(old.fallback).toBe(true)
    expect(old.summary[0]).toContain('暂无新采集')
  })

  it('splits the status by data source', () => {
    const contents = [
      row({ id: 1, sourceId: 1 }),
      row({ id: 2, sourceId: 1 }),
      row({ id: 3, sourceId: 2 }),
      row({ id: 4, sourceId: 99 }),
    ]
    const sources = [
      sourceRow({ id: 1, name: '本机采集源' }),
      sourceRow({ id: 2, name: CORPUS_SOURCE_NAME }),
    ]
    const status = buildIntelStatus(contents, sources, [], [])
    expect(status).toMatchObject({ contents: 4, localContents: 3, sharedContents: 1 })
    expect(status.sources).toEqual([
      { name: '本机采集源', count: 2 },
      { name: CORPUS_SOURCE_NAME, count: 1 },
      { name: '手动导入', count: 1 },
    ])
  })

  it('analyses a local store with no shared layer involved', () => {
    const db = emptyDb({
      contents: [row({ id: 1, title: '本机爆款', likes: 1000 })],
      products: [],
      sources: [],
      runs: [],
      favorites: [],
    })
    const intel = IntelService.create(fakeStore(db))
    expect(intel.feed({ limit: '10' }).items.map(item => item.title)).toEqual(['本机爆款'])
    expect(intel.digest().totalContents).toBe(1)
    expect(intel.status()).toMatchObject({ contents: 1, localContents: 1, sharedContents: 0 })
  })
})
