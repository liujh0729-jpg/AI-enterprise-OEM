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
    messages: () => readMessageCenter(ctx),
    'messages/read': async ({ body }) => {
      await markMessageRead(ctx, strOf(body.id))
      return { read: true }
    },
    'messages/read-all': () => markAllMessagesRead(ctx),
  }
}
