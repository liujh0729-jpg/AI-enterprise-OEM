/**
 * Library 上下文的统一错误构造。
 *
 * 只产出契约错误对象（见 `../contract/errors.ts`），HTTP 边界的 requestId 由调用方替换；
 * 领域层不抛裸 `Error`，避免上层无法按错误码分支。
 */

import { contractError, throwContract, type ContractError, type ErrorCode } from '../contract/errors.ts'

/** 进程内错误的 requestId 占位。 */
export const LOCAL_REQUEST_ID = 'local'

export function libraryError(
  code: ErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): ContractError {
  return details === undefined
    ? contractError({ code, message, requestId: LOCAL_REQUEST_ID })
    : contractError({ code, message, requestId: LOCAL_REQUEST_ID, details })
}

/**
 * 抛出 library 契约错误。
 *
 * 与 {@link libraryError} 同参，便于把 `throw libraryError(...)` 写成不触发 `only-throw-error` 的形式；
 * 例外本身登记在 `../contract/errors.ts` 的 {@link throwContract} 里。
 *
 * @param code - 契约错误码。
 * @param message - 用户可见的错误消息。
 * @param details - 可选的机器可读细节。
 */
export function throwLibraryError(
  code: ErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  if (details === undefined) throwContract({ code, message, requestId: LOCAL_REQUEST_ID })
  throwContract({ code, message, requestId: LOCAL_REQUEST_ID, details })
}

/** 判断某错误对象是否是指定错误码的契约错误。 */
export function isLibraryErrorOf(value: unknown, code: ErrorCode): boolean {
  return typeof value === 'object' && value !== null
    && (value as { code?: unknown }).code === code
    && (value as { requestId?: unknown }).requestId === LOCAL_REQUEST_ID
}

/** 从任意抛出值里取错误码，用于把底层 ENOENT/EEXIST 归类。 */
export function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}
