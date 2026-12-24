/**
 * 桌面软件 harness 的 HTTP 面：一个入口 `/api/drama/harness`，按 `op` 分发。
 *
 * - `apps`：探测本机可被 Agent 操作的桌面软件；
 * - `obs-collections`：列出 OBS 场景集合文件；
 * - `obs-scenes`：读取一份场景集合的场景/来源（只读）；
 * - `obs-edit`：对一份场景集合执行恰好一个修改并保存。
 *
 * 领域逻辑全在 `CreationService.harness()`（app 层）之后，本文件只做参数收窄与
 * 状态码映射，不直接 import 领域实现（ARCHITECTURE §2 单向依赖）。
 */
import type { ServerResponse } from 'node:http'
import type { ApiContext } from './http.js'
import { harnessParams, httpStatusOf, OBS_EDIT_ACTIONS, UnknownOpError } from '../app/harness-service.js'

const { finiteNumber, jsonObject, nonEmptyString, oneOf, flagOf } = harnessParams

export function registerHarnessRoutes (api: ApiContext): void {
  const { send, service } = api
  const runOp = async (op: string, body: Record<string, unknown>, url: URL): Promise<unknown> => {
    const harness = service.harness()
    const pick = (key: string): unknown => body[key] ?? url.searchParams.get(key) ?? undefined
    switch (op) {
      case 'apps':
        return { apps: await harness.apps() }
      case 'obs-collections':
        return await harness.obsCollections()
      case 'comfyui-status':
        return await harness.comfyuiStatus()
      case 'obs-scenes': {
        const scene = pick('scene')
        return await harness.obsScenes(
          nonEmptyString(pick('collection'), 'collection', { maxLength: 240 }),
          scene === undefined ? undefined : nonEmptyString(scene, 'scene', { maxLength: 240 }),
        )
      }
      case 'obs-edit': {
        const action = oneOf(body.action, OBS_EDIT_ACTIONS, 'action')
        const value = body.value
        return await harness.obsEdit({
          collection: nonEmptyString(body.collection, 'collection', { maxLength: 240 }),
          action,
          ...body.scene === undefined ? {} : { scene: nonEmptyString(body.scene, 'scene', { maxLength: 240 }) },
          ...body.source === undefined ? {} : { source: nonEmptyString(body.source, 'source', { maxLength: 240 }) },
          ...body.filter === undefined ? {} : { filter: nonEmptyString(body.filter, 'filter', { maxLength: 240 }) },
          ...body.settings === undefined ? {} : { settings: jsonObject(body.settings, 'settings') },
          ...value === undefined ? {} : { value: action === 'set-volume' ? finiteNumber(value, 'value', { min: 0, max: 20 }) : value },
          ...body.force === undefined ? {} : { force: flagOf(body.force, 'force') },
        })
      }
      default:
        throw new UnknownOpError(`op 只能是 apps / obs-collections / obs-scenes / obs-edit，收到 ${JSON.stringify(op)}`)
    }
  }
  const opOf = (body: Record<string, unknown>, url: URL): string => {
    const fromBody = api.text(body.op)
    return fromBody !== '' ? fromBody : (url.searchParams.get('op') ?? '')
  }
  const answer = async (res: ServerResponse, task: () => Promise<unknown>): Promise<void> => {
    try {
      send(res, 200, await task())
    } catch (error) {
      send(res, httpStatusOf(error), { ok: false, error: { message: error instanceof Error ? error.message : String(error) } })
    }
  }
  api.get('harness', async (_req, res, url) => { await answer(res, () => runOp(opOf({}, url), {}, url)) })
  api.postJson('harness', async (_req, res, url, body) => { await answer(res, () => runOp(opOf(body, url), body, url)) })
}
