/**
 * asset 域公共面：域外（asset-analysis 资产分析域、scorecard 评分卡域）只从这里取数值算子与导入解析。
 * 这里只做再导出，实现仍在 ./math.ts 与 ./import-parser.ts。
 */
export {
  binaryMetrics,
  concentration,
  correlationMatrix,
  populationStabilityIndex,
  priceSeriesMetrics,
  relativeMetrics,
  returnsFromPrices,
  riskContributions,
  scoreOf,
  technicalIndicators,
  type BinaryMetrics,
} from './math.ts'
export { isAssetImportKind, normalizeImportRows, ruleMapping } from './import-parser.ts'
export { boardOf, BOARD_LABELS, limitPrices, priceLimitOf, sellableDate, type Board } from './cn-stock.ts'
export {
  aggregateBars,
  boardSummary,
  financeSummary,
  fundFlowSummary,
  klineSummary,
  stockCorrelation,
  type Bar,
  type KlineSummary,
  type Period,
} from './stock-analysis.ts'
export { extraIndicators, type ExtraIndicators } from './indicators-extra.ts'
export {
  assessOpportunity,
  calculateDcf,
  discountRateOf,
  grahamNumber,
  growthRatesOf,
  ncav,
  percentileOf,
  scenarioAnalysis,
  valuationAnalysis,
  DISCOUNT_PRESETS,
  RISK_ADJUSTMENTS,
  type DcfInput,
  type DcfResult,
  type ValuationInput,
} from './valuation.ts'
export { moatScore, redFlagCheck, MOAT_SOURCES, type MoatInput, type RedFlagInput } from './quality.ts'
export { DEFAULT_WEIGHTS, DIMENSION_LABELS, fuseDimensions, signalOf, type DimensionInput } from './signal-fusion.ts'
export { screenStock, screenStocks, type StockSnapshot, type StrategySignal } from './screening.ts'
export { rateImportance, scoreSentiment, sectorsOf, sentimentLabel, SECTOR_KEYWORDS } from './news-signal.ts'
export { BUSINESS_QUERY_TYPES, businessQueries, EVIDENCE_GRADES, marketSizing, type BusinessQueryType, type EvidenceLevel, type MarketSizingInput } from './market-sizing.ts'
export { linearTrend } from './math.ts'
export { compareOffers, priceTrend, type CompareOptions, type OfferInput, type OfferScore } from './commerce-compare.ts'
export { CHAIN_LEVELS, EVENT_KINDS, mapCatalyst, type CatalystInput, type CatalystResult, type EventKind } from './theme-mapping.ts'
