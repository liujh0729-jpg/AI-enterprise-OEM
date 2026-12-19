/**
 * 飞书接入路由动作分发：供主控挂到 `/api/intelligent-work/feishu/*`（宿主所有者鉴权由主控负责）。
 *
 * GET：status、audit、auth/poll；POST：config、config/clear、cli/install、cli/upgrade、auth/start、
 * auth/poll、auth/logout、settings、audit/clear、publish/doc、publish/message。
 * 所有分支只返回可 JSON 序列化的对象，不泄露 AppSecret、token 或设备码以外的密钥。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/feishu/routes
 */
import type { FeishuIdentity } from './cli.ts'
import type { FeishuProductKind, FeishuPublishResult } from './products.ts'
import {
  FeishuError,
  type FeishuConfigInput,
  type FeishuLoginStartInput,
  type FeishuService,
} from './service.ts'

/** 产品发布动作的最小服务面（由主控注入真实产品服务）。 */
export interface FeishuProductRouteService {
  publish(input: { what: FeishuProductKind; id: number; title?: string; folderToken?: string }): Promise<FeishuPublishResult>
}

export type FeishuRouteMethod = 'GET' | 'POST'
export type FeishuRouteQuery = URLSearchParams | Record<string, string | string[] | undefined>

function queryValue(query: FeishuRouteQuery | undefined, key: string): string {
  if (!query) return ''
  if (query instanceof URLSearchParams) return query.get(key)?.trim() ?? ''
  const value = query[key]
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return (value[0] ?? '').trim()
  return ''
}

function bodyText(body: Record<string, unknown>, key: string, max = 4000): string {
  const value = body[key]
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function bodyRaw(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  return typeof value === 'string' ? value : ''
}

function bodyIdentity(body: Record<string, unknown>, key: string): FeishuIdentity | undefined {
  const value = body[key]
  return value === 'user' || value === 'bot' ? value : undefined
}

function queryLimit(query: FeishuRouteQuery | undefined): number {
  const raw = queryValue(query, 'limit')
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(200, Math.trunc(parsed)) : 50
}

/** 把 FeishuError（或未知异常）整理成 HTTP 状态与 JSON 错误体，供主控路由回复。 */
export function feishuErrorBody(error: unknown): {
  status: number
  body: { ok: false; code: string; error: string; hint: string; missingScopes: string[] }
} {
  if (error instanceof FeishuError) {
    return { status: error.status, body: error.toJSON() }
  }
  return {
    status: 500,
    body: {
      ok: false,
      code: 'FEISHU_FAILED',
      error: error instanceof Error ? error.message : String(error),
      hint: '请稍后重试；若持续失败请检查飞书接入状态与授权',
      missingScopes: [],
    },
  }
}

function notFound(action: string): FeishuError {
  return new FeishuError('FEISHU_NOT_FOUND', `接口不存在：${action}`, { hint: '查看 feishu 路由动作列表（status/audit/config/auth/cli/settings/publish）', status: 404 })
}

/**
 * 分发一个飞书接入动作。
 * @param service - 飞书接入服务。
 * @param method - HTTP 方法（GET 只读动作，POST 写动作）。
 * @param action - `feishu/` 之后的部分，如 `status`、`auth/start`、`publish/doc`。
 * @param body - POST JSON 体。
 * @param query - 查询参数（GET 的 deviceCode/limit 可从这里取）。
 * @returns 可直接 JSON 序列化的结果对象；校验/白名单/未找到等错误抛出 {@link FeishuError}。
 */
export async function feishuAction(
  service: FeishuService,
  method: FeishuRouteMethod,
  action: string,
  body: Record<string, unknown> = {},
  query?: FeishuRouteQuery,
  products?: FeishuProductRouteService,
): Promise<unknown> {
  if (method === 'GET') {
    if (action === 'status') return await service.status()
    if (action === 'audit') return { entries: await service.audit(queryLimit(query)) }
    if (action === 'auth/poll') {
      const deviceCode = queryValue(query, 'deviceCode')
      return await service.pollLogin(deviceCode || undefined)
    }
    throw notFound(action)
  }
  switch (action) {
    case 'config': {
      const input: FeishuConfigInput = {}
      if (typeof body.appId === 'string') input.appId = body.appId
      if (typeof body.appSecret === 'string') input.appSecret = body.appSecret
      if (typeof body.brand === 'string') input.brand = body.brand
      return await service.saveConfig(input)
    }
    case 'config/clear':
      return await service.clearConfig({ logout: body.logout !== false })
    case 'cli/install':
      return await service.installCli()
    case 'cli/upgrade':
      return await service.upgradeCli({ checkOnly: body.checkOnly === true })
    case 'auth/start': {
      const input: FeishuLoginStartInput = {}
      const domains = body.domains
      if (Array.isArray(domains)) input.domains = domains.filter((item): item is string => typeof item === 'string')
      else if (typeof domains === 'string' && domains.trim()) input.domains = domains.split(',').map(item => item.trim()).filter(Boolean)
      if (body.recommend === true) input.recommend = true
      if (typeof body.scope === 'string' && body.scope.trim()) input.scope = body.scope
      return await service.startLogin(input)
    }
    case 'auth/poll': {
      const deviceCode = bodyText(body, 'deviceCode', 500) || queryValue(query, 'deviceCode')
      return await service.pollLogin(deviceCode || undefined)
    }
    case 'auth/logout':
      return await service.logout()
    case 'settings':
      return await service.saveSettings(body)
    case 'audit/clear':
      await service.clearAudit()
      return { ok: true }
    case 'publish/doc': {
      const folderToken = bodyText(body, 'folderToken', 300)
      const identity = bodyIdentity(body, 'as')
      return await service.publishMarkdownDoc({
        title: bodyText(body, 'title', 200),
        markdown: bodyRaw(body, 'markdown'),
        ...(folderToken ? { folderToken } : {}),
        ...(identity ? { as: identity } : {}),
        ...(body.confirm === true ? { confirm: true } : {}),
        ...(body.dryRun === true ? { dryRun: true } : {}),
      })
    }
    case 'publish/message': {
      const chatId = bodyText(body, 'chatId', 160)
      const userId = bodyText(body, 'userId', 160)
      const identity = bodyIdentity(body, 'as')
      return await service.sendTextMessage({
        ...(chatId ? { chatId } : {}),
        ...(userId ? { userId } : {}),
        text: bodyRaw(body, 'text'),
        ...(identity ? { as: identity } : {}),
        ...(body.confirm === true ? { confirm: true } : {}),
        ...(body.dryRun === true ? { dryRun: true } : {}),
      })
    }
    case 'product/publish': {
      const what = bodyText(body, 'what', 20)
      if (what !== 'word' && what !== 'ppt' && what !== 'excel' && what !== 'memo') {
        throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'what 只能是 word/ppt/excel/memo')
      }
      const id = Math.floor(Number(body.id) || 0)
      if (id <= 0) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'id 必须是正整数')
      if (!products) throw new FeishuError('FEISHU_PRODUCT_UNAVAILABLE', '产品发布服务不可用', { hint: '确认插件已完整启动并启用飞书接入', status: 503 })
      const title = bodyText(body, 'title', 200)
      const folderToken = bodyText(body, 'folderToken', 300)
      return await products.publish({
        what,
        id,
        ...(title ? { title } : {}),
        ...(folderToken ? { folderToken } : {}),
      })
    }
    default:
      throw notFound(action)
  }
}
