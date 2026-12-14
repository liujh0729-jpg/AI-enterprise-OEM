/**
 * 浏览器侧统一错误：把传输事实映射成契约错误 `{ code, message, requestId, retryable }`
 * （src/contract/errors.ts），旧接口的 `{ error: string }` 也走同一条映射。
 *
 * 页面只看到 {@link ApiError}：`message` 可直接展示，`code` 判断分支，
 * `retryable` 决定是否放行“重试”，`requestId` 用于报障定位。
 */
import { isContractError, isRetryableCode, type ErrorCode } from '../../contract/errors.js'
import { HttpError, isRecord } from '../http.js'

/** 契约错误码，与 `src/contract/errors.ts#ErrorCode` 同义（运行时只取映射表）。 */
export type ApiErrorCode = ErrorCode

/** 构造统一错误所需的字段。 */
export interface ApiErrorInput {
  readonly code: ApiErrorCode
  readonly message: string
  readonly requestId?: string
  readonly retryable?: boolean
  readonly status?: number
  readonly details?: unknown
}

/** 浏览器侧统一错误。 */
export class ApiError extends Error {
  readonly code: ApiErrorCode
  readonly requestId: string
  readonly retryable: boolean
  /** HTTP 状态码；非传输错误（如轮询超时）为 0。 */
  readonly status: number
  readonly details?: unknown

  constructor(input: ApiErrorInput) {
    super(input.message)
    this.name = 'ApiError'
    this.code = input.code
    this.requestId = input.requestId ?? ''
    this.retryable = input.retryable ?? isRetryableCode(input.code)
    this.status = input.status ?? 0
    if (input.details !== undefined) this.details = input.details
  }
}

/**
 * HTTP 状态码 → 契约错误码。旧适配器只返回 `{ error: string }`，没有错误码，
 * 所以按状态归类；宿主按契约返回的错误对象优先于本表。
 */
const STATUS_CODES: Readonly<Record<number, ErrorCode>> = {
  400: 'INVALID_REQUEST',
  401: 'INVALID_REQUEST',
  403: 'INVALID_REQUEST',
  404: 'NOT_FOUND',
  405: 'INVALID_REQUEST',
  408: 'TIMEOUT',
  409: 'CONFLICT',
  422: 'VALIDATION_FAILED',
  429: 'RATE_LIMITED',
  500: 'INTERNAL',
  502: 'PROVIDER_ERROR',
  503: 'PROVIDER_UNAVAILABLE',
  504: 'TIMEOUT',
}

/** 未列出的 5xx 归为宿主内部错误，其余状态（含 2xx 里的 error）按请求无效处理。 */
function codeForStatus(status: number): ErrorCode {
  const known = STATUS_CODES[status]
  if (known !== undefined) return known
  return status >= 500 ? 'INTERNAL' : 'INVALID_REQUEST'
}

/** 从一个 HTTP 错误里取契约错误对象（新契约）或旧文案。 */
function fromHttpError(error: HttpError): ApiError {
  const body = error.body
  if (isRecord(body) && isContractError(body.error)) {
    const wire = body.error
    return new ApiError({
      code: wire.code,
      message: wire.message,
      requestId: wire.requestId,
      retryable: wire.retryable,
      status: error.status,
      details: wire.details,
    })
  }
  const code = codeForStatus(error.status)
  return new ApiError({
    code,
    message: error.message,
    requestId: error.requestId,
    status: error.status,
  })
}

/**
 * 把任意失败统一成 {@link ApiError}。
 * @param error - 传输层 `HttpError`、已经是 `ApiError` 的值，或其他异常。
 */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  if (error instanceof HttpError) return fromHttpError(error)
  if (error instanceof Error) {
    return new ApiError({ code: 'INTERNAL', message: error.message, status: 0 })
  }
  return new ApiError({ code: 'INTERNAL', message: String(error), status: 0 })
}

/** 判断一个值是否为统一错误（跨 realm 时 `instanceof` 不可靠）。 */
export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError
}
