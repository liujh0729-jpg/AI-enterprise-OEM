/**
 * 链上资产（RWA）的离线估值、报价与结算画像（与线上 backend/src/insight/rwa-analytics.ts 同源）。
 * 纯函数：只做多源交叉核对与缺口提示，不输出目标价或买卖评级。
 */

export type RwaAsset = {
  assetId?: string | number | null
  chainId?: string | number | null
  contract?: string | null
  tokenId?: string | number | null
  symbol?: string | null
  currency?: string | null
  status?: string | null
  recoveryStatus?: string | null
  referenceValue?: number | string | null
  referencePrice?: number | string | null
  maxPriceDeviation?: number | string | null
  maxQuoteAge?: number | string | null
  maxLtv?: number | string | null
  [key: string]: unknown
}

export type RwaValuation = {
  valuationId?: string | number | null
  assetId?: string | number | null
  chainId?: string | number | null
  contract?: string | null
  tokenId?: string | number | null
  symbol?: string | null
  source?: string | null
  value?: number | string | null
  currency?: string | null
  confidence?: number | string | null
  valuedAt?: string | number | Date | null
  writtenAt?: string | number | Date | null
  cycle?: string | number | null
  referenceValue?: number | string | null
  [key: string]: unknown
}

export type RwaQuote = {
  quoteId?: string | number | null
  assetId?: string | number | null
  chainId?: string | number | null
  contract?: string | null
  tokenId?: string | number | null
  symbol?: string | null
  source?: string | null
  price?: number | string | null
  currency?: string | null
  timestamp?: string | number | Date | null
  quotedAt?: string | number | Date | null
  duration?: number | string | null
  expiresAt?: string | number | Date | null
  validUntil?: string | number | Date | null
  referencePrice?: number | string | null
  referenceValue?: number | string | null
  maxDeviation?: number | string | null
  priceCap?: number | string | null
  maxPrice?: number | string | null
  cap?: number | string | null
  status?: string | null
  [key: string]: unknown
}

export type RwaSettlement = {
  settlementId?: string | number | null
  assetId?: string | number | null
  chainId?: string | number | null
  contract?: string | null
  tokenId?: string | number | null
  symbol?: string | null
  txHash?: string | null
  status?: string | null
  price?: number | string | null
  tradePrice?: number | string | null
  payoff?: number | string | null
  fee?: number | string | null
  currency?: string | null
  settledAt?: string | number | Date | null
  maxRepayment?: number | string | null
  loanAmount?: number | string | null
  collateralValue?: number | string | null
  collateral?: number | string | null
  [key: string]: unknown
}

export type RwaValuationProfile = {
  assetKey: string
  sourceCount: number
  observationCount: number
  median: number | null
  confidenceWeightedMedian: number | null
  mean: number | null
  dispersion: number | null
  relativeDispersion: number | null
  min: number | null
  max: number | null
  stalenessDays: number | null
  referenceDeviation: number | null
  cycleCoverage: number | null
  warnings: string[]
}

export type RwaProfile = {
  assetCount: number
  valuationObservationCount: number
  multiSourceAssetCount: number
  averageDispersion: number | null
  averageReferenceDeviation: number | null
  maxStalenessDays: number | null
  valuations: RwaValuationProfile[]
  quotes: {
    count: number
    fresh: number
    stale: number
    unknownFreshness: number
    capTriggered: number
    referenceDeviationTriggered: number
    rows: Array<{
      quoteId: string | null
      assetKey: string
      price: number | null
      fresh: boolean | null
      capTriggered: boolean
      referenceDeviation: number | null
      referenceDeviationTriggered: boolean
    }>
  }
  settlements: {
    count: number
    tradeVsValuationCount: number
    averageTradeVsValuation: number | null
    averageCollateralCoverage: number | null
    averageLtv: number | null
    rows: Array<{
      settlementId: string | null
      assetKey: string
      tradeVsValuation: number | null
      collateralCoverage: number | null
      ltv: number | null
    }>
  }
  recoveryStatusDistribution: Array<{ status: string; count: number; share: number }>
  settlementStatusDistribution: Array<{ status: string; count: number; share: number }>
  warnings: string[]
}

