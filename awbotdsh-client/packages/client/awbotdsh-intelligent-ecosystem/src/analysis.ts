import {
  PRICE_BANDS,
  SCORE_DEFAULTS,
  platformLabel,
} from './constants.ts'
import { STAGE_KEYS } from './contracts.generated.ts'
import type {
  InsightAnalysis,
  InsightColorMetric,
  InsightContent,
  InsightDatabase,
  InsightElementMetric,
  InsightHotspot,
  InsightHotspotMember,
  InsightPriceBand,
  InsightProduct,
  InsightQuadrantPoint,
  InsightScope,
  InsightStage,
} from './types.ts'

const DAY = 86_400_000

export function clampDays(value: unknown, fallback = 7): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(365, Math.max(1, Math.floor(parsed)))
}

function timeOf(value: string): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function within(itemTime: string, now: number, days: number): boolean {
  const time = timeOf(itemTime)
  return time > 0 && time >= now - days * DAY
}

export function interactionOf(content: Pick<InsightContent, 'likes' | 'comments' | 'shares' | 'views'>): number {
  return Math.max(0, content.likes) + Math.max(0, content.comments) * 2
    + Math.max(0, content.shares) * 3 + Math.max(0, content.views) * 0.02
}

/** 没有采集/导入关键词时，从标签与标题里提取可分组词；不引入分词依赖。 */
export function deriveKeywords(title: string, tags: string[] = []): string[] {
  const words = new Set<string>()
  const push = (value: string): void => {
    const clean = value.trim().replace(/^#+|#+$/g, '').replace(/\s+/g, '')
    if (clean.length >= 2 && clean.length <= 24) words.add(clean)
  }
  for (const tag of tags) push(tag)
  for (const match of title.matchAll(/#([^#\s]{1,24})#?/g)) push(match[1] ?? '')
  for (const segment of title.split(/[\s,，。.!！?？:：;；|/\\()[\]{}<>《》"'“”‘’、\-—~·]+/)) {
    if (!segment) continue
    if (/^[\u4e00-\u9fa5]+$/.test(segment)) {
      if (segment.length >= 2 && segment.length <= 12) push(segment)
      else if (segment.length > 12) {
        for (let index = 0; index + 4 <= segment.length; index += 2) push(segment.slice(index, index + 4))
      }
    } else if (segment.length >= 3 && segment.length <= 24) {
      push(segment)
    }
  }
  return [...words].slice(0, 8)
}

function keywordsOf(content: InsightContent): string[] {
  const explicit = content.keywords.filter(keyword => keyword.trim().length >= 2)
  return explicit.length ? explicit.slice(0, 8) : deriveKeywords(content.title, content.tags)
}

/** 并查集：共享关键词的内容归并为同一热点，出现率过高的词不参与合并，避免全量并成一团。 */
function groupContents(contents: InsightContent[]): Array<{ keywords: string[]; members: InsightContent[] }> {
  const keywordCounts = new Map<string, number>()
  for (const content of contents) {
    for (const keyword of keywordsOf(content)) {
      keywordCounts.set(keyword, (keywordCounts.get(keyword) ?? 0) + 1)
    }
  }
  const threshold = Math.max(3, Math.ceil(contents.length * 0.3))
  const parent = contents.map((_item, index) => index)
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) root = parent[root] as number
    while (parent[index] !== root) {
      const next = parent[index] as number
      parent[index] = root
      index = next
    }
    return root
  }
  const union = (left: number, right: number): void => {
    const rootLeft = find(left)
    const rootRight = find(right)
    if (rootLeft !== rootRight) parent[rootRight] = rootLeft
  }
  const keywordOwner = new Map<string, number>()
  contents.forEach((content, index) => {
    for (const keyword of keywordsOf(content)) {
      if ((keywordCounts.get(keyword) ?? 0) > threshold) continue
      const owner = keywordOwner.get(keyword)
      if (owner === undefined) keywordOwner.set(keyword, index)
      else union(owner, index)
    }
  })
  const buckets = new Map<number, InsightContent[]>()
  contents.forEach((content, index) => {
    const root = find(index)
    const bucket = buckets.get(root)
    if (bucket) bucket.push(content)
    else buckets.set(root, [content])
  })
  const groups: Array<{ keywords: string[]; members: InsightContent[] }> = []
  for (const members of buckets.values()) {
    const counts = new Map<string, number>()
    for (const member of members) {
      for (const keyword of keywordsOf(member)) counts.set(keyword, (counts.get(keyword) ?? 0) + 1)
    }
    const keywords = [...counts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .map(([keyword]) => keyword)
      .slice(0, 6)
    groups.push({ keywords: keywords.length ? keywords : ['未分类内容'], members })
  }
  return groups
}

function percentileOf(values: number[], value: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const below = sorted.filter(item => item <= value).length
  return below / sorted.length
}

export function hotspotStage(input: {
  growthRate: number
  percentile: number
}): InsightStage {
  const { growthRate, percentile } = input
  if (growthRate >= SCORE_DEFAULTS.growthSprint && percentile < 0.3) return 'emerging'
  if (growthRate <= SCORE_DEFAULTS.growthDown) return 'declining'
  if (percentile >= SCORE_DEFAULTS.peakPercentile && growthRate < SCORE_DEFAULTS.growthUp) return 'peak'
  if (growthRate >= SCORE_DEFAULTS.growthUp) return 'rising'
  return 'stable'
}

function growthOf(times: Array<{ time: number; weight: number }>, now: number, days: number): number {
  const half = days * DAY / 2
  let recent = 0
  let previous = 0
  for (const row of times) {
    if (row.time >= now - half) recent += row.weight
    else if (row.time >= now - days * DAY) previous += row.weight
  }
  if (previous <= 0) return recent > 0 ? 1 : 0
  return Math.max(-1, Math.min(3, (recent - previous) / previous))
}

function memberOf(content: InsightContent): InsightHotspotMember {
  return {
    id: content.id,
    title: content.title,
    url: content.url,
    platform: content.platform,
    author: content.author,
    likes: content.likes,
    comments: content.comments,
    shares: content.shares,
    views: content.views,
    publishedAt: content.publishedAt,
  }
}

export function analyzeHotspots(contents: InsightContent[], now = Date.now(), days = 7): InsightHotspot[] {
  const scoped = contents.filter(content => within(content.collectedAt, now, days))
  if (!scoped.length) return []
  const groups = groupContents(scoped)
  const raw = groups.map((group) => {
    const interaction = group.members.reduce((sum, content) => sum + interactionOf(content), 0)
    const platforms = [...new Set(group.members.map(content => content.platform))]
    const times = group.members.map(content => ({
      time: timeOf(content.publishedAt) || timeOf(content.collectedAt),
      weight: interactionOf(content) || 1,
    }))
    return {
      group,
      interaction,
      platforms,
      growthRate: growthOf(times, now, days),
    }
  })
  const interactions = raw.map(row => row.interaction)
  const counts = raw.map(row => row.group.members.length)
  const maxInteraction = Math.max(...interactions, 1)
  const maxCount = Math.max(...counts, 1)
  const hotspots = raw.map((row) => {
    const percentile = percentileOf(interactions, row.interaction)
    const growth = row.growthRate
    const count = row.group.members.length
    const score = Math.round((
      (row.interaction / maxInteraction) * SCORE_DEFAULTS.interaction
      + Math.max(-1, Math.min(1, growth)) * SCORE_DEFAULTS.growth
      + Math.min(1, row.platforms.length / 3) * SCORE_DEFAULTS.crossPlatform
      + (count / maxCount) * SCORE_DEFAULTS.contentCount
    ) * 10) / 10
    const sentiment: Record<string, number> = {}
    for (const content of row.group.members) {
      const key = content.sentiment || '未标注'
      sentiment[key] = (sentiment[key] ?? 0) + 1
    }
    const members = [...row.group.members]
      .sort((left, right) => interactionOf(right) - interactionOf(left))
      .slice(0, 12)
      .map(memberOf)
    const publishTimes = row.group.members.map(content => timeOf(content.publishedAt) || timeOf(content.collectedAt))
    return {
      name: row.group.keywords[0] ?? row.group.members[0]?.title ?? '未分类内容',
      keywords: row.group.keywords,
      platforms: row.platforms,
      contentCount: count,
      interaction: Math.round(row.interaction),
      growthRate: Math.round(growth * 100) / 100,
      crossPlatform: row.platforms.length,
      hotScore: score,
      stage: hotspotStage({ growthRate: growth, percentile }),
      firstPublishAt: publishTimes.length ? new Date(Math.min(...publishTimes)).toISOString() : '',
      sentiment,
      members,
    } satisfies InsightHotspot
  })
  return hotspots.sort((left, right) => right.hotScore - left.hotScore)
}

/** 页面常写颜色名而不是 hex；这里只做常见色的确定性映射，识别不了就留空，不猜。 */
const COLOR_NAMES: Record<string, string> = {
  '黑': '#000000',
  '黑色': '#000000',
  '白': '#ffffff',
  '白色': '#ffffff',
  '红': '#e53935',
  '红色': '#e53935',
  '粉': '#f48fb1',
  '粉色': '#f48fb1',
  '蓝': '#1e88e5',
  '蓝色': '#1e88e5',
  '藏青': '#1a237e',
  '绿': '#43a047',
  '绿色': '#43a047',
  '军绿': '#6b7f3a',
  '卡其': '#c3b091',
  '米白': '#f5f0e1',
  '米色': '#f5f0e1',
  '黄': '#fdd835',
  '黄色': '#fdd835',
  '橙': '#fb8c00',
  '橙色': '#fb8c00',
  '紫': '#8e24aa',
  '紫色': '#8e24aa',
  '灰': '#9e9e9e',
  '灰色': '#9e9e9e',
  '棕': '#795548',
  '棕色': '#795548',
  '咖啡': '#6d4c41',
  black: '#000000',
  white: '#ffffff',
  red: '#e53935',
  pink: '#f48fb1',
  blue: '#1e88e5',
  navy: '#1a237e',
  green: '#43a047',
  khaki: '#c3b091',
  beige: '#f5f0e1',
  yellow: '#fdd835',
  orange: '#fb8c00',
  purple: '#8e24aa',
  gray: '#9e9e9e',
  grey: '#9e9e9e',
  brown: '#795548',
}

function normalizeHex(value: string): string {
  const clean = value.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(clean)) return clean
  if (/^#[0-9a-f]{3}$/.test(clean)) {
    return `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`
  }
  if (/^[0-9a-f]{6}$/.test(clean)) return `#${clean}`
  return COLOR_NAMES[clean] ?? ''
}

function aggregateTags(products: InsightProduct[]): Map<string, Array<{ time: number; weight: number }>> {
  const map = new Map<string, Array<{ time: number; weight: number }>>()
  for (const product of products) {
    const time = timeOf(product.listedAt) || timeOf(product.collectedAt)
    const tags = product.elementTags.length ? product.elementTags : deriveKeywords(product.title).slice(0, 3)
    for (const tag of tags) {
      const clean = tag.trim()
      if (!clean) continue
      const rows = map.get(clean)
      if (rows) rows.push({ time, weight: 1 })
      else map.set(clean, [{ time, weight: 1 }])
    }
  }
  return map
}

export function analyzeElements(products: InsightProduct[], now = Date.now(), days = 30): InsightElementMetric[] {
  const scoped = products.filter(product => within(product.collectedAt, now, days))
  const map = aggregateTags(scoped)
  return [...map.entries()]
    .map(([tag, rows]) => ({
      tag,
      count: rows.length,
      growthRate: Math.round(growthOf(rows, now, days) * 100) / 100,
    }))
    .sort((left, right) => right.count - left.count || left.tag.localeCompare(right.tag))
    .slice(0, 40)
}

export function analyzeColors(products: InsightProduct[], now = Date.now(), days = 30): InsightColorMetric[] {
  const scoped = products.filter(product => within(product.collectedAt, now, days))
  const map = new Map<string, Array<{ time: number; weight: number }>>()
  for (const product of scoped) {
    const time = timeOf(product.listedAt) || timeOf(product.collectedAt)
    for (const color of product.colors) {
      const hex = normalizeHex(color)
      if (!hex) continue
      const rows = map.get(hex)
      if (rows) rows.push({ time, weight: 1 })
      else map.set(hex, [{ time, weight: 1 }])
    }
  }
  const total = [...map.values()].reduce((sum, rows) => sum + rows.length, 0) || 1
  return [...map.entries()]
    .map(([hex, rows]) => ({
      hex,
      count: rows.length,
      share: Math.round((rows.length / total) * 1000) / 10,
      growthRate: Math.round(growthOf(rows, now, days) * 100) / 100,
    }))
    .sort((left, right) => right.count - left.count || left.hex.localeCompare(right.hex))
    .slice(0, 40)
}

export function priceBandOf(price: number | null): string {
  if (price === null || !Number.isFinite(price) || price < 0) return '未标价'
  const band = PRICE_BANDS.find(item => price >= item.min && (item.max === null || price < item.max))
  return band?.band ?? '未标价'
}

function commercialScore(product: InsightProduct, now: number): number {
  const sales = Math.log10((product.sales ?? 0) + 1) * 25
  const reviews = Math.log10((product.reviews ?? 0) + 1) * 15
  const listed = timeOf(product.listedAt) || timeOf(product.collectedAt)
  const freshness = listed > 0 && now - listed <= 30 * DAY ? 20 : 0
  return Math.round((sales + reviews + freshness) * 10) / 10
}

export function analyzePriceBands(products: InsightProduct[], now = Date.now()): InsightPriceBand[] {
  const total = products.length || 1
  const rows: InsightPriceBand[] = PRICE_BANDS.map((band) => {
    const members = products.filter(product => priceBandOf(product.price) === band.band)
    const priced = members.filter(product => product.price !== null)
    const avgPrice = priced.length
      ? priced.reduce((sum, product) => sum + (product.price ?? 0), 0) / priced.length
      : 0
    const avgSales = members.length
      ? members.reduce((sum, product) => sum + (product.sales ?? 0), 0) / members.length
      : 0
    const fresh = members.filter((product) => {
      const time = timeOf(product.listedAt) || timeOf(product.collectedAt)
      return time > 0 && now - time <= 30 * DAY
    }).length
    const newRatio = members.length ? fresh / members.length : 0
    const hotScore = Math.round((
      Math.min(1, Math.log10(avgSales + 1) / 4) * 45
      + newRatio * 30
      + (members.length / total) * 25
    ) * 10) / 10
    return {
      band: band.band,
      min: band.min,
      max: band.max,
      count: members.length,
      share: Math.round((members.length / total) * 1000) / 10,
      avgPrice: Math.round(avgPrice * 100) / 100,
      avgSales: Math.round(avgSales * 10) / 10,
      newRatio: Math.round(newRatio * 100) / 10,
      hotScore,
    }
  })
  return rows
}

function occurs(haystack: string, needle: string): boolean {
  return needle.length >= 2 && haystack.toLowerCase().includes(needle.toLowerCase())
}

export function analyzeQuadrant(
  contents: InsightContent[],
  products: InsightProduct[],
  elements: InsightElementMetric[],
  now = Date.now(),
): InsightQuadrantPoint[] {
  return elements
    .map((element) => {
      const relatedContents = contents.filter(content =>
        content.keywords.some(keyword => occurs(keyword, element.tag) || occurs(element.tag, keyword))
        || occurs(content.title, element.tag)
        || content.tags.some(tag => occurs(tag, element.tag)))
      const relatedProducts = products.filter(product => product.elementTags.includes(element.tag))
      return {
        concept: element.tag,
        interaction: Math.round(relatedContents.reduce((sum, content) => sum + interactionOf(content), 0)),
        commercial: Math.round(
          relatedProducts.reduce((sum, product) => sum + commercialScore(product, now), 0) * 10,
        ) / 10,
        contentCount: relatedContents.length,
        productCount: relatedProducts.length,
      } satisfies InsightQuadrantPoint
    })
    .filter(point => point.productCount > 0 || point.contentCount > 0)
    .sort((left, right) => (right.interaction + right.commercial * 10) - (left.interaction + left.commercial * 10))
    .slice(0, 16)
}

function distributionOf(values: string[]): Array<{ platform: string; count: number }> {
  const counts = new Map<string, number>()
  for (const value of values) {
    const key = value || 'unknown'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([platform, count]) => ({ platform: platformLabel(platform), count }))
    .sort((left, right) => right.count - left.count)
}

export function buildAnalysis(db: InsightDatabase, scope: InsightScope, days: number, now = Date.now()): InsightAnalysis {
  const period = clampDays(days, scope === 'hotspot' ? 7 : 30)
  const contents = db.contents.filter(content => within(content.collectedAt, now, period))
  const products = db.products.filter(product => within(product.collectedAt, now, period))
  const hotspots = scope === 'hotspot' ? analyzeHotspots(db.contents, now, period) : []
  const elements = scope === 'trend' ? analyzeElements(products, now, period) : []
  const colors = scope === 'trend' ? analyzeColors(products, now, period) : []
  const priceBands = scope === 'trend' ? analyzePriceBands(products, now) : []
  const quadrant = scope === 'trend' ? analyzeQuadrant(contents, products, elements, now) : []
  const stageCounts = new Map<InsightStage, number>()
  for (const stage of STAGE_KEYS) stageCounts.set(stage, 0)
  for (const hotspot of hotspots) stageCounts.set(hotspot.stage, (stageCounts.get(hotspot.stage) ?? 0) + 1)
  const priced = products.filter(product => product.price !== null)
  return {
    scope,
    days: period,
    generatedAt: new Date(now).toISOString(),
    contents: contents.length,
    products: products.length,
    hotspots,
    elements,
    colors,
    priceBands,
    quadrant,
    platformDistribution: distributionOf(
      scope === 'hotspot' ? contents.map(content => content.platform) : products.map(product => product.platform),
    ),
    stageDistribution: STAGE_KEYS.map(stage => ({ stage, count: stageCounts.get(stage) ?? 0 })),
    newContent24h: contents.filter(content => within(content.collectedAt, now, 1)).length,
    avgPrice: priced.length
      ? Math.round((priced.reduce((sum, product) => sum + (product.price ?? 0), 0) / priced.length) * 100) / 100
      : 0,
    topProducts: [...products]
      .sort((left, right) => commercialScore(right, now) - commercialScore(left, now))
      .slice(0, 10),
  }
}

export function commercialScoreOf(product: InsightProduct, now = Date.now()): number {
  return commercialScore(product, now)
}
