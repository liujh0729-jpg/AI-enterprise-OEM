/**
 * 电商比价与店铺评估（纯函数）：多平台报价按「价格 / 成本 / 信誉 / 服务」加权评分并排序。
 * 口径借鉴 ecommerce-price-comparison 技能包，实现为本仓库自写 TS；
 * 报价由我们的采集、共享层或用户导入提供，不直接抓取任何电商平台。
 */

export interface OfferInput {
  platform: string
  title?: string
  price: number
  shipping?: number
  tax?: number
  otherCost?: number
  /** 店铺评分（0-5）。 */
  shopRating?: number
  /** 商品好评率（0-1）。 */
  positiveRate?: number
  reviewCount?: number
  /** 店铺类型：官方旗舰 / 品牌专卖 / 普通。 */
  shopType?: 'official' | 'brand' | 'normal'
  /** 发货/售后/客服评分（0-5），可缺省。 */
  deliveryScore?: number
  afterSaleScore?: number
  serviceScore?: number
}

export interface OfferScore extends OfferInput {
  totalCost: number
  priceScore: number
  costScore: number
  reputationScore: number
  serviceScore: number
  total: number
  grade: '强烈推荐' | '推荐' | '一般' | '不推荐'
  warnings: string[]
}

export interface CompareOptions {
  priceWeight?: number
  costWeight?: number
  reputationWeight?: number
  serviceWeight?: number
  minRating?: number
  minReviewCount?: number
}

const SHOP_TYPE_FACTOR = { official: 1, brand: 0.8, normal: 0.6 } as const

const clamp100 = (value: number): number => Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0))

/**
 * 多平台比价：价格得分以最低总价为基准；信誉 = 店铺评分×20 + 好评率×30 + 店铺类型×50；
 * 服务 = 三项评分（各 0-5 转 0-100）按 40/40/20 加权。低评分/低评价数只给提示，不过滤。
 */
export function compareOffers (offers: readonly OfferInput[], options: CompareOptions = {}): {
  rows: OfferScore[]
  best: OfferScore | null
  savings: number
  notes: string[]
} {
  const valid = offers.filter(offer => Number.isFinite(offer.price) && offer.price > 0)
  if (!valid.length) return { rows: [], best: null, savings: 0, notes: ['没有有效报价：请至少提供一条价格为正的报价。'] }
  const totals = valid.map(offer => offer.price + (offer.shipping ?? 0) + (offer.tax ?? 0) + (offer.otherCost ?? 0))
  // 用 reduce 求极值，避免大数组展开参数触发调用栈溢出。
  const minTotal = totals.reduce((low, value) => Math.min(low, value), totals[0] ?? 0)
  const weights = {
    price: options.priceWeight ?? 0.4,
    cost: options.costWeight ?? 0.2,
    reputation: options.reputationWeight ?? 0.25,
    service: options.serviceWeight ?? 0.15,
  }
  const weightSum = weights.price + weights.cost + weights.reputation + weights.service || 1
  const rows: OfferScore[] = valid.map((offer, index) => {
    const totalCost = totals[index] ?? offer.price
    const priceScore = clamp100(100 * (minTotal / totalCost))
    const extra = totalCost - offer.price
    const costScore = clamp100(100 * (1 - extra / Math.max(0.01, offer.price)))
    const shopFactor = SHOP_TYPE_FACTOR[offer.shopType ?? 'normal']
    const reputationScore = clamp100((offer.shopRating ?? 0) * 20 + (offer.positiveRate ?? 0) * 30 + shopFactor * 50)
    const to100 = (value: number | undefined): number => (Number.isFinite(value) ? clamp100(((value as number) / 5) * 100) : 50)
    const serviceScore = clamp100(to100(offer.deliveryScore) * 0.4 + to100(offer.afterSaleScore) * 0.4 + to100(offer.serviceScore) * 0.2)
    const total = (priceScore * weights.price + costScore * weights.cost + reputationScore * weights.reputation + serviceScore * weights.service) / weightSum
    const warnings: string[] = []
    if (offer.price < minTotal * 0.5) warnings.push('价格明显偏低：请核对是否二手、翻新或需拼团等隐藏条件。')
    if ((offer.reviewCount ?? 0) < (options.minReviewCount ?? 100)) warnings.push('评价数偏少：结论可信度有限。')
    if ((offer.shopRating ?? 0) < (options.minRating ?? 4)) warnings.push('店铺评分低于常见门槛。')
    return {
      ...offer,
      totalCost,
      priceScore: Math.round(priceScore),
      costScore: Math.round(costScore),
      reputationScore: Math.round(reputationScore),
      serviceScore: Math.round(serviceScore),
      total: Math.round(total),
      grade: (total >= 85 ? '强烈推荐' : total >= 70 ? '推荐' : total >= 60 ? '一般' : '不推荐') as OfferScore['grade'],
      warnings,
    }
  }).sort((left, right) => right.total - left.total || left.totalCost - right.totalCost)
  const best = rows[0] ?? null
  const maxTotal = totals.reduce((high, value) => Math.max(high, value), totals[0] ?? 0)
  const notes: string[] = []
  if (rows.some(row => row.warnings.length)) notes.push('部分报价有风险提示，见各行 warnings。')
  return { rows, best, savings: Math.round((maxTotal - minTotal) * 100) / 100, notes }
}

/** 价格趋势：按最近的涨跌幅给出方向，窗口不足时如实说明。 */
export function priceTrend (prices: readonly number[]): { trend: '上涨' | '下跌' | '平稳' | '数据不足'; changePct: number; note: string } {
  const values = prices.filter(value => Number.isFinite(value) && value > 0)
  if (values.length < 2) return { trend: '数据不足', changePct: 0, note: '需要至少两期价格。' }
  const latest = values[values.length - 1] ?? 0
  const previous = values[values.length - 2] ?? latest
  const change = ((latest - previous) / previous) * 100
  if (change < -5) return { trend: '下跌', changePct: Math.round(change * 10) / 10, note: '价格下降，适合关注。' }
  if (change > 5) return { trend: '上涨', changePct: Math.round(change * 10) / 10, note: '价格上涨，建议观望。' }
  return { trend: '平稳', changePct: Math.round(change * 10) / 10, note: '价格稳定。' }
}
