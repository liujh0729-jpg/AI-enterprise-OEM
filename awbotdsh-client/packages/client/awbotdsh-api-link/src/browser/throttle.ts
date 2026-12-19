/**
 * Per-host pacing and retry policy for browser navigations.
 *
 * Ported in concept from Scrapling's AutoThrottle: the delay for a host follows
 * the observed latency divided by the target concurrency, a blocked or slow
 * response doubles the delay, and a block never speeds the caller up. State is
 * per instance, never module-level, so each browser service owns its own
 * learned delays.
 */

/** Backoff multiplier applied when a request is blocked. */
export const BLOCK_BACKOFF_FACTOR = 2
/** Lowest delay ever used for a host, in milliseconds. */
export const MIN_DELAY_MS = 250
/** Highest delay the throttle may reach, in milliseconds. */
export const MAX_DELAY_MS = 60_000

/** Throttle settings resolved by the owning service from its configuration. */
export interface ThrottleOptions {
  /** Delay used the first time a host is seen. */
  readonly startDelayMs: number
  /** Highest delay the throttle may reach. */
  readonly maxDelayMs: number
  /** Requests the caller aims to keep in flight per host. */
  readonly targetConcurrency: number
}

/** Default throttle settings. */
export const DEFAULT_THROTTLE: ThrottleOptions = {
  startDelayMs: 500,
  maxDelayMs: MAX_DELAY_MS,
  targetConcurrency: 1,
}

/**
 * Learn one delay per host from latency and block signals.
 */
export class HostThrottle {
  private readonly delays = new Map<string, number>()

  constructor(private readonly options: ThrottleOptions = DEFAULT_THROTTLE) {}

  /**
   * Current delay for a host, seeded at the start delay on first use.
   * @param host - Host name, for example `example.com`.
   * @returns Delay in milliseconds.
   */
  delayFor(host: string): number {
    const existing = this.delays.get(host)
    if (existing !== undefined) return existing
    const seeded = Math.min(Math.max(this.options.startDelayMs, MIN_DELAY_MS), this.options.maxDelayMs)
    this.delays.set(host, seeded)
    return seeded
  }

  /**
   * Feed one finished request back and return the host's new delay.
   * @param host - Host name.
   * @param latencyMs - How long the request took.
   * @param ok - Whether the response was a healthy, non-blocked one.
   * @returns The updated delay in milliseconds.
   */
  record(host: string, latencyMs: number, ok: boolean): number {
    const current = this.delayFor(host)
    const target = Math.max(latencyMs, 0) / Math.max(this.options.targetConcurrency, 1)
    let next = Math.max((current + target) / 2, target)
    if (!ok) next = Math.max(next, current * BLOCK_BACKOFF_FACTOR, current)
    next = Math.min(Math.max(next, MIN_DELAY_MS), this.options.maxDelayMs)
    this.delays.set(host, next)
    return next
  }

  /** Drop every learned delay. */
  reset(): void {
    this.delays.clear()
  }
}

/**
 * Host of an http(s) URL.
 * @param url - Absolute URL.
 * @returns Lowercase host name, or empty when the URL is not http(s).
 */
export function hostOf(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname.toLowerCase() : ''
  } catch {
    return ''
  }
}

/**
 * Decide whether another attempt is allowed after a failed one.
 * @param attempt - Zero-based attempt that just finished.
 * @param maxAttempts - Total attempts allowed, at least 1.
 * @returns Whether to retry.
 */
export function shouldRetry(attempt: number, maxAttempts: number): boolean {
  return attempt + 1 < Math.max(maxAttempts, 1)
}

/**
 * Wait before the next attempt: exponential backoff from the attempt's own delay.
 * @param attempt - Zero-based attempt that just finished.
 * @param currentDelayMs - The host's delay after recording the failure.
 * @returns Delay in milliseconds, capped.
 */
export function retryDelay(attempt: number, currentDelayMs: number): number {
  const base = Math.max(currentDelayMs, MIN_DELAY_MS)
  return Math.min(base * BLOCK_BACKOFF_FACTOR ** Math.max(attempt, 0), MAX_DELAY_MS)
}
