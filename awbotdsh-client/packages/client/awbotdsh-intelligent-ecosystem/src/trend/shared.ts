/**
 * 时尚趋势分析 AI 研判的纯函数：从已采商品聚合品牌/对比指标，解析模型输出。
 * 不访问网络、不调模型，便于单独测试。
 */
import type { InsightProduct } from '../types.ts'
import type { TrendBrandProductRow, TrendSharedMetrics } from './types.ts'

export function textOf(value: unknown, max = 12000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function timeOf(value: string | undefined): number {
  const parsed = Date.parse(value ?? '')
  return Number.isFinite(parsed) ? parsed : 0
}

function isFresh(listedAt: string | undefined, now: number, days = 30): boolean {
  const time = timeOf(listedAt)
  return time > 0 && time >= now - days * 86_400_000
}

const daysInMonth = (at: number): number => new Date(at).getUTCDate()

/** 商品落在的统计月份：优先 listedAt，否则 collectedAt；无效时间返回空串。 */
export function periodOf(item: Pick<InsightProduct, 'listedAt' | 'collectedAt'>): string {
  const time = timeOf(item.listedAt) || timeOf(item.collectedAt)
  return time > 0 ? new Date(time).toISOString().slice(0, 7) : ''
}

/** 归一化颜色值：hex 原样，常见中文颜色名映射为 hex，其余丢弃。 */
const COLOR_NAMES: Record<string, string> = {
  黑色: '#000000', 黑: '#000000', 白色: '#ffffff', 白: '#ffffff', 红色: '#ff0000', 红: '#ff0000',
  粉色: '#ffc0cb', 粉: '#ffc0cb', 蓝色: '#0000ff', 蓝: '#0000ff', 绿色: '#008000', 绿: '#008000',
  黄色: '#ffff00', 黄: '#ffff00', 米色: '#f5f5dc', 米白: '#f5f5dc', 卡其: '#c3b091', 卡其色: '#c3b091',
  灰色: '#808080', 灰: '#808080', 紫色: '#800080', 紫: '#800080', 棕色: '#a52a2a', 棕: '#a52a2a',
  橙色: '#ffa500', 橙: '#ffa500', 藏青: '#000080', 藏青色: '#000080', 杏色: '#fbceb1', 驼色: '#c19a6b',
}

export function normalizeColor(value: string): string {
  const clean = (value || '').trim().toLowerCase()
  if (!clean) return ''
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(clean)) {
    if (clean.length !== 4) return clean
    const [r, g, b] = clean.slice(1)
    return `#${r ?? ''}${r ?? ''}${g ?? ''}${g ?? ''}${b ?? ''}${b ?? ''}`
  }
  if (/^#[0-9a-f]{8}$/.test(clean)) return clean.slice(0, 7)
  return COLOR_NAMES[clean] || ''
}

/** 按店铺或品牌筛选已采商品。 */
export function filterProducts(products: readonly InsightProduct[], shop: string, brand: string): InsightProduct[] {
  const shopKey = shop.trim().toLowerCase()
  const brandKey = brand.trim().toLowerCase()
  return products.filter((product) => {
    if (shopKey && (product.shop || '').trim().toLowerCase() === shopKey) return true
    if (brandKey && (product.brand || '').trim().toLowerCase() === brandKey) return true
    if (!shopKey && !brandKey) return false
    return false
  })
}

/** 品牌/店铺聚合：款数、均价、总销量、上新占比与热销 Top。 */
export function brandAggregate(products: readonly InsightProduct[], now: number): {
  products: number
  avgPrice: number
  totalSales: number
  newRatio: number
  topProducts: TrendBrandProductRow[]
} {
  const prices = products.map(item => item.price).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const avgPrice = prices.length ? round2(prices.reduce((sum, value) => sum + value, 0) / prices.length) : 0
  const totalSales = products.reduce((sum, item) => sum + (typeof item.sales === 'number' && Number.isFinite(item.sales) ? item.sales : 0), 0)
  const fresh = products.filter(item => isFresh(item.listedAt, now)).length
  const newRatio = products.length ? Math.round((fresh / products.length) * 1000) / 10 : 0
  const topProducts = [...products]
    .sort((left, right) =>
      (right.sales ?? 0) - (left.sales ?? 0)
      || (right.reviews ?? 0) - (left.reviews ?? 0)
      || right.id - left.id)
    .slice(0, 5)
    .map(item => ({
      id: item.id,
      title: item.title,
      price: item.price ?? null,
      sales: item.sales ?? null,
      reviews: item.reviews ?? null,
      listedAt: item.listedAt || '',
      url: item.url || '',
      imageUrl: item.imageUrl || '',
    }))
  return { products: products.length, avgPrice, totalSales, newRatio, topProducts }
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set([...values].map(value => value.trim()).filter(Boolean))]
}

/** 已采商品的色彩 / 单品 / 廓形集合（去重、保序）。 */
export function metricsOfProducts(products: readonly InsightProduct[]): TrendSharedMetrics {
  return {
    colors: uniqueSorted(products.flatMap((item) => {
      const colors = Array.isArray(item.colors) ? item.colors : []
      return colors.map(normalizeColor).filter(Boolean)
    })),
    items: uniqueSorted(products.map(item => item.category || '')),
    silhouettes: uniqueSorted(products.map(item => item.silhouette || '')),
  }
}

function shiftMonth(period: string, delta: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match) return period
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + delta, 1))
  return date.toISOString().slice(0, 7)
}

/** 趋势同比增长：prev/current 分别取最新两期的销量与款数；无上期时增长率为 0。 */
export function growthOf(current: number, previous: number): number {
  if (previous <= 0) return 0
  return round2((current - previous) / previous)
}

export { daysInMonth, shiftMonth, uniqueSorted, isFresh, round2, timeOf }
