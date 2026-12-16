/**
 * 页面执行器与宿主共用的请求/结果形状（Client 半）。
 *
 * 形状与 `src/bridge.ts` 保持一致：指令经 HTTP 长轮询在页面与工具之间
 * 往返，这里只声明类型。
 */
import type { AiSurfaceRequest, AiSurfaceResult } from '../../ai-surface/contract.ts'

/** 页面执行器收到的请求。 */
export type AiSurfaceExecutorRequest = AiSurfaceRequest

/** 指令结果。 */
export type AiSurfaceCommandResult = AiSurfaceResult

/** 工具侧收到的结果：与指令结果同形。 */
export type AiSurfaceRequestResult = AiSurfaceResult
