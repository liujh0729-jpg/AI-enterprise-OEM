/**
 * Text helpers for values read out of untyped JSON: an absent, nullish or
 * structured member becomes the empty string, matching the reads these modules
 * performed before they were typed.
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
 * Build the failure an aborted signal rejects with.
 * @param signal - the signal that fired.
 * @returns the signal own error when it carries one, otherwise a cancellation error.
 */
export function abortReason (signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('请求已取消')
}
