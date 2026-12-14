/**
 * appcenter 域公共面：跨域只能经由本文件取用应用中心能力（清单校验、运行时分级与包路径校验），
 * 域内实现文件仍可自由拆分，不对外暴露。
 *
 * 这里只做再导出，不写编排逻辑；新增跨域符号时先确认有真实消费方。
 */

/** 运行时分级：社区包上限、级别归一化与梯子比较。 */
export { COMMUNITY_MAX_RUNTIME, normalizeSha256, runtimeLevelOf, runtimeRank } from './manifest.ts'
export type { RuntimeLevel } from './manifest.ts'

/** 包内相对路径校验（拒绝 `..`、绝对路径与符号链接语义）。 */
export { safeRelativePath } from './install.ts'
