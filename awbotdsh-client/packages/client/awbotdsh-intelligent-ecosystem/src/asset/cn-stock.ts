/**
 * A 股交易制度与板块推导（纯规则，无 IO；口径参考 akshare-stock 技能包的数据维度，
 * 实现为本仓库自写 TS，不引入 akshare/baostock 或任何外部 API Key）。
 */

export type Board = 'main' | 'gem' | 'star' | 'bse'

/** 按 6 位代码前缀判断板块：主板 / 创业板 / 科创板 / 北交所。 */
export function boardOf (code: string): Board | null {
  const digits = String(code ?? '').trim().replace(/^(sh|sz|bj)\.?/i, '')
  if (!/^\d{6}$/.test(digits)) return null
  const prefix = digits.slice(0, 3)
  if (prefix === '000' || prefix === '001' || prefix === '002' || prefix === '003' || prefix === '600' || prefix === '601' || prefix === '603' || prefix === '605') return 'main'
  if (prefix === '300' || prefix === '301') return 'gem'
  if (prefix === '688' || prefix === '689') return 'star'
  if (/^(4|8|92)/.test(prefix)) return 'bse'
  return 'main'
}

export const BOARD_LABELS: Record<Board, string> = {
  main: '主板',
  gem: '创业板',
  star: '科创板',
  bse: '北交所',
}

/** 涨跌停幅度：主板/北交所 10%（ST 另算，需名称后缀），创业板与科创板 20%。 */
export function priceLimitOf (code: string, name = ''): { board: Board; limit: number; st: boolean } | null {
  const board = boardOf(code)
  if (!board) return null
  const st = /^\*?ST/i.test(String(name).trim())
  if (board === 'gem' || board === 'star') return { board, limit: 0.2, st }
  if (board === 'bse') return { board, limit: 0.3, st }
  return { board, limit: st ? 0.05 : 0.1, st }
}

/** T+1：当日买入的股票次日才可卖出。返回可卖日期（下一个交易日为近似，按自然日说明）。 */
export function sellableDate (buyAt: string | Date): string {
  const at = buyAt instanceof Date ? buyAt : new Date(buyAt)
  if (Number.isNaN(at.getTime())) return ''
  const next = new Date(at.getTime() + 24 * 3600 * 1000)
  return next.toISOString().slice(0, 10)
}

/** 涨跌停价：按交易所四舍五入到分。 */
export function limitPrices (previousClose: number, code: string, name = ''): { upper: number; lower: number; limit: number } | null {
  const rule = priceLimitOf(code, name)
  if (!rule || !Number.isFinite(previousClose) || previousClose <= 0) return null
  const round = (value: number): number => Math.round(value * 100) / 100
  return { upper: round(previousClose * (1 + rule.limit)), lower: round(previousClose * (1 - rule.limit)), limit: rule.limit }
}
