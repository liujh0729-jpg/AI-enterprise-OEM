import type { InsightContent, InsightFavorite, InsightRun, InsightSource } from '../types.ts'
import { CORPUS_SOURCE_NAME } from '../corpus/constants.ts'
import type {
  IntelContent,
  IntelCreator,
  IntelCreatorQuery,
  IntelCreatorResult,
  IntelCreatorSort,
  IntelDigest,
  IntelFeedQuery,
  IntelFeedResult,
  IntelSort,
  IntelStatus,
} from './types.ts'

/** 互动分沿用电商情报常用口径：10×log10(1 + 赞 + 3×评 + 5×转)。 */
export function interactionOf (row: Pick<InsightContent, 'likes' | 'comments' | 'shares'>): number {
  return 10 * Math.log10(1 + Math.max(0, row.likes) + 3 * Math.max(0, row.comments) + 5 * Math.max(0, row.shares))
}

/** 时间衰减：以 72 小时为半衰期，越新的内容越靠前。 */
export function freshnessOf (now: number, publishedAt: string, collectedAt: string): number {
  const time = Date.parse(publishedAt || collectedAt)
  if (!Number.isFinite(time)) return 0.5
  const hours = Math.max(0, (now - time) / 3_600_000)
  return Math.pow(0.5, hours / 72)
}

export function scoreOf (row: Pick<InsightContent, 'likes' | 'comments' | 'shares' | 'publishedAt' | 'collectedAt'>, now: number): number {
  return interactionOf(row) * freshnessOf(now, row.publishedAt, row.collectedAt)
}

function favoriteSet (favorites: InsightFavorite[]): { contents: Set<string>; creators: Set<string> } {
  return {
    contents: new Set(favorites.filter(item => item.kind === 'content').map(item => item.id)),
    creators: new Set(favorites.filter(item => item.kind === 'creator').map(item => item.id)),
  }
}

function tagsOf (row: InsightContent): string[] {
  return [...new Set([...row.tags, ...row.keywords].map(item => item.trim()).filter(Boolean))]
}

function toIntel (row: InsightContent, now: number, favorite: boolean): IntelContent {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    platform: row.platform,
    author: row.author,
    summary: row.summary,
    tags: row.tags,
    keywords: row.keywords,
    likes: row.likes,
    comments: row.comments,
    shares: row.shares,
    views: row.views,
    publishedAt: row.publishedAt,
    collectedAt: row.collectedAt,
    interaction: Number(interactionOf(row).toFixed(2)),
    score: Number(scoreOf(row, now).toFixed(2)),
    favorite,
  }
}

function withinDays (row: InsightContent, days: number, now: number): boolean {
  if (!days) return true
  const time = Date.parse(row.publishedAt || row.collectedAt)
  return Number.isFinite(time) ? now - time <= days * 86_400_000 : true
}

function contains (value: string, needle: string): boolean {
  return value.toLowerCase().includes(needle)
}

export function buildFeed (
  rows: InsightContent[],
  query: IntelFeedQuery,
  favorites: InsightFavorite[],
  now = Date.now(),
): IntelFeedResult {
  const fav = favoriteSet(favorites)
  const search = (query.q ?? '').trim().toLowerCase()
  const platform = (query.platform ?? '').trim()
  const tag = (query.tag ?? '').trim().toLowerCase()
  const days = Math.max(0, Number(query.days) || 0)
  const minLikes = Math.max(0, Number(query.minLikes) || 0)
  const sort: IntelSort = query.sort === 'heat' || query.sort === 'published' || query.sort === 'recent' ? query.sort : 'smart'
  const favoritesOnly = query.favoritesOnly === '1' || query.favoritesOnly === 'true'
  const offset = Math.max(0, Number(query.offset) || 0)
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50))

  const filtered = rows.filter((row) => {
    if (platform && row.platform !== platform) return false
    if (minLikes && row.likes < minLikes) return false
    if (!withinDays(row, days, now)) return false
    if (favoritesOnly && !fav.contents.has(String(row.id))) return false
    if (tag && ![...tagsOf(row), row.title, row.summary].some(value => contains(value, tag))) return false
    if (search && ![row.title, row.summary, row.author, ...tagsOf(row)].some(value => contains(value, search))) return false
    return true
  })

  filtered.sort((left, right) => {
    if (sort === 'published') return (Date.parse(right.publishedAt) || 0) - (Date.parse(left.publishedAt) || 0)
    if (sort === 'recent') return (Date.parse(right.collectedAt) || 0) - (Date.parse(left.collectedAt) || 0)
    if (sort === 'heat') return interactionOf(right) - interactionOf(left)
    return scoreOf(right, now) - scoreOf(left, now)
  })

  const items = filtered.slice(offset, offset + limit).map(row => toIntel(row, now, fav.contents.has(String(row.id))))
  return {
    items,
    total: filtered.length,
    offset,
    limit,
    hasMore: offset + items.length < filtered.length,
    method: sort,
    generatedAt: new Date(now).toISOString(),
  }
}

