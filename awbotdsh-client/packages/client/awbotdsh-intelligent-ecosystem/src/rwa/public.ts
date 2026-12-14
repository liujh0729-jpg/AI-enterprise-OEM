/**
 * rwa 域公共面：域外（asset-analysis 资产分析域）只从这里取 RWA 计量算子与输入类型。
 * 这里只做再导出，实现仍在 ./analytics.ts。
 */
export {
  rwaProfile,
  type RwaAsset,
  type RwaQuote,
  type RwaSettlement,
  type RwaValuation,
} from './analytics.ts'
