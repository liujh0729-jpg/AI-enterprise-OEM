import {
  RPA_ERROR_CODES,
  RpaError,
  type RpaAction,
  type RpaChannel,
  type RpaObservation,
  type RpaRouteInput,
} from './contracts.ts'

const ACTION_WORDS = ['pay', 'purchase', 'checkout', 'delete', 'remove', 'send', 'publish', 'submit', 'authorize', 'grant', 'transfer', 'post']
const TARGET_WORDS = ['pay', 'payment', 'checkout', 'purchase', 'delete', 'send', 'publish', 'submit', 'authorize', 'transfer']
const ACTION_TEXT = ['支付', '付款', '购买', '删除', '发送', '发布', '提交', '授权', '转账', '确认下单']
const TARGET_TEXT = ['支付', '付款', '购买', '删除', '发送', '发布', '提交', '授权', '转账', '下单']
const SENSITIVE_ACTION = new RegExp([ACTION_WORDS.map(word => `\\b${word}\\b`).join('|'), ACTION_TEXT.join('|')].join('|'), 'iu')
const SENSITIVE_TARGET = new RegExp([TARGET_WORDS.map(word => `\\b${word}\\b`).join('|'), TARGET_TEXT.join('|')].join('|'), 'iu')
const FALLBACK_CODES = new Set([
  RPA_ERROR_CODES.noMatch,
  RPA_ERROR_CODES.unsupported,
  'BROWSER_TAB_MISSING',
  'BROWSER_ACTION_FAILED',
  'BROWSER_PAGE_ERROR',
])

/** Detect actions that need an explicit user authorization before dispatch. */
export function isSensitiveAction(action: RpaAction, observation?: RpaObservation): boolean {
  if (action.sensitive === true) return true
  const subject = [action.selector, action.text, action.key, observation?.title, observation?.url]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
  return SENSITIVE_ACTION.test(action.name) || SENSITIVE_TARGET.test(subject)
}

/** Return whether DOM failure may be retried through the visual channel. */
export function allowsVisualFallback(errorCode: string, sensitive: boolean): boolean {
  return !sensitive && FALLBACK_CODES.has(errorCode)
}

/**
 * Select the execution channel without performing side effects.
 * Auto prefers DOM for ordinary browser pages and visual only for an explicitly
 * empty/failed DOM observation or a desktop target.
 */
export function chooseChannel(input: RpaRouteInput): RpaChannel {
  if (input.requested === 'visual') return 'visual'
  if (input.requested === 'dom') return 'dom'
  if (input.targetKind === 'desktop') return 'visual'
  if (!input.desktopAvailable) return 'dom'
  if (input.domFailure !== undefined && allowsVisualFallback(input.domFailure, input.sensitive)) return 'visual'
  return input.domElements > 0 ? 'dom' : 'visual'
}

/**
 * Validate that an action refers to a current observation.
 * A missing snapshot is accepted only when the caller deliberately omitted it;
 * the service observes first in that case. Supplying a stale id always fails.
 */
export function requireCurrentSnapshot(action: RpaAction, observation: RpaObservation): void {
  if (action.snapshotId === undefined || action.snapshotId === '') return
  if (action.snapshotId !== observation.snapshotId) {
    throw new RpaError(
      `The observation ${action.snapshotId} is stale; call awbotdsh_rpa_observe again before acting.`,
      RPA_ERROR_CODES.snapshotStale,
    )
  }
}

/** Require a selector or element index for DOM actions that target an element. */
export function requireDomTarget(action: RpaAction): string {
  if (action.selector !== undefined && action.selector !== '') return action.selector
  if (action.elementIndex !== undefined && Number.isSafeInteger(action.elementIndex) && action.elementIndex >= 0) {
    return String(action.elementIndex)
  }
  throw new RpaError('This DOM action requires a selector or elementIndex.', RPA_ERROR_CODES.targetMissing)
}

/** Require desktop coordinates or an accessibility element. */
export function requireDesktopTarget(action: RpaAction): void {
  if (action.elementId !== undefined && action.elementId !== '') return
  if (action.x !== undefined || action.y !== undefined) {
    if (!Number.isFinite(action.x) || !Number.isFinite(action.y)) {
      throw new RpaError('Desktop coordinates require both x and y.', RPA_ERROR_CODES.targetInvalid)
    }
    return
  }
  throw new RpaError(
    'Desktop actions require elementId from the latest CUA observation, or x/y from its screenshot.',
    RPA_ERROR_CODES.targetMissing,
  )
}

/** Reject a visual action whose observation did not establish a window. */
export function requireVisualWindow(observation: RpaObservation): { appHandle: string; windowId: string } {
  const appHandle = observation.appHandle
  const windowId = observation.windowId
  if (!appHandle || !windowId) {
    throw new RpaError(
      'Visual actions require a desktop app and window. Call awbotdsh_rpa_observe with app and windowId first.',
      RPA_ERROR_CODES.channelUnavailable,
    )
  }
  return { appHandle, windowId }
}
