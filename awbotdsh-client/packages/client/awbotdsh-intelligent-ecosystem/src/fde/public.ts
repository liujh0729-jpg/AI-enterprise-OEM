/**
 * fde 域公共面：域外（如 analysis 编排层）只从这里取 fde 的档案归一化与提示词构造。
 * 这里只做再导出，实现仍在 ./framework.ts。
 */
export {
  buildFdeMessages,
  fdeIndustryLabel,
  fdeIndustryOf,
  normalizeFdeProfile,
  normalizeFdeResult,
} from './framework.ts'
