/**
 * scorecard 域公共面：域外（asset-analysis 资产分析域）只从这里取评分卡算子与 ABS 瀑布。
 * 这里只做再导出，实现仍在 ./engine.ts 与 ./abs.ts。
 */
export { absWaterfall, type AbsTrancheInput, type AbsWaterfallInput } from './abs.ts'
export {
  buildScorecard,
  scoreRecords,
  type ScorecardFeatureSpec,
  type ScorecardOptions,
  type ScorecardSample,
} from './engine.ts'
