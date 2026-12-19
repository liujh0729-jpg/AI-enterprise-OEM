/**
 * 工具结果与错误的统一形状：所有 harness 工具用同一套 JSON 输出与结构化错误，
 * 让 agent 不用为每个应用记不同的返回格式。
 *
 * 约定来自 CLI-Anything（Apache-2.0）的 `output()` 与 `handle_error`，重写为 TS：
 * - 成功：`{ ok: true, data, meta? }`；
 * - 失败：`{ ok: false, error: { message, type, retryable? } }`，并带可操作的建议；
 * - 有界：任何文本都按字节上限截断并注明。
 *
 * @module harness/output
 */

/** 结构化错误的类别：agent 可据此决定是否重试或换参数。 */
export type HarnessErrorType =
  | 'app-missing'      // 目标软件没装
  | 'app-not-running'  // 服务没起
  | 'invalid-input'    // 参数不对
  | 'not-found'        // 项目/对象不存在
  | 'backend-failed'   // 软件本身报错
  | 'timeout'
  | 'cancelled'
  | 'unsupported'

/** 错误信封。 */
export interface HarnessFailure {
  readonly ok: false
  readonly error: {
    readonly message: string
    readonly type: HarnessErrorType
    readonly retryable: boolean
    /** 可操作的建议（安装、启动、改参数）。 */
    readonly hint?: string
  }
}

/** 成功信封。 */
export interface HarnessSuccess<T> {
  readonly ok: true
  readonly data: T
  readonly meta?: Readonly<Record<string, unknown>>
}

/** 统一结果。 */
export type HarnessResult<T> = HarnessSuccess<T> | HarnessFailure

/** 一个带类别与建议的 harness 错误。 */
export class HarnessError extends Error {
  readonly type: HarnessErrorType
  readonly hint: string | undefined
  readonly retryable: boolean

  constructor (type: HarnessErrorType, message: string, options: { hint?: string; retryable?: boolean; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? {} : { cause: options.cause })
    this.name = 'HarnessError'
    this.type = type
    this.hint = options.hint
    this.retryable = options.retryable ?? (type === 'timeout' || type === 'app-not-running')
  }
}

/** 默认文本上限（字符）。 */
export const MAX_OUTPUT_CHARS = 12_000

/**
 * 有界文本：超出上限时截断并注明原长度。
 * @param text - 原始文本。
 * @param max - 上限（字符）。
 */
export function boundedText (text: string, max = MAX_OUTPUT_CHARS): string {
  return text.length > max ? `${text.slice(0, max)}\n…（已截断，共 ${String(text.length)} 字 / truncated）` : text
}

/**
 * 成功结果。
 * @param data - 返回的数据。
 * @param meta - 可选的上下文（耗时、版本、警告）。
 */
export function ok<T> (data: T, meta?: Record<string, unknown>): HarnessSuccess<T> {
  return { ok: true, data, ...meta === undefined ? {} : { meta } }
}

/**
 * 失败结果。
 * @param error - 原始错误或 harness 错误。
 */
export function fail (error: unknown): HarnessFailure {
  if (error instanceof HarnessError) {
    return {
      ok: false,
      error: {
        message: boundedText(error.message, 2_000),
        type: error.type,
        retryable: error.retryable,
        ...error.hint === undefined ? {} : { hint: error.hint },
      },
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: { message: boundedText(message, 2_000), type: 'backend-failed', retryable: false } }
}

/**
 * 执行一个操作并把异常收成统一信封；工具层只返回它。
 * @param task - 要执行的动作。
 * @returns 成功或失败信封，永不抛出。
 */
export async function attempt<T> (task: () => Promise<T> | T): Promise<HarnessResult<T>> {
  try {
    return ok(await task())
  } catch (error) {
    return fail(error)
  }
}

/**
 * 渲染成人读的多行文本（工具输出是文本时使用）。
 * @param result - 统一结果。
 */
export function renderText (result: HarnessResult<unknown>): string {
  if (result.ok) {
    const data = result.data
    return boundedText(typeof data === 'string' ? data : JSON.stringify(data, null, 2) ?? String(data))
  }
  const { message, type, hint } = result.error
  return boundedText([`[${type}] ${message}`, ...hint === undefined ? [] : [`提示：${hint}`]].join('\n'))
}