function numeric(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
  return undefined
}

function timestamp(value: unknown): number | undefined {
  if (value instanceof Date) {
    const result = value.getTime()
    return Number.isNaN(result) ? undefined : result
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') {
    const result = Date.parse(value)
    return Number.isNaN(result) ? undefined : result
  }
  return undefined
}

type Keyed = RwaAsset | RwaValuation | RwaQuote | RwaSettlement
function assetKey(record: Keyed, index: number): string {
  const assetId = text(record.assetId)
  if (assetId) return `asset:${assetId}`
  const chainId = text(record.chainId)
  const contract = text(record.contract)
  const tokenId = text(record.tokenId)
  if (chainId && contract && tokenId) return `token:${chainId}:${contract}:${tokenId}`
  const symbol = text(record.symbol)
  return symbol ? `symbol:${symbol}` : `unknown:${index}`
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const low = sorted[middle - 1] ?? 0
  const high = sorted[middle] ?? 0
  return sorted.length % 2 === 0 ? (low + high) / 2 : high
}

/** 置信度加权中位数；权重全为 0 时退回普通中位数。 */
export function confidenceWeightedMedian(values: readonly number[], confidences: readonly number[]): number | null {
  if (values.length === 0) return null
  const weighted = values
    .map((value, index) => ({ value, weight: Math.max(0, confidences[index] ?? 0) }))
    .filter(item => Number.isFinite(item.value))
  const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0)
  if (totalWeight <= 0) return median(weighted.map(item => item.value))
  weighted.sort((a, b) => a.value - b.value)
  let cumulative = 0
  for (const item of weighted) {
    cumulative += item.weight
    if (cumulative >= totalWeight / 2) return item.value
  }
  return weighted[weighted.length - 1]?.value ?? null
}

function coefficientOfVariation(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  if (mean === 0) return values.every(value => value === 0) ? 0 : null
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
  return Math.sqrt(variance) / Math.abs(mean)
}

function distribution(values: readonly string[]): Array<{ status: string; count: number; share: number }> {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts.entries()]
    .map(([status, count]) => ({ status, count, share: values.length > 0 ? count / values.length : 0 }))
    .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status))
}

