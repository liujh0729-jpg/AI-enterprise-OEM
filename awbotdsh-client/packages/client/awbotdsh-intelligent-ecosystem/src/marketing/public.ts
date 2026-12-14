/**
 * marketing 域公共面：域外（如 awb-marketing 工具层）只从这里取营销域能力。
 * 这里只做再导出，实现仍在 ./tools.ts；新增跨域符号时先确认有真实消费方。
 */

/** 结果体积收口算子，供 awb-marketing 的工具输出复用。 */
export { shrink } from './tools.ts'