function creatorIdOf (row: InsightContent): string {
  return `${row.platform}:${row.author}`
}

export function buildCreators (rows: InsightContent[], favorites: InsightFavorite[]): IntelCreator[] {
  const fav = favoriteSet(favorites)
  const groups = new Map<string, {
    platform: string
    author: string
    rows: InsightContent[]
  }>()
  for (const row of rows) {
    const author = row.author.trim()
    if (!author) continue
    const id = creatorIdOf(row)
    const group = groups.get(id) ?? { platform: row.platform, author, rows: [] }
    group.rows.push(row)
    groups.set(id, group)
  }
  return [...groups.entries()].map(([id, group]) => {
    let maxLikes = 0
    let totalInteraction = 0
    let highCount = 0
    let latest = ''
    let best = group.rows[0]
    const tagCounts = new Map<string, number>()
    for (const row of group.rows) {
      maxLikes = Math.max(maxLikes, row.likes)
      const interaction = interactionOf(row)
      totalInteraction += interaction
      if (interaction >= 30) highCount += 1
      if ((Date.parse(row.publishedAt) || 0) > (Date.parse(latest) || 0)) latest = row.publishedAt
      if (best === undefined || interactionOf(row) > interactionOf(best)) best = row
      for (const tag of tagsOf(row)) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
    }
    const tags = [...tagCounts.entries()].sort((left, right) => right[1] - left[1]).slice(0, 3).map(([tag]) => tag)
    return {
      id,
      platform: group.platform,
      author: group.author,
      contentCount: group.rows.length,
      highCount,
      maxLikes,
      totalInteraction: Number(totalInteraction.toFixed(2)),
      latestPublishedAt: latest,
      tags,
      sampleUrl: best?.url ?? '',
      sampleTitle: best?.title ?? '',
      favorite: fav.creators.has(id),
    }
  })
}

export function buildCreatorResult (
  rows: InsightContent[],
  query: IntelCreatorQuery,
  favorites: InsightFavorite[],
): IntelCreatorResult {
  const search = (query.q ?? '').trim().toLowerCase()
  const platform = (query.platform ?? '').trim()
  const favoritesOnly = query.favoritesOnly === '1' || query.favoritesOnly === 'true'
  const sort: IntelCreatorSort = query.sort === 'recent' || query.sort === 'interaction' ? query.sort : 'quality'
  const page = Math.max(1, Number(query.page) || 1)
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20))

  const filtered = buildCreators(rows, favorites).filter((item) => {
    if (platform && item.platform !== platform) return false
    if (favoritesOnly && !item.favorite) return false
    if (search && ![item.author, item.platform, ...item.tags].some(value => contains(value, search))) return false
    return true
  })

  filtered.sort((left, right) => {
    if (sort === 'recent') return (Date.parse(right.latestPublishedAt) || 0) - (Date.parse(left.latestPublishedAt) || 0)
    if (sort === 'interaction') return right.totalInteraction - left.totalInteraction
    return right.highCount - left.highCount || right.contentCount - left.contentCount || right.totalInteraction - left.totalInteraction
  })

  return {
    items: filtered.slice((page - 1) * pageSize, page * pageSize),
    total: filtered.length,
    page,
    pageSize,
    hasMore: page * pageSize < filtered.length,
  }
}