export function rwaProfile(
  assets: readonly RwaAsset[],
  valuations: readonly RwaValuation[],
  quotes: readonly RwaQuote[],
  settlements: readonly RwaSettlement[],
  asOf?: string | number | Date,
): RwaProfile {
  const warnings: string[] = []
  const assetKeys = new Map<string, RwaAsset>()
  assets.forEach((asset, index) => assetKeys.set(assetKey(asset, index), asset))
  const valuationGroups = new Map<string, RwaValuation[]>()
  valuations.forEach((valuation, index) => {
    const key = assetKey(valuation, index)
    valuationGroups.set(key, [...(valuationGroups.get(key) ?? []), valuation])
  })
  const allKeys = new Set([...assetKeys.keys(), ...valuationGroups.keys()])
  const valuationTimes = valuations
    .map(valuation => timestamp(valuation.valuedAt) ?? timestamp(valuation.writtenAt))
    .filter((value): value is number => value !== undefined)
  const eventTimes = [
    ...valuationTimes,
    ...quotes.map(quote => timestamp(quote.timestamp) ?? timestamp(quote.quotedAt)).filter((value): value is number => value !== undefined),
    ...settlements.map(settlement => timestamp(settlement.settledAt)).filter((value): value is number => value !== undefined),
  ]
  const referenceTime = timestamp(asOf) ?? Math.max(0, ...eventTimes)
  const valuationProfiles: RwaValuationProfile[] = []
  for (const key of allKeys) {
    const asset = assetKeys.get(key)
    const group = valuationGroups.get(key) ?? []
    const valid = group
      .map(valuation => ({ valuation, value: numeric(valuation.value) }))
      .filter((item): item is { valuation: RwaValuation; value: number } => item.value !== undefined && item.value >= 0)
    const values = valid.map(item => item.value)
    const confidences = valid.map((item) => {
      const confidence = numeric(item.valuation.confidence) ?? 0
      return confidence > 1 ? confidence / 100 : confidence
    })
    const sources = new Set(valid.map(item => text(item.valuation.source) ?? 'unknown'))
    const times = valid
      .map(item => timestamp(item.valuation.valuedAt) ?? timestamp(item.valuation.writtenAt))
      .filter((value): value is number => value !== undefined)
    const latest = times.length > 0 ? Math.max(...times) : null
    const assetReference = numeric(asset?.referenceValue) ?? numeric(asset?.referencePrice)
    const references = valid
      .map(item => numeric(item.valuation.referenceValue) ?? assetReference)
      .filter((value): value is number => value !== undefined && value > 0)
    const referenceDeviation =
      references.length > 0
        ? valid
          .filter(item => (numeric(item.valuation.referenceValue) ?? assetReference ?? 0) > 0)
          .reduce((sum, item) => {
            const reference = numeric(item.valuation.referenceValue) ?? assetReference ?? 1
            return sum + Math.abs(item.value - reference) / reference
          }, 0) / Math.max(1, references.length)
        : null
    const cycles = new Set(valid.map(item => text(item.valuation.cycle)).filter(Boolean))
    const profileWarnings: string[] = []
    if (group.length > 0 && valid.length === 0) profileWarnings.push('没有有效估值')
    if (sources.size < 2) profileWarnings.push('估值来源不足两个')
    if (latest !== null && referenceTime - latest > 30 * 86400000) profileWarnings.push('估值陈旧度超过 30 天')
    const medianValue = median(values)
    valuationProfiles.push({
      assetKey: key,
      sourceCount: sources.size,
      observationCount: valid.length,
      median: medianValue,
      confidenceWeightedMedian: confidenceWeightedMedian(values, confidences),
      mean: values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
      dispersion: coefficientOfVariation(values),
      relativeDispersion:
        values.length > 1 && medianValue !== null && medianValue !== 0
          ? (Math.max(...values) - Math.min(...values)) / medianValue
          : values.length > 1
            ? null
            : 0,
      min: values.length > 0 ? Math.min(...values) : null,
      max: values.length > 0 ? Math.max(...values) : null,
      stalenessDays: latest === null ? null : Math.max(0, (referenceTime - latest) / 86400000),
      referenceDeviation,
      cycleCoverage: group.length > 0 ? cycles.size / group.length : null,
      warnings: profileWarnings,
    })
  }

  const quoteRows = quotes.map((quote, index) => {
    const key = assetKey(quote, index)
    const asset = assetKeys.get(key)
    const price = numeric(quote.price)
    const quotedAt = timestamp(quote.timestamp) ?? timestamp(quote.quotedAt)
    const duration = numeric(quote.duration) ?? numeric(asset?.maxQuoteAge)
    const expiresAt =
      timestamp(quote.expiresAt) ??
      timestamp(quote.validUntil) ??
      (quotedAt !== undefined && duration !== undefined ? quotedAt + duration * (duration > 1_000_000 ? 1 : 1000) : undefined)
    const fresh = expiresAt === undefined ? null : referenceTime <= expiresAt
    const cap = numeric(quote.priceCap) ?? numeric(quote.maxPrice) ?? numeric(quote.cap)
    const capTriggered = price !== undefined && cap !== undefined && price > cap
    const reference = numeric(quote.referencePrice)
      ?? numeric(quote.referenceValue)
      ?? numeric(asset?.referencePrice)
      ?? numeric(asset?.referenceValue)
    const pricedReference = price !== undefined && reference !== undefined && reference > 0
    const referenceDeviation = pricedReference ? Math.abs(price - reference) / reference : null
    const maxDeviation = numeric(quote.maxDeviation) ?? numeric(asset?.maxPriceDeviation)
    const referenceDeviationTriggered = referenceDeviation !== null && maxDeviation !== undefined && referenceDeviation > maxDeviation
    return {
      quoteId: text(quote.quoteId) ?? null,
      assetKey: key,
      price: price ?? null,
      fresh,
      capTriggered,
      referenceDeviation,
      referenceDeviationTriggered,
    }
  })
  if (quoteRows.some(quote => quote.fresh === null)) warnings.push('部分报价缺少有效期，无法判断时效')
  if (quoteRows.some(quote => quote.capTriggered)) warnings.push('部分报价触发价格上限')

  const valuationByKey = new Map(valuationProfiles.map(profile => [profile.assetKey, profile]))
  const settlementRows = settlements.map((settlement, index) => {
    const key = assetKey(settlement, index)
    const asset = assetKeys.get(key)
    const valuationProfile = valuationByKey.get(key)
    const valuation = valuationProfile?.confidenceWeightedMedian ?? valuationProfile?.median ?? null
    const price = numeric(settlement.price) ?? numeric(settlement.tradePrice)
    const debt = numeric(settlement.maxRepayment) ?? numeric(settlement.payoff) ?? numeric(settlement.loanAmount)
    const collateral = numeric(settlement.collateralValue) ?? numeric(settlement.collateral)
    const ltv = collateral !== undefined && collateral > 0 && debt !== undefined ? debt / collateral : null
    const maxLtv = numeric(asset?.maxLtv)
    if (ltv !== null && maxLtv !== undefined && ltv > maxLtv) warnings.push('部分抵押结算 LTV 超过资产配置上限')
    return {
      settlementId: text(settlement.settlementId) ?? text(settlement.txHash) ?? null,
      assetKey: key,
      tradeVsValuation: price !== undefined && valuation !== null && valuation > 0 ? price / valuation - 1 : null,
      collateralCoverage: collateral !== undefined && debt !== undefined && debt > 0 ? collateral / debt : null,
      ltv,
    }
  })

  const currencies = new Set(
    [...assets, ...valuations, ...quotes, ...settlements]
      .map(record => text(record.currency))
      .filter((value): value is string => value !== undefined),
  )
  if (currencies.size > 1) warnings.push('输入包含多种币种，跨币种估值与成交比较需先折算')
  const missingProfiles = assets.some((asset, index) => !valuationProfiles.some(
    profile => profile.assetKey === assetKey(asset, index) && profile.observationCount > 0,
  ))
  if (missingProfiles) {
    warnings.push('部分资产缺少有效估值')
  }
  const average = (values: Array<number | null>): number | null => {
    const valid = values.filter((value): value is number => value !== null && Number.isFinite(value))
    return valid.length > 0 ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null
  }
  return {
    assetCount: assets.length,
    valuationObservationCount: valuations.length,
    multiSourceAssetCount: valuationProfiles.filter(profile => profile.sourceCount > 1).length,
    averageDispersion: average(valuationProfiles.filter(profile => profile.sourceCount > 1).map(profile => profile.dispersion)),
    averageReferenceDeviation: average(valuationProfiles.map(profile => profile.referenceDeviation)),
    maxStalenessDays: valuationProfiles.some(profile => profile.stalenessDays !== null)
      ? Math.max(...valuationProfiles.map(profile => profile.stalenessDays ?? 0))
      : null,
    valuations: valuationProfiles,
    quotes: {
      count: quoteRows.length,
      fresh: quoteRows.filter(quote => quote.fresh === true).length,
      stale: quoteRows.filter(quote => quote.fresh === false).length,
      unknownFreshness: quoteRows.filter(quote => quote.fresh === null).length,
      capTriggered: quoteRows.filter(quote => quote.capTriggered).length,
      referenceDeviationTriggered: quoteRows.filter(quote => quote.referenceDeviationTriggered).length,
      rows: quoteRows,
    },
    settlements: {
      count: settlementRows.length,
      tradeVsValuationCount: settlementRows.filter(row => row.tradeVsValuation !== null).length,
      averageTradeVsValuation: average(settlementRows.map(row => row.tradeVsValuation)),
      averageCollateralCoverage: average(settlementRows.map(row => row.collateralCoverage)),
      averageLtv: average(settlementRows.map(row => row.ltv)),
      rows: settlementRows,
    },
    recoveryStatusDistribution: distribution(assets.map(asset => text(asset.recoveryStatus) ?? 'Unknown')),
    settlementStatusDistribution: distribution(settlements.map(settlement => text(settlement.status) ?? 'Unknown')),
    warnings: [...new Set(warnings)],
  }
}
