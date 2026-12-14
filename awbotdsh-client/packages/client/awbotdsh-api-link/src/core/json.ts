/**
 * Helpers for values read out of untyped JSON: guards, scalar reads and
 * method access. Every external HTTP response and persisted profile goes
 * through these before business code touches a field.
 */

/**
 * Read a scalar as text.
 * @param value - the value to read.
 * @returns strings unchanged, finite numbers and booleans stringified, and everything else empty.
 */
export function strOf (value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/**
 * Read a scalar as text without dropping zero and false.
 * @param value - the value to read.
 * @param fallback - returned for objects, arrays, null and undefined.
 * @returns strings unchanged, numbers/booleans/bigints stringified, otherwise the fallback.
 */
export function stringOf (value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return fallback
}

/** Narrow an unknown value to a plain JSON object. */
export function isRecord (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Read an unknown value as a plain JSON object; everything else becomes `{}`. */
export function recordOf (value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

/**
 * Read a callable member from a record with an explicit signature.
 * Returned methods stay bound to the original receiver: services such as
 * `agents.create` read `this.ctx`, so detaching the method loses their state.
 */
export function methodOf (record: Record<string, unknown>, name: string): ((...args: unknown[]) => unknown) | undefined {
  const value = record[name]
  return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(record) : undefined
}

/** Read a message text from an array of content blocks. */
export function textBlocksOf (content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is Record<string, unknown> => isRecord(block) && block.type === 'text')
    .map(block => stringOf(block.text))
    .join('')
}

/**
 * Build the failure an aborted signal rejects with.
 * @param signal - the signal that fired.
 * @returns the signal own error when it carries one, otherwise a cancellation error.
 */
export function abortReason (signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('请求已取消')
}

/** 平台回执的 errorMessage 上限：超过会被服务端截断。 */
export const FAILURE_DETAIL_MAX = 500

/**
 * Describe a failure for a platform receipt: message, cause chain and the
 * innermost stack frames, bounded to what the platform stores.
 * @param error - the caught value, usually an Error with a stack.
 * @returns one bounded text block; never empty.
 */
export function failureDetail (error: unknown): string {
  const parts: string[] = []
  if (error instanceof Error) {
    parts.push(error.message || error.name)
    let cause: unknown = error.cause
    for (let depth = 0; cause !== undefined && depth < 3; depth += 1) {
      parts.push(`← ${cause instanceof Error ? cause.message : strOf(cause) || '[非文本错误]'}`)
      cause = cause instanceof Error ? cause.cause : undefined
    }
    const frames = (error.stack ?? '').split('\n').slice(1).map(line => line.trim()).filter(Boolean)
    if (frames.length) parts.push(frames.slice(0, 6).join('\n'))
  } else {
    parts.push(strOf(error) || String(error))
  }
  const detail = parts.join('\n').trim()
  return (detail || '执行失败').slice(0, FAILURE_DETAIL_MAX)
}
