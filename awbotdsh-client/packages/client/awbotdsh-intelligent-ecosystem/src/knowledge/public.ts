/**
 * knowledge 域公共面：域外代码只从这里取知识库对外能力，不直接 import 内部文件
 * （`narrow.ts` 仍属域内部模块；设备绑定只有 shared 的唯一实现在 `src/shared/device-binding.ts`）。
 */
export { useLinkServiceScope } from '../shared/device-binding.ts'
