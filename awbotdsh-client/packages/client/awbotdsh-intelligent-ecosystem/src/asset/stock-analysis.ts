import { priceSeriesMetrics, correlationMatrix, returnsFromPrices } from './math.ts'
import { boardOf, BOARD_LABELS, limitPrices, type Board } from './cn-stock.ts'

/**
 * A 股分析：K 线聚合、资金流向、财务指标与板块归并（纯函数，无 IO）。
 * 能力维度参考 akshare-stock 技能包，实现为本仓库自写 TS，不联网、不依赖外部库。
 */

export interface Bar {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume?: number
  amount?: number
}

export type Period = 'daily' | 'weekly' | 'monthly'

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function cleanBars (rows: readonly unknown[]): Bar[] {
  const bars: Bar[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const date = typeof item.date === 'string' ? item.date : ''
    const open = Number(item.open)
    const high = Number(item.high)
    const low = Number(item.low)
    const close = Number(item.close)
    if (!date || ![open, high, low, close].every(finite) || open <= 0 || high <= 0 || low <= 0 || close <= 0) continue
    bars.push({
      date,
      open,
      high,
      low,
      close,
      ...(item.volume === undefined ? {} : { volume: Number(item.volume) || 0 }),
      ...(item.amount === undefined ? {} : { amount: Number(item.amount) || 0 }),
    })
  }
  return bars.sort((left, right) => left.date.localeCompare(right.date))
}

/** 周/月 K 线由日线聚合：开=首日开，高=最高，低=最低，收=末日收，量额求和。 */
export function aggregateBars (rows: readonly unknown[], period: Period): Bar[] {
  const bars = cleanBars(rows)
  if (period === 'daily') return bars
  const groups = new Map<string, Bar>()
  for (const bar of bars) {
    const date = new Date(bar.date)
    if (Number.isNaN(date.getTime())) continue
    let key: string
    if (period === 'weekly') {
      // 统一按 UTC 计算周一，避免本地时区让同一交易周跨到不同分组。
      const day = (date.getUTCDay() + 6) % 7
      const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day))
      key = monday.toISOString().slice(0, 10)
    } else {
      key = bar.date.slice(0, 7)
    }
    const current = groups.get(key)
    if (!current) {
      groups.set(key, { ...bar })
    } else {
      current.high = Math.max(current.high, bar.high)
      current.low = Math.min(current.low, bar.low)
      current.close = bar.close
      if (bar.volume !== undefined) current.volume = (current.volume ?? 0) + bar.volume
      if (bar.amount !== undefined) current.amount = (current.amount ?? 0) + bar.amount
    }
  }
  return [...groups.values()]
}

export interface KlineSummary {
  count: number
  firstDate: string
  lastDate: string
  lastClose: number
  changePct: number
  maxHigh: number
  minLow: number
  volumeTotal: number
  metrics: ReturnType<typeof priceSeriesMetrics>
  limitUpDays: number
  limitDownDays: number
  board: Board | null
  boardLabel: string
}

/** 日线序列的摘要：区间涨跌、极值、量能、风险指标与涨跌停天数。 */
export function klineSummary (rows: readonly unknown[], code = '', name = ''): KlineSummary | null {
  const bars = cleanBars(rows)
  if (!bars.length) return null
  const first = bars[0]
  const last = bars[bars.length - 1]
  if (!first || !last) return null
  const board = boardOf(code)
  let limitUpDays = 0
  let limitDownDays = 0
  for (let index = 1; index < bars.length; index += 1) {
    const previous = bars[index - 1]
    const current = bars[index]
    if (!previous || !current) continue
    const limits = limitPrices(previous.close, code, name)
    if (!limits) continue
    // 涨跌停按收盘价触及上限/下限判定（四舍五入到分，留一分钱容差）。
    if (current.close >= limits.upper - 0.01) limitUpDays += 1
    if (current.close <= limits.lower + 0.01) limitDownDays += 1
  }
  const closes = bars.map(bar => bar.close)
  return {
    count: bars.length,
    firstDate: first.date,
    lastDate: last.date,
    lastClose: last.close,
    changePct: first.close > 0 ? (last.close / first.close - 1) * 100 : 0,
    // 用 reduce 求极值，避免大数组展开参数触发调用栈溢出。
    maxHigh: bars.reduce((high, bar) => Math.max(high, bar.high), bars[0]?.high ?? 0),
    minLow: bars.reduce((low, bar) => Math.min(low, bar.low), bars[0]?.low ?? 0),
    volumeTotal: bars.reduce((sum, bar) => sum + (bar.volume ?? 0), 0),
    metrics: priceSeriesMetrics(closes),
    limitUpDays,
    limitDownDays,
    board,
    boardLabel: board ? BOARD_LABELS[board] : '',
  }
}

export interface FundFlowRow {
  date: string
  main: number
  superLarge: number
  large: number
  medium: number
  small: number
}

