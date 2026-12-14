/**
 * Mobile direct-link actions: pairing code, paired peers, outbox and the
 * pending host claims that a phone asks the desktop to accept.
 *
 * Downstream messages become board tasks so "My Tasks" mirrors what was sent
 * to the phone; the assembly owns the settle timer.
 */
import { strOf } from '../core/json.ts'
import type { RouteDeps, RouteTable } from './types.ts'

/** `/api/platform/link` direct-* actions. */
export function mobileRoutes(deps: RouteDeps): RouteTable {
  const { board, ctx, directLink, phoneBridge } = deps
  return {
    'direct-code': () => directLink.code(),
    'direct-peers': () => ({ list: directLink.list() }),
    'direct-revoke': ({ body }) => ({ revoked: directLink.revoke(strOf(body.id)) }),
    'direct-send': ({ body }) => {
      const message = directLink.enqueue(strOf(body.id), strOf(body.text))
      const task = board.create({ title: message.text.slice(0, 60), detail: message.text, sourceLabel: '发给手机', commandCode: message.id })
      deps.watchPhoneTask(message.id, task.id)
      ctx.logger.info(`电脑下发手机消息：${message.id}（${String(message.text.length)} 字）`)
      if (directLink.list().length === 1) phoneBridge.publish(message)
      else ctx.logger.info('多台手机在线：本条消息只进目标手机的 outbox，等它轮询取走')
      return message
    },
    'direct-messages': ({ body }) => ({ list: directLink.messages(strOf(body.id)) }),
    'direct-signal-send': ({ body }) => directLink.enqueueSignal(strOf(body.id), body.kind, body.body),
    'direct-signal-take': ({ body }) => ({ list: directLink.takeSignals(strOf(body.id)) }),
    'direct-rtc': ({ body }) => directLink.statusRtc(strOf(body.id)),
    'direct-claims': () => ({ list: directLink.listClaims() }),
    'direct-claim-accept': async ({ body }) => await deps.acceptHostClaim(directLink, deps.store, strOf(body.id)),
    'direct-claim-reject': ({ body }) => ({ dropped: directLink.dropClaim(strOf(body.id)) }),
  }
}
