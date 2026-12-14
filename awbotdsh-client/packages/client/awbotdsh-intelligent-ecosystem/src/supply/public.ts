/**
 * 供需域的公共面：其他域只从这里取用供需能力，不深入 `key.ts` / `routes.ts` 等内部模块。
 *
 * 只做再导出，不含编排逻辑；本域内部实现仍可自由拆分，改动落在被再导出的模块里。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/supply/public
 */
export { AIWORKIN_DEFAULT_BASE_URL, resolveSupplyKey } from './key.ts'
export { handleSupplyAction } from './routes.ts'
