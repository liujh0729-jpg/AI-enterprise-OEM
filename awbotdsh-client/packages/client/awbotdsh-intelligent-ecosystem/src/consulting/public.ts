/**
 * consulting 域公共面：域外（如 analysis 编排层）只从这里取咨询的提示词构造与结果归一化。
 * 这里只做再导出，实现仍在 ./framework.ts。
 */
export {
  buildFrameworkMessages,
  buildSynthesisMessages,
  consultingIndustryOf,
  normalizeConsultingInput,
  normalizeFrameworkResult,
  normalizeSynthesis,
  type FrameworkResult,
} from './framework.ts'
