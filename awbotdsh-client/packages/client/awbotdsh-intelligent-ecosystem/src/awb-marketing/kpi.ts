/**
 * 营销全链路指标（纯函数）：CAC / ROI / ROAS / CVR / 客单价 / 复购率 / 留存率与分维拆解。
 * 口径借鉴 data-analysis-plus 技能包的「全链路 ROI 分析」，实现为本仓库自写 TS；
 * 输入是用户或后台提供的经营数据，不采集任何外部平台。
 */

export interface FunnelInput {
  /** 花费（广告 + 渠道成本）。 */
  spend: number
  /** 曝光 / 触达。 */
  impressions?: number
  /** 点击。 */
  clicks?: number
  /** 成交订单数。 */
  orders?: number
  /** 成交金额（GMV）。 */
  revenue: number
  /** 新增客户数。 */
  newCustomers?: number
  /** 毛利（可选；缺省时用 revenue 计算 ROI）。 */
  grossProfit?: number
  /** 复购订单数。 */
  repeatOrders?: number
  /** 期初客户数与期末留存客户数（算留存率）。 */
  cohortStart?: number
  cohortRetained?: number
}

export interface FunnelMetrics {
  cac: number | null
  cvr: number | null
  ctr: number | null
  aov: number | null
  roas: number | null
  roi: number | null
  repeatRate: number | null
  retention: number | null
  arpu: number | null
  notes: string[]
}

const ratio = (numerator: number | undefined, denominator: number | undefined): number | null =>
  numerator !== undefined && denominator !== undefined && denominator > 0 ? numerator / denominator : null

/**
 * 计算漏斗指标：分母缺失或为 0 的比率如实返回 null，不补造；
 * 花费为 0 时 CAC/ROI 无意义，也给 null 并提示。
 */
export function funnelMetrics (input: FunnelInput): FunnelMetrics {
  const notes: string[] = []
  const spend = Number.isFinite(input.spend) ? input.spend : 0
  const revenue = Number.isFinite(input.revenue) ? input.revenue : 0
  if (spend <= 0) notes.push('花费为 0：CAC 与 ROI 无意义。')
  if (!Number.isFinite(input.revenue)) notes.push('缺少成交金额，ROAS/ROI 无法计算。')
  const profit = input.grossProfit ?? revenue
  return {
    cac: spend > 0 ? ratio(spend, input.newCustomers) : null,
    cvr: ratio(input.orders, input.clicks),
    ctr: ratio(input.clicks, input.impressions),
    aov: ratio(revenue, input.orders),
    roas: spend > 0 ? ratio(revenue, spend) : null,
    roi: spend > 0 ? ratio(profit - spend, spend) : null,
    repeatRate: ratio(input.repeatOrders, input.orders),
    retention: ratio(input.cohortRetained, input.cohortStart),
    arpu: ratio(revenue, input.newCustomers),
    notes,
  };
}

/**
 * 分维 ROI 拆解：按维度（区域/平台/内容类型/广告形式）逐组计算花费、收入、ROI 与贡献占比，
 * 并按 ROI 从高到低排序，便于找出该加投和该砍掉的部分。
 */
export function roiBreakdown (rows: ReadonlyArray<{ dimension: string; spend: number; revenue: number; grossProfit?: number }>): Array<{
  dimension: string
  spend: number
  revenue: number
  roi: number | null
  revenueShare: number
  spendShare: number
}> {
  const totalRevenue = rows.reduce((sum, row) => sum + (Number.isFinite(row.revenue) ? row.revenue : 0), 0)
  const totalSpend = rows.reduce((sum, row) => sum + (Number.isFinite(row.spend) ? row.spend : 0), 0)
  return rows
    .map((row) => {
      const profit = row.grossProfit ?? row.revenue
      return {
        dimension: row.dimension,
        spend: row.spend,
        revenue: row.revenue,
        roi: row.spend > 0 ? (profit - row.spend) / row.spend : null,
        revenueShare: totalRevenue > 0 ? row.revenue / totalRevenue : 0,
        spendShare: totalSpend > 0 ? row.spend / totalSpend : 0,
      }
    })
    .sort((left, right) => (right.roi ?? -Infinity) - (left.roi ?? -Infinity))
}

/**
 * 舆情阈值预警：对每条带情感分的文本按时间窗口汇总，
 * 负面占比超阈值时给出预警；没有阈值时只给统计。
 */
export function sentimentAlert (
  items: ReadonlyArray<{ text: string; score: number; at?: string }>,
  options: { negativeThreshold?: number; minSamples?: number } = {},
): {
  count: number
  positive: number
  neutral: number
  negative: number
  negativeShare: number
  triggered: boolean
  note: string
} {
  const count = items.length
  const positive = items.filter(item => item.score > 0.2).length
  const negative = items.filter(item => item.score < -0.2).length
  const neutral = count - positive - negative
  const negativeShare = count > 0 ? negative / count : 0
  const threshold = options.negativeThreshold ?? 0.4
  const minSamples = options.minSamples ?? 10
  const triggered = count >= minSamples && negativeShare >= threshold
  return {
    count,
    positive,
    neutral,
    negative,
    negativeShare: Math.round(negativeShare * 1000) / 1000,
    triggered,
    note: count < minSamples
      ? `样本不足 ${minSamples} 条，只给统计不做预警。`
      : triggered
        ? `负面占比 ${(negativeShare * 100).toFixed(1)}% 超过阈值 ${(threshold * 100).toFixed(0)}%，需要人工核查。`
        : '负面占比在阈值内。',
  }
}
