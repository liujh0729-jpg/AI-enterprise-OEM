import { abortReason } from '../core/json.js'
const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504])
const RESPONSE_ATTEMPTS = new WeakMap<Response, number>()

/** Retry limits and cancellation for one logical HTTP request. */
export interface SelfHealOptions {
  readonly signal: AbortSignal
  readonly timeoutMs?: number
  readonly attempts?: number
}

/** Final transport failure after bounded self-healing attempts. */
export class SelfHealError extends Error {
  constructor(
    readonly kind: 'timeout' | 'network',
    readonly attempts: number,
    cause: unknown,
  ) {
    super(kind === 'timeout' ? 'request timed out' : 'request failed', { cause })
    this.name = 'SelfHealError'
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolveSleep, rejectSleep) => {
    if (signal.aborted) {  rejectSleep(abortReason(signal)); return }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolveSleep()
    }, ms)
    const abort = (): void => {
      clearTimeout(timer)
      rejectSleep(abortReason(signal))
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

function retryAfter(response: Response): number | undefined {
  const value = response.headers.get('retry-after')?.trim()
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined
}

function delayFor(response: Response | undefined, attempt: number): number {
  const backoff = Math.min(2_000, 250 * 2 ** (attempt - 1))
  return Math.min(2_000, response === undefined ? backoff : retryAfter(response) ?? backoff)
}

function retryableResponse(method: string, status: number): boolean {
  if (!RETRYABLE_STATUSES.has(status)) return false
  return method !== 'POST' || status === 429
}

/**
 * Read the live abort state of a signal.
 * Awaiting a request can abort it, so the caller must not reuse a check made before the await;
 * a call hides the earlier control-flow narrowing that would otherwise deem the read constant.
 * @param signal - the signal the request is bound to.
 * @returns whether the signal has aborted at call time.
 */
function liveAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/**
 * @param url - Absolute endpoint URL.
 * @param init - Fetch options reused across attempts.
 * @param options - Cancellation, timeout and attempt limit.
 * @returns The final HTTP response.
 */
export async function fetchWithSelfHeal(
  url: string,
  init: RequestInit,
  options: SelfHealOptions,
): Promise<Response> {
  const attempts = Math.max(1, Math.min(5, Math.round(options.attempts ?? 3)))
  const method = (init.method || 'GET').toUpperCase()
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (liveAborted(options.signal)) throw options.signal.reason
    const controller = new AbortController()
    const timeout = setTimeout(() =>{  controller.abort(new Error('timeout')) }, options.timeoutMs ?? 120_000)
    const signal = AbortSignal.any([options.signal, controller.signal])
    try {
      const response = await fetch(url, { ...init, signal })
      RESPONSE_ATTEMPTS.set(response, attempt)
      if (attempt < attempts && retryableResponse(method, response.status)) {
        await response.body?.cancel().catch(() => undefined)
        await sleep(delayFor(response, attempt), options.signal)
        continue
      }
      return response
    } catch (error) {
      if (liveAborted(options.signal)) throw options.signal.reason ?? error
      const kind = controller.signal.aborted ? 'timeout' : 'network'
      if (attempt >= attempts || method === 'POST') throw new SelfHealError(kind, attempt, error)
      await sleep(delayFor(undefined, attempt), options.signal)
    } finally {
      clearTimeout(timeout)
    }
  }
  throw new Error('unreachable retry state')
}

/** @param response - Response returned by {@link fetchWithSelfHeal}. @returns Total attempts used. */
export function responseAttempts(response: Response): number {
  return RESPONSE_ATTEMPTS.get(response) ?? 1
}

/** @param attempts - Total attempts used. @returns User-facing note when a retry occurred. */
export function retryNote(attempts: number): string {
  return attempts > 1 ? `（已自动重试 ${attempts - 1} 次）` : ''
}
