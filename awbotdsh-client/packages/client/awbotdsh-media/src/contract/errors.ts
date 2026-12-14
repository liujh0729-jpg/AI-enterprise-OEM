/**
 * 统一错误契约：`{ code, message, requestId, retryable, details? }`。
 *
 * HTTP 边界按 `{ error: ContractError }` 输出；本模块不含传输依赖。
 */

export const ERROR_CODES = [
  'INVALID_REQUEST',
  'INVALID_ID',
  'VALIDATION_FAILED',
  'SCHEMA_UNSUPPORTED',
  'NOT_FOUND',
  'CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'CAPABILITY_MISSING',
  'SETTING_MISSING',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_ERROR',
  'RATE_LIMITED',
  'BUDGET_EXCEEDED',
  'JOB_CANCELLED',
  'TIMEOUT',
  'INTERNAL',
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

/** 明确可重试的错误码；其余错误需要改变输入或配置后重试。 */
const RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_ERROR',
  'RATE_LIMITED',
  'TIMEOUT',
])

export interface ContractError {
  readonly code: ErrorCode
  readonly message: string
  readonly requestId: string
  readonly retryable: boolean
  readonly details?: Readonly<Record<string, unknown>>
}

/** HTTP 错误包络，与 `/api/creation/v1` 契约一致。 */
export interface ContractErrorBody {
  readonly error: ContractError
}

export interface ContractErrorInput {
  readonly code: ErrorCode
  readonly message: string
  readonly requestId: string
  readonly retryable?: boolean
  readonly details?: Readonly<Record<string, unknown>>
}

export function isRetryableCode(code: ErrorCode): boolean {
  return RETRYABLE_CODES.has(code)
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value)
}

/** 构造错误对象；省略 `retryable` 时按错误码给出默认值。 */
export function contractError(input: ContractErrorInput): ContractError {
  const base: ContractError = {
    code: input.code,
    message: input.message,
    requestId: input.requestId,
    retryable: input.retryable ?? isRetryableCode(input.code),
  }
  if (input.details === undefined) return base
  return { ...base, details: input.details }
}

/** 包装为 HTTP 错误包络。 */
export function errorBody(error: ContractError): ContractErrorBody {
  return { error }
}

/** 判断任意值是否为错误包络内的错误对象。 */
export function isContractError(value: unknown): value is ContractError {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<Record<keyof ContractError, unknown>>
  return isErrorCode(candidate.code) && typeof candidate.message === 'string'
    && typeof candidate.requestId === 'string' && typeof candidate.retryable === 'boolean'
}
