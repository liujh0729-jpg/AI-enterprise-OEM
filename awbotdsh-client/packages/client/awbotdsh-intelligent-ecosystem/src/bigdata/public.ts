/**
 * 大数据域公共面：跨域只能经由本文件取用大数据能力，域内实现文件仍可自由拆分。
 *
 * 这里只做再导出，不写编排逻辑；新增跨域符号时先确认有真实消费方。
 */

/** 凭据引用名与设置装载是 marketing 读取同步状态所需的最小面。 */
export { ORIGIN_KEY_REF } from './constants.ts'
export { loadBigdataSettings } from './settings.ts'

/** 服务实例类型与错误判定供 prospect / corpus 复用查询闸门与错误分类。 */
export { BigDataService } from './service.ts'
export { isP2PError } from './errors.ts'
