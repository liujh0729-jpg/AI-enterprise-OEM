import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Browser surface selected for one RPA operation. */
export type RpaBrowserKind = 'managed'
/** Execution channel selected for one RPA operation. */
export type RpaChannel = 'dom' | 'visual'
/** One target an RPA operation can address. */
export type RpaTarget =
  | {
    readonly kind: 'browser'
    readonly browser: RpaBrowserKind | 'auto'
    readonly profileId?: string | undefined
    readonly targetId?: string | undefined
  }
  | {
    readonly kind: 'desktop'
    readonly app: string
    readonly windowId?: string | undefined
    readonly appHandle?: string | undefined
  }

/** Closed action set exposed to the model through the unified RPA tools. */
export type RpaActionName = 'click' | 'type' | 'press' | 'scroll' | 'drag' | 'select' | 'check' | 'wait'

/** One action accepted by the unified RPA tool. */
export interface RpaAction {
  readonly name: RpaActionName
  readonly selector?: string | undefined
  readonly elementId?: string | undefined
  readonly elementIndex?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly relative?: boolean | undefined
  readonly text?: string | undefined
  readonly key?: string | undefined
  readonly direction?: 'up' | 'down' | 'left' | 'right' | undefined
  readonly amount?: number | undefined
  readonly fromX?: number | undefined
  readonly fromY?: number | undefined
  readonly toX?: number | undefined
  readonly toY?: number | undefined
  readonly snapshotId?: string | undefined
  readonly checked?: boolean | undefined
  readonly pressEnter?: boolean | undefined
  readonly clearFirst?: boolean | undefined
  readonly gone?: boolean | undefined
  readonly visible?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly sensitive?: boolean | undefined
}

/** One element in a DOM snapshot. */
export interface RpaDomElement {
  readonly index: number
  readonly tag: string
  readonly type?: string | undefined
  readonly text?: string | undefined
  readonly selector: string
  readonly placeholder?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly href?: string | undefined
  readonly value?: string | undefined
  readonly checked?: boolean | undefined
  readonly disabled?: boolean | undefined
}

/** One normalized observation returned before an action. */
export interface RpaObservation {
  readonly channel: RpaChannel
  readonly target: RpaTarget
  readonly snapshotId: string
  readonly url?: string | undefined
  readonly title?: string | undefined
  readonly text?: string | undefined
  readonly elements?: readonly RpaDomElement[] | undefined
  readonly appHandle?: string | undefined
  readonly windowId?: string | undefined
  readonly windows?: readonly Record<string, unknown>[] | undefined
  readonly screenshot?: RpaScreenshot | undefined
  readonly truncated?: boolean | undefined
  readonly visualReady?: boolean | undefined
  readonly note?: string | undefined
}

/** One screenshot result, stored on disk and optionally admitted as an attachment. */
export interface RpaScreenshot {
  readonly path: string
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
  readonly bytes: number
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly attachment?: Record<string, unknown> | undefined
}

/** Result of one action plus the optional post-action observation. */
export interface RpaActionResult {
  readonly channel: RpaChannel
  readonly target: RpaTarget
  readonly action: RpaActionName
  readonly result?: Record<string, unknown> | undefined
  readonly observation?: RpaObservation | undefined
  readonly fallback?: 'visual-required' | undefined
  readonly note?: string | undefined
}

/** Runtime facts used by the channel router. */
export interface RpaRouteInput {
  readonly requested: 'auto' | 'dom' | 'visual'
  readonly targetKind: 'browser' | 'desktop'
  readonly domElements: number
  readonly domFailure?: string | undefined
  readonly desktopAvailable: boolean
  readonly sensitive: boolean
}

/** Stable codes surfaced to the model and the settings UI. */
export const RPA_ERROR_CODES = {
  targetMissing: 'RPA_TARGET_MISSING',
  targetInvalid: 'RPA_TARGET_INVALID',
  channelUnavailable: 'RPA_CHANNEL_UNAVAILABLE',
  snapshotStale: 'RPA_SNAPSHOT_STALE',
  noMatch: 'RPA_NO_MATCH',
  confirmationRequired: 'RPA_CONFIRMATION_REQUIRED',
  unknownOutcome: 'RPA_UNKNOWN_OUTCOME',
  actionFailed: 'RPA_ACTION_FAILED',
  unsupported: 'RPA_ACTION_UNSUPPORTED',
} as const

/** A typed RPA failure with an actionable, stable code. */
export class RpaError extends HarnessError {
  constructor(message: string, code: string = RPA_ERROR_CODES.actionFailed, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'RpaError'
  }
}

/** Return whether a value is a plain JSON object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read one quoted field from a record. */
export function textField(value: Record<string, unknown>, key: string): string {
  const field = value[key]
  return typeof field === 'string' ? field : ''
}

/** Read one integer field from a record. */
export function integerField(value: Record<string, unknown>, key: string): number | undefined {
  const field = value[key]
  return typeof field === 'number' && Number.isSafeInteger(field) ? field : undefined
}

/** Read one boolean field from a record. */
export function booleanField(value: Record<string, unknown>, key: string): boolean | undefined {
  const field = value[key]
  return typeof field === 'boolean' ? field : undefined
}

/** Clamp one screenshot-relative thousandth coordinate. */
export function relativeCoordinate(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const rounded = Math.round(value)
  return rounded < 0 ? 0 : rounded > 999 ? 999 : rounded
}

/** Clamp one absolute screenshot pixel coordinate. */
export function pixelCoordinate(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return Math.floor(value)
}