function shanghaiDate (time: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(time))
}

export function buildDigest (rows: InsightContent[], favorites: InsightFavorite[], now = Date.now()): IntelDigest {
  const periodHours = 24
  const cutoff = now - periodHours * 3_600_000
  const recent = rows.filter((row) => {
    const time = Date.parse(row.collectedAt || row.publishedAt)
    return Number.isFinite(time) && time >= cutoff
  })
  const fallback = recent.length === 0
  const pool = fallback
    ? [...rows].sort((left, right) => (Date.parse(right.collectedAt) || 0) - (Date.parse(left.collectedAt) || 0)).slice(0, 50)
    : recent

  const fav = favoriteSet(favorites)
  const topContents = pool
    .map(row => toIntel(row, now, fav.contents.has(String(row.id))))
    .sort((left, right) => right.score - left.score)
    .slice(0, 10)

  const platformCounts = new Map<string, number>()
  const tagCounts = new Map<string, number>()
  for (const row of pool) {
    platformCounts.set(row.platform || '未知', (platformCounts.get(row.platform || '未知') ?? 0) + 1)
    for (const tag of tagsOf(row)) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
  }
  const platforms = [...platformCounts.entries()].sort((left, right) => right[1] - left[1]).slice(0, 8)
    .map(([platform, count]) => ({ platform, count }))
  const tags = [...tagCounts.entries()].sort((left, right) => right[1] - left[1]).slice(0, 8)
    .map(([tag, count]) => ({ tag, count }))
  const topCreators = buildCreators(pool, favorites)
    .sort((left, right) => right.highCount - left.highCount || right.totalInteraction - left.totalInteraction)
    .slice(0, 5)

  const summary: string[] = []
  summary.push(`${fallback ? '近 24 小时暂无新采集，以下为最近内容' : `近 ${periodHours} 小时采集 ${pool.length} 条内容`}；覆盖 ${platforms.length} 个平台、${tags.length} 个高频标签。`)
  if (topContents[0]) summary.push(`热度最高：${topContents[0].title}（${topContents[0].platform} · 互动分 ${topContents[0].interaction}）。`)
  if (tags.length) summary.push(`高频标签：${tags.slice(0, 3).map(item => item.tag).join('、')}。`)
  if (topCreators[0]) summary.push(`高互动达人：${topCreators[0].author}（高互动 ${topCreators[0].highCount} 条）。`)
  summary.push('互动量只反映公开页面的赞评转，不等于销量；数据来自本机采集与共享层同步。')

  return {
    date: shanghaiDate(now),
    generatedAt: new Date(now).toISOString(),
    periodHours,
    fallback,
    totalContents: pool.length,
    platforms,
    tags,
    topContents,
    topCreators,
    summary,
    note: '互动量不等于销量；共享层数据需先完成采集与贡献义务。',
  }
}

export function buildIntelStatus (
  contents: InsightContent[],
  sources: InsightSource[],
  runs: InsightRun[],
  favorites: InsightFavorite[],
): IntelStatus {
  const creators = buildCreators(contents, favorites)
  const hotspotRuns = runs.filter(run => run.scope === 'hotspot')
  const nameById = new Map(sources.map(source => [source.id, source.name]))
  const bySource = new Map<string, number>()
  for (const row of contents) {
    const name = nameById.get(row.sourceId) ?? '手动导入'
    bySource.set(name, (bySource.get(name) ?? 0) + 1)
  }
  const sharedContents = bySource.get(CORPUS_SOURCE_NAME) ?? 0
  return {
    contents: contents.length,
    creators: creators.length,
    activeSources: sources.filter(source => source.scope === 'hotspot' && source.status === 'active').length,
    lastRunAt: hotspotRuns[0]?.finishedAt ?? hotspotRuns[0]?.startedAt ?? '',
    favorites: favorites.length,
    localContents: contents.length - sharedContents,
    sharedContents,
    sources: [...bySource.entries()].sort((left, right) => right[1] - left[1]).map(([name, count]) => ({ name, count })),
  }
}
