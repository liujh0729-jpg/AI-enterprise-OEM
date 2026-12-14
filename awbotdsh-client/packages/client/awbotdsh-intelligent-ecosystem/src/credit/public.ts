/**
 * credit 域公共面：域外（asset-analysis 资产分析域）只从这里取信用风险算子与台账类型。
 * 这里只做再导出，实现仍在 ./analytics.ts。
 */
export {
  creditProfile,
  dpdBuckets,
  ecl,
  expertLgd,
  exposureDistribution,
  stageDistribution,
  transitionMatrix,
  vintageDistribution,
  type LoanRecord,
} from './analytics.ts'
