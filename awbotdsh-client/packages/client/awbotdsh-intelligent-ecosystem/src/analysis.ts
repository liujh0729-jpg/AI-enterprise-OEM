import {
  PRICE_BANDS,
  SCORE_DEFAULTS,
  platformLabel,
} from './constants.ts'
import { STAGE_KEYS } from './contracts.generated.ts'
import type {
  InsightAnalysis,
  InsightAttributeDimension,
  InsightAttributeMetric,
  InsightCategoryMetric,
  InsightColorMetric,
  InsightCompetitorMetric,
  InsightContent,
  InsightCrossTab,
  InsightDatabase,
  InsightElementMetric,
  InsightHotspot,
  InsightHotspotMember,
  InsightHotWord,
  InsightPriceBand,
  InsightPriceTrendPoint,
  InsightProduct,
  InsightQuadrantPoint,
  InsightRankingItem,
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

// ---------------- 知衣式趋势升级：品类结构 / 属性分析 / 交叉分析 / 价格趋势 / 热词 / 竞店对比 / 爆款榜 ----------------
// 全部基于用户自己采集或导入的商品行做统计：缺失字段跳过该维度，不补造数字。

/** 属性分析维度（与 InsightAttributeDimension 一一对应）。 */
export const ATTRIBUTE_DIMENSIONS: ReadonlyArray<{ key: InsightAttributeDimension; label: string }> = [
  { key: 'brand', label: '品牌' },
  { key: 'style', label: '风格' },
  { key: 'fabric', label: '面料' },
  { key: 'silhouette', label: '廓形' },
  { key: 'pattern', label: '图案' },
  { key: 'craft', label: '工艺' },
  { key: 'length', label: '衣长' },
]

export function categoryOf(product: InsightProduct): string {
  const value = (product.category ?? '').trim()
  return value || '未分类'
}

function shopOf(product: InsightProduct): string {
  const shop = product.shop.trim()
  if (shop) return shop
  const brand = (product.brand ?? '').trim()
  return brand || '未知店铺'
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function avgPriceOf(products: InsightProduct[]): number {
  const priced = products.filter(product => product.price !== null)
  return priced.length ? round2(priced.reduce((sum, product) => sum + (product.price ?? 0), 0) / priced.length) : 0
}

function avgSalesOf(products: InsightProduct[]): number {
  const withSales = products.filter(product => product.sales !== null)
  return withSales.length ? round1(withSales.reduce((sum, product) => sum + (product.sales ?? 0), 0) / withSales.length) : 0
}

function freshRatioOf(products: InsightProduct[], now: number): number {
  if (!products.length) return 0
  const fresh = products.filter((product) => {
    const time = timeOf(product.listedAt) || timeOf(product.collectedAt)
    return time > 0 && now - time <= 30 * DAY
  }).length
  return fresh / products.length
}

/** 品类结构：每个品类的款数、占比、均价、平均销量与热度分。 */
export function analyzeCategories(products: InsightProduct[], now = Date.now()): InsightCategoryMetric[] {
  const groups = new Map<string, InsightProduct[]>()
  for (const product of products) {
    const key = categoryOf(product)
    const bucket = groups.get(key)
    if (bucket) bucket.push(product)
    else groups.set(key, [product])
  }
  const total = products.length || 1
  return [...groups.entries()]
    .map(([category, members]) => {
      const share = round1((members.length / total) * 100)
      const avgSales = avgSalesOf(members)
      const newRatio = freshRatioOf(members, now)
      const hotScore = round1(Math.min(1, Math.log10(avgSales + 1) / 4) * 45 + (share / 100) * 25 + newRatio * 30)
      return { category, count: members.length, share, avgPrice: avgPriceOf(members), avgSales, hotScore }
    })
    .sort((left, right) => right.count - left.count || right.hotScore - left.hotScore || left.category.localeCompare(right.category))
}

/** 属性分布：品牌 / 风格 / 面料 / 廓形 / 图案 / 工艺 / 衣长逐维统计，缺失的维度跳过。 */
export function analyzeAttributes(products: InsightProduct[]): InsightAttributeMetric[] {
  const rows: InsightAttributeMetric[] = []
  for (const dimension of ATTRIBUTE_DIMENSIONS) {
    const key = dimension.key
    const groups = new Map<string, InsightProduct[]>()
    for (const product of products) {
      const raw = product[key]
      const value = typeof raw === 'string' ? raw.trim() : ''
      if (!value) continue
      const bucket = groups.get(value)
      if (bucket) bucket.push(product)
      else groups.set(value, [product])
    }
    if (!groups.size) continue
    const total = [...groups.values()].reduce((sum, members) => sum + members.length, 0) || 1
    const dimensionRows = [...groups.entries()]
      .map(([value, members]) => ({
        dimension: key,
        value,
        count: members.length,
        share: round1((members.length / total) * 100),
        avgPrice: avgPriceOf(members),
        avgSales: avgSalesOf(members),
      }))
      .sort((left, right) => right.count - left.count || left.value.localeCompare(right.value))
    rows.push(...dimensionRows)
  }
  return rows
}

function buildCrossTab(
  id: string,
  title: string,
  rowLabel: string,
  colLabel: string,
  products: InsightProduct[],
  rowOf: (product: InsightProduct) => string,
  colOf: (product: InsightProduct) => string,
  maxRows = 8,
  maxCols = 8,
): InsightCrossTab | null {
  const pairs = products.map(product => ({ row: rowOf(product), col: colOf(product), product }))
  const rowCounts = new Map<string, number>()
  const colCounts = new Map<string, number>()
  for (const pair of pairs) {
    rowCounts.set(pair.row, (rowCounts.get(pair.row) ?? 0) + 1)
    colCounts.set(pair.col, (colCounts.get(pair.col) ?? 0) + 1)
  }
  const rows = [...rowCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, maxRows).map(([value]) => value)
  const cols = [...colCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, maxCols).map(([value]) => value)
  if (!rows.length || !cols.length) return null
  const cells = rows.flatMap(row => cols.map((col) => {
    const members = pairs.filter(pair => pair.row === row && pair.col === col).map(pair => pair.product)
    if (!members.length) return null
    return { row, col, count: members.length, avgPrice: avgPriceOf(members), avgSales: avgSalesOf(members) }
  })).filter((cell): cell is { row: string; col: string; count: number; avgPrice: number; avgSales: number } => cell !== null)
  return { id, title, rowLabel, colLabel, rows, cols, cells }
}

/** 交叉分析：品类 × 色彩、品类 × 价格带、品牌 × 价格带（品牌为空时跳过）。 */
export function analyzeCrossTabs(products: InsightProduct[]): InsightCrossTab[] {
  const tabs: InsightCrossTab[] = []
  const colorOf = (product: InsightProduct): string => {
    const first = product.colors.map(item => item.trim()).find(Boolean)
    return first || '未知色'
  }
  const bandOf = (product: InsightProduct): string => priceBandOf(product.price)
  const byColor = buildCrossTab('category-color', '品类 × 色彩', '品类', '色彩', products, categoryOf, colorOf)
  if (byColor) tabs.push(byColor)
  const byBand = buildCrossTab('category-price', '品类 × 价格带', '品类', '价格带', products, categoryOf, bandOf)
  if (byBand) tabs.push(byBand)
  const brands = products.filter(product => (product.brand ?? '').trim())
  if (brands.length) {
    const byBrand = buildCrossTab('brand-price', '品牌 × 价格带', '品牌', '价格带', brands, product => (product.brand ?? '').trim(), bandOf)
    if (byBrand) tabs.push(byBrand)
  }
  return tabs
}

/** 价格趋势：按上架月份（缺则采集月份）聚合平均价格、平均销量与款数。 */
export function analyzePriceTrend(products: InsightProduct[]): InsightPriceTrendPoint[] {
  const groups = new Map<string, InsightProduct[]>()
  for (const product of products) {
    const time = timeOf(product.listedAt) || timeOf(product.collectedAt)
    if (!time) continue
    const period = new Date(time).toISOString().slice(0, 7)
    const bucket = groups.get(period)
    if (bucket) bucket.push(product)
    else groups.set(period, [product])
  }
  return [...groups.entries()]
    .map(([period, members]) => ({ period, count: members.length, avgPrice: avgPriceOf(members), avgSales: avgSalesOf(members) }))
    .sort((left, right) => left.period.localeCompare(right.period))
}

const HOT_WORD_STOPWORDS = new Set([
  '新款', '上衣', '女装', '男装', '包邮', '现货', '百搭', '时尚', '潮流', '爆款', '热卖', '正品',
  '官方', '旗舰店', '品牌', '春季', '夏季', '秋季', '冬季', '春秋', '四季', '中国', '其他', '全部', '未知',
])

/**
 * 标题热词候选：中文连续串取 2–4 字 n-gram，英文/数字取长度 ≥3 的单词，外加元素标签。
 * 不引入分词依赖；后续按出现款数剪枝（同频的子串只保留更长的词）。
 */
function hotWordCandidates(title: string, elementTags: string[]): string[] {
  const tokens = new Set<string>()
  for (const tag of elementTags) {
    const clean = tag.trim()
    if (clean) tokens.add(clean)
  }
  for (const match of title.matchAll(/[A-Za-z][A-Za-z0-9-]{2,}/g)) {
    tokens.add(match[0].toLowerCase())
  }
  for (const run of title.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    const chars = run.split('')
    for (let len = 2; len <= 4; len += 1) {
      for (let start = 0; start + len <= chars.length; start += 1) {
        tokens.add(chars.slice(start, start + len).join(''))
      }
    }
  }
  return [...tokens]
}

/** 标题热词：忽略纯数字与停用词，统计出现商品数、平均销量与热度分。 */
export function analyzeHotWords(products: InsightProduct[]): InsightHotWord[] {
  const map = new Map<string, { count: number; sales: number[] }>()
  for (const product of products) {
    const words = new Set(hotWordCandidates(product.title, product.elementTags))
    for (const word of words) {
      if (HOT_WORD_STOPWORDS.has(word) || /^\d+$/.test(word)) continue
      const entry = map.get(word)
      if (entry) {
        entry.count += 1
        entry.sales.push(product.sales ?? 0)
      } else {
        map.set(word, { count: 1, sales: [product.sales ?? 0] })
      }
    }
  }
  const all = [...map.entries()].map(([word, entry]) => {
    const avgSales = round1(entry.sales.reduce((sum, value) => sum + value, 0) / entry.sales.length)
    const hotScore = round1(entry.count * (1 + Math.log10(avgSales + 1)))
    return { word, count: entry.count, avgSales, hotScore }
  })
  // 有重复出现的词时只保留至少出现 2 次的（避免长尾 n-gram 噪声）；全部只出现 1 次时全保留。
  const minCount = all.some(entry => entry.count >= 2) ? 2 : 1
  const kept: InsightHotWord[] = []
  for (const entry of all.filter(item => item.count >= minCount).sort((left, right) =>
    right.count - left.count
    || right.word.length - left.word.length
    || right.hotScore - left.hotScore
    || left.word.localeCompare(right.word))) {
    // 同频的子串只保留更长的词：有了「连衣裙」就不再保留「连衣」「衣裙」。
    if (kept.some(word => word.count === entry.count && word.word.includes(entry.word))) continue
    kept.push(entry)
  }
  return kept
    .sort((left, right) =>
      right.count - left.count
      || right.hotScore - left.hotScore
      || right.word.length - left.word.length
      || left.word.localeCompare(right.word))
    .slice(0, 30)
}

/** 店铺 / 品牌对比：款数、均价、总销量、平均评价、上新占比与热分。 */
export function analyzeCompetitors(products: InsightProduct[], now = Date.now()): InsightCompetitorMetric[] {
  const groups = new Map<string, InsightProduct[]>()
  for (const product of products) {
    const key = shopOf(product)
    const bucket = groups.get(key)
    if (bucket) bucket.push(product)
    else groups.set(key, [product])
  }
  const total = products.length || 1
  return [...groups.entries()]
    .map(([shop, members]) => {
      const totalSales = members.reduce((sum, product) => sum + (product.sales ?? 0), 0)
      const avgReviews = round1(members.reduce((sum, product) => sum + (product.reviews ?? 0), 0) / members.length)
      const newRatio = round1(freshRatioOf(members, now) * 100)
      const hotScore = round1(
        Math.min(1, Math.log10(totalSales + 1) / 6) * 50
        + (newRatio / 100) * 30
        + Math.min(1, members.length / total) * 100 * 0.2,
      )
      return { shop, count: members.length, avgPrice: avgPriceOf(members), totalSales, avgReviews, newRatio, hotScore }
    })
    .sort((left, right) => right.hotScore - left.hotScore || right.totalSales - left.totalSales || left.shop.localeCompare(right.shop))
    .slice(0, 20)
}

/** 爆款榜：按商业热度分（销量、评价、上新）降序。 */
export function analyzeRankings(products: InsightProduct[], now = Date.now()): InsightRankingItem[] {
  return [...products]
    .map(product => ({
      id: product.id,
      title: product.title,
      shop: shopOf(product),
      url: product.url,
      price: product.price,
      sales: product.sales,
      reviews: product.reviews,
      hotScore: round1(commercialScore(product, now)),
      listedAt: product.listedAt,
    }))
    .sort((left, right) => right.hotScore - left.hotScore || right.id - left.id)
    .slice(0, 20)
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
  const categories = scope === 'trend' ? analyzeCategories(products, now) : []
  const attributes = scope === 'trend' ? analyzeAttributes(products) : []
  const crossTabs = scope === 'trend' ? analyzeCrossTabs(products) : []
  const priceTrend = scope === 'trend' ? analyzePriceTrend(products) : []
  const hotWords = scope === 'trend' ? analyzeHotWords(products) : []
  const competitors = scope === 'trend' ? analyzeCompetitors(products, now) : []
  const rankings = scope === 'trend' ? analyzeRankings(products, now) : []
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
    categories,
    attributes,
    crossTabs,
    priceTrend,
    hotWords,
    competitors,
    rankings,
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
