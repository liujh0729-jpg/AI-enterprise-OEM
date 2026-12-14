/**
 * portfolio 域公共面：域外（asset-analysis 资产分析域、credit 信用域）只从这里取组合集中度与优化算子。
 * 这里只做再导出，实现仍在 ./concentration.ts 与 ./optimizer.ts。
 */
export { bootstrapConcentration, concentrationIndices } from './concentration.ts'
export {
  frontierPoints,
  optimizePortfolio,
  type OptimizationMethod,
  type WeightBounds,
} from './optimizer.ts'
