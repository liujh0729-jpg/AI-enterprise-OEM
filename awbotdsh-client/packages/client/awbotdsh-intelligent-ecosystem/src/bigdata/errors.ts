/**
 * 大数据面错误模块：统一错误码、双语指引与 P2PError 已下沉到 p2p 域公共面 `../p2p/public.ts`。
 * 这里只做兼容再导出，面板、工具、MCP 与测试的既有 import 不变。
 */
export {
  ERROR_CODES,
  P2PError,
  errorGuidance,
  failureMessage,
  isP2PError,
  isP2PErrorCode,
  toP2PError,
} from '../p2p/public.ts'
export type { P2PErrorCode } from '../p2p/public.ts'
