/**
 * Task-board actions. A local board plus the phone/platform wrapping lives in
 * the tasks and account domains; here we only map the wire fields.
 */
import { strOf } from '../core/json.ts'
import { statusOf } from '../tasks/board.ts'
import type { RouteDeps, RouteTable } from './types.ts'

/** `/api/platform/link` tasks* actions. */
export function taskRoutes(deps: RouteDeps): RouteTable {
  const { board } = deps
  return {
    tasks: () => ({ list: board.list() }),
    'tasks/create': ({ body }) => board.create({
      title: strOf(body.title), detail: strOf(body.detail), sourceLabel: strOf(body.sourceLabel),
    }),
    'tasks/update': ({ body }) => {
      const patchStatus = statusOf(body.status)
      return board.update(strOf(body.id), {
        title: strOf(body.title), detail: strOf(body.detail),
        ...(patchStatus !== undefined ? { status: patchStatus } : {}),
      })
    },
    'tasks/cancel': ({ body }) => {
      deps.closeUserTask(strOf(body.id))
      return { closed: true }
    },
    // 本地办结云端任务：回写平台状态后再更新本地镜像。
    'tasks/settle': ({ body }) => {
      const status = strOf(body.status) === 'failed' ? 'failed' : 'done'
      deps.settleUserTask(strOf(body.id), status, strOf(body.text))
      return { settled: true, status }
    },
  }
}
