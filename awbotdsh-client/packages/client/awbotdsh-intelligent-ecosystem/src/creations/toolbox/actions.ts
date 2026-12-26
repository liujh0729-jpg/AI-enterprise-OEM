/**
 * 创作工具箱的 REST 动作分发：`creation/toolbox/*`。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/toolbox/actions
 */
import type { CreationActionContext } from '../actions.ts'
import { CreationToolbox } from './service.ts'

function bodyRecord (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * 分发创作工具箱动作。
 * @returns 命中时返回结果；未命中返回 `undefined`。
 */
export async function creationToolboxAction (ctx: CreationActionContext): Promise<unknown> {
  const { service, method, action, body, query } = ctx
  const toolbox = new CreationToolbox(service)
  if (method === 'GET') {
    if (action === 'toolbox/catalog') return toolbox.catalog()
    if (action === 'toolbox/tool') return toolbox.get(query.get('kind'))
    return undefined
  }
  if (action === 'toolbox/run') {
    const kind = body.kind
    return toolbox.run(kind, bodyRecord(body.input !== undefined ? body.input : body.params))
  }
  return undefined
}