/** 资金流向汇总：各档净额合计、主力占比与连续净流入天数。 */
export function fundFlowSummary (rows: readonly unknown[]): {
  days: number
  totals: { main: number; superLarge: number; large: number; medium: number; small: number }
  mainShare: number
  consecutiveInflow: number
  netInflowDays: number
} | null {
  const flows: FundFlowRow[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const date = typeof item.date === 'string' ? item.date : ''
    const values = [item.main, item.superLarge, item.large, item.medium, item.small].map(Number)
    if (!date || values.some(value => !Number.isFinite(value))) continue
    flows.push({ date, main: values[0] ?? 0, superLarge: values[1] ?? 0, large: values[2] ?? 0, medium: values[3] ?? 0, small: values[4] ?? 0 })
  }
  if (!flows.length) return null
  flows.sort((left, right) => right.date.localeCompare(left.date))
  const totals = flows.reduce((sum, row) => ({
    main: sum.main + row.main,
    superLarge: sum.superLarge + row.superLarge,
    large: sum.large + row.large,
    medium: sum.medium + row.medium,
    small: sum.small + row.small,
  }), { main: 0, superLarge: 0, large: 0, medium: 0, small: 0 })
  const absolute = Math.abs(totals.main) + Math.abs(totals.superLarge) + Math.abs(totals.large) + Math.abs(totals.medium) + Math.abs(totals.small)
  let consecutiveInflow = 0
  for (const row of flows) {
    if (row.main <= 0) break
    consecutiveInflow += 1
  }
  return {
    days: flows.length,
    totals,
    mainShare: absolute > 0 ? totals.main / absolute : 0,
    consecutiveInflow,
    netInflowDays: flows.filter(row => row.main > 0).length,
  }
}

export interface FinanceSnapshot {
  reportDate: string
  revenue: number | null
  netProfit: number | null
  grossMargin: number | null
  netMargin: number | null
  roe: number | null
  debtRatio: number | null
  eps: number | null
}

/**
 * 财务指标：输入是用户/通道提供的报表期数据（键值对象数组），按报告期排序后计算
 * 净利润率、毛利率、ROE、资产负债率与同比增速。缺的字段如实为 null，不补造。
 */
export function financeSummary (rows: readonly unknown[]): {
  periods: FinanceSnapshot[]
  latest: FinanceSnapshot | null
  revenueGrowth: number | null
  profitGrowth: number | null
} {
  const periods: FinanceSnapshot[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const reportDate = String(item.reportDate ?? item.date ?? '')
    if (!reportDate) continue
    const number = (key: string): number | null => {
      const parsed = Number(item[key])
      return item[key] === undefined || item[key] === null || item[key] === '' || !Number.isFinite(parsed) ? null : parsed
    }
    const revenue = number('revenue')
    const netProfit = number('netProfit')
    const equity = number('equity')
    const assets = number('assets')
    const liabilities = number('liabilities')
    periods.push({
      reportDate,
      revenue,
      netProfit,
      grossMargin: number('grossMargin'),
      netMargin: revenue !== null && revenue !== 0 && netProfit !== null ? netProfit / revenue : null,
      roe: equity !== null && equity !== 0 && netProfit !== null ? netProfit / equity : null,
      debtRatio: assets !== null && assets !== 0 && liabilities !== null ? liabilities / assets : null,
      eps: number('eps'),
    })
  }
  periods.sort((left, right) => left.reportDate.localeCompare(right.reportDate))
  const latest = periods[periods.length - 1] ?? null
  const previous = periods[periods.length - 2] ?? null
  const growth = (now: number | null | undefined, before: number | null | undefined): number | null =>
    now !== null && now !== undefined && before !== null && before !== undefined && before !== 0 ? (now / Math.abs(before) - 1) * 100 : null
  return {
    periods,
    latest,
    revenueGrowth: growth(latest?.revenue, previous?.revenue),
    profitGrowth: growth(latest?.netProfit, previous?.netProfit),
  }
}

/** 板块归并：按板块字段汇总个股涨跌幅、市值与成交额（加权）。 */
export function boardSummary (rows: readonly unknown[]): Array<{
  board: string
  count: number
  avgChangePct: number
  totalAmount: number
  totalMarketCap: number
}> {
  const groups = new Map<string, { count: number; changeSum: number; amount: number; marketCap: number }>()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const board = String(item.board ?? item.industry ?? item.concept ?? '未分类') || '未分类'
    const change = Number(item.changePct ?? item.change)
    const amount = Number(item.amount) || 0
    const marketCap = Number(item.marketCap) || 0
    const current = groups.get(board) ?? { count: 0, changeSum: 0, amount: 0, marketCap: 0 }
    current.count += 1
    if (Number.isFinite(change)) current.changeSum += change
    current.amount += amount
    current.marketCap += marketCap
    groups.set(board, current)
  }
  return [...groups.entries()]
    .map(([board, value]) => ({
      board,
      count: value.count,
      avgChangePct: value.count > 0 ? value.changeSum / value.count : 0,
      totalAmount: value.amount,
      totalMarketCap: value.marketCap,
    }))
    .sort((left, right) => right.avgChangePct - left.avgChangePct)
}

/** 多标的收益相关性：按代码给收益序列，返回代码列表与相关矩阵。 */
export function stockCorrelation (series: Record<string, readonly unknown[]>): { codes: string[]; matrix: number[][] } {
  const codes = Object.keys(series).sort()
  const returns = codes.map(code => returnsFromPrices((series[code] ?? []).map(Number).filter(finite)))
  return { codes, matrix: correlationMatrix(returns) }
}
