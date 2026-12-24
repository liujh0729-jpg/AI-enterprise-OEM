import type { Bar } from './stock-analysis.ts'

/**
 * 补充技术指标（纯函数）：KDJ、BOLL、ATR、OBV、ADX、CCI、Williams %R、ROC。
 * 与 math.ts 的 SMA/EMA/RSI/MACD 互补，输入为 OHLC(V) 日线序列。
 */

const last = <T>(series: T[]): T | null => series.length ? series[series.length - 1] ?? null : null
// 用 reduce 求极值，避免数组展开参数触发调用栈溢出。
const maxOf = (values: readonly number[]): number => values.reduce((high, value) => Math.max(high, value), values[0] ?? 0)
const minOf = (values: readonly number[]): number => values.reduce((low, value) => Math.min(low, value), values[0] ?? 0)

function sma (values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = values.map(() => null)
  let sum = 0
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index] ?? 0
    sum += value
    if (index >= period) sum -= values[index - period] ?? 0
    if (index >= period - 1) out[index] = sum / period
  }
  return out
}

export interface ExtraIndicators {
  kdj: { k: number | null; d: number | null; j: number | null }
  boll: { middle: number | null; upper: number | null; lower: number | null }
  atr14: number | null
  obv: number | null
  adx14: number | null
  cci14: number | null
  williamsR14: number | null
  roc12: number | null
}

export function extraIndicators (bars: readonly Bar[]): ExtraIndicators | null {
  const rows = bars.filter(bar => [bar.high, bar.low, bar.close].every(value => Number.isFinite(value)))
  if (!rows.length) return null
  const close = rows.map(bar => bar.close)
  const high = rows.map(bar => bar.high)
  const low = rows.map(bar => bar.low)
  const volume = rows.map(bar => bar.volume ?? 0)

  // KDJ：RSV 的 9 日窗口，K/D 用 2/3 旧值平滑。
  let k = 50
  let d = 50
  const rsv: number[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const start = Math.max(0, index - 8)
    const highest = maxOf(high.slice(start, index + 1))
    const lowest = minOf(low.slice(start, index + 1))
    const value = highest === lowest ? 50 : ((close[index] ?? 0) - lowest) / (highest - lowest) * 100
    rsv.push(value)
    k = (2 / 3) * k + (1 / 3) * value
    d = (2 / 3) * d + (1 / 3) * k
  }
  const lastK = rows.length >= 9 ? k : null
  const lastD = rows.length >= 9 ? d : null
  const lastJ = lastK !== null && lastD !== null ? 3 * lastK - 2 * lastD : null

  // BOLL：20 日均线 ± 2 倍标准差。
  const ma20 = sma(close, 20)
  const middle = last(ma20)
  let upper: number | null = null
  let lower: number | null = null
  if (middle !== null && rows.length >= 20) {
    const window = close.slice(-20)
    const variance = window.reduce((sum, value) => sum + (value - middle) ** 2, 0) / window.length
    const deviation = Math.sqrt(variance) * 2
    upper = middle + deviation
    lower = middle - deviation
  }

  // ATR14 与 ADX14：真实波幅的 Wilder 平滑。
  const trueRanges: number[] = []
  const plusDm: number[] = []
  const minusDm: number[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const bar = rows[index]
    const previous = rows[index - 1]
    if (!bar) continue
    if (!previous) { trueRanges.push(bar.high - bar.low); plusDm.push(0); minusDm.push(0); continue }
    trueRanges.push(Math.max(bar.high - bar.low, Math.abs(bar.high - previous.close), Math.abs(bar.low - previous.close)))
    const up = bar.high - previous.high
    const down = previous.low - bar.low
    plusDm.push(up > down && up > 0 ? up : 0)
    minusDm.push(down > up && down > 0 ? down : 0)
  }
  const wilder = (values: number[], period: number): Array<number | null> => {
    const out: Array<number | null> = values.map(() => null)
    let sum = 0
    values.forEach((value, index) => {
      if (index < period) { sum += value; if (index === period - 1) out[index] = sum }
      else {
        sum = (sum ?? 0) - (sum ?? 0) / period + value
        out[index] = sum
      }
    })
    return out
  }
  const period = 14
  const tr = wilder(trueRanges, period)
  const plus = wilder(plusDm, period)
  const minus = wilder(minusDm, period)
  const trLast = last(tr.filter((value): value is number => value !== null))
  const atr14 = trLast !== null && rows.length >= period ? trLast / period : null
  let adx14: number | null = null
  if (rows.length >= period * 2) {
    const dx: number[] = []
    for (let index = period - 1; index < rows.length; index += 1) {
      const p = plus[index]
      const m = minus[index]
      const trv = tr[index]
      if (typeof p !== 'number' || typeof m !== 'number' || typeof trv !== 'number' || trv === 0) continue
      const pdi = (p / trv) * 100
      const mdi = (m / trv) * 100
      const sum = pdi + mdi
      dx.push(sum === 0 ? 0 : Math.abs(pdi - mdi) / sum * 100)
    }
    if (dx.length >= period) {
      let average = dx.slice(0, period).reduce((sum, value) => sum + value, 0) / period
      for (let index = period; index < dx.length; index += 1) average = (average * (period - 1) + (dx[index] ?? 0)) / period
      adx14 = average
    }
  }

  // OBV：收涨加量、收跌减量。
  let obv = 0
  for (let index = 1; index < rows.length; index += 1) {
    const diff = (close[index] ?? 0) - (close[index - 1] ?? 0)
    obv += diff > 0 ? (volume[index] ?? 0) : diff < 0 ? -(volume[index] ?? 0) : 0
  }

  // CCI14：典型价偏离均值 / 0.015×平均绝对偏差。
  let cci14: number | null = null
  if (rows.length >= period) {
    const typical = rows.slice(-period).map(bar => (bar.high + bar.low + bar.close) / 3)
    const mean = typical.reduce((sum, value) => sum + value, 0) / period
    const deviation = typical.reduce((sum, value) => sum + Math.abs(value - mean), 0) / period
    cci14 = deviation === 0 ? 0 : ((typical[typical.length - 1] ?? 0) - mean) / (0.015 * deviation)
  }

  // Williams %R 与 ROC。
  let williamsR14: number | null = null
  if (rows.length >= period) {
    const highest = maxOf(high.slice(-period))
    const lowest = minOf(low.slice(-period))
    williamsR14 = highest === lowest ? -50 : ((highest - (close[close.length - 1] ?? 0)) / (highest - lowest)) * -100
  }
  const base = close[close.length - 13]
  const roc12 = close.length > 12 && base !== undefined && base > 0 ? ((close[close.length - 1] ?? 0) / base - 1) * 100 : null

  return {
    kdj: { k: lastK, d: lastD, j: lastJ },
    boll: { middle, upper, lower },
    atr14,
    obv,
    adx14,
    cci14,
    williamsR14,
    roc12,
  }
}
