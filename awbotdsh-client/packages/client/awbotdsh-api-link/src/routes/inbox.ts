/**
 * Inbox actions: the message center snapshot, read receipts and feedback.
 */
import { strOf } from '../core/json.ts'
import { markAllMessagesRead, markMessageRead, readMessageCenter } from '../inbox/messages.ts'
import type { RouteDeps, RouteTable } from './types.ts'

/** `/api/platform/link` messages* and feedback-send actions. */
export function inboxRoutes(deps: RouteDeps): RouteTable {
  const { ctx, store } = deps
  return {
    'feedback-send': ({ body }) => store.suggest(body.module, body.content, body.clientRequestId),
    'error-report': ({ body }) => store.reportError(body),
    // 只返回绑定布尔、待上报数量与脱敏队列，不泄漏令牌和平台地址。
    'error-report-status': () => {
      const binding = store.errorReporter.binding()
      return { bound: binding.bound, pending: store.errorReporter.pendingCount(), queued: store.errorReporter.pending() }
    },
    'error-fix-request': ({ body }) => store.requestFix(body),
    messages: () => readMessageCenter(ctx),
    'messages/read': async ({ body }) => {
      await markMessageRead(ctx, strOf(body.id))
      return { read: true }
    },
    'messages/read-all': () => markAllMessagesRead(ctx),
  }
}
