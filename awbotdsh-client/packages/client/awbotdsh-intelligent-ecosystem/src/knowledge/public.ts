/**
 * knowledge 域公共面：域外代码只从这里取知识库对外能力，不直接 import 内部文件
 * （`narrow.ts` / `device-binding.ts` 仍属域内部模块）。
 */
export { useLinkServiceScope } from './device-binding.js'
