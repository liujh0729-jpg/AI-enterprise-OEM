/**
 * 供需动作分派（设计 §6.4、§4）：把原 `/api/supply/<action>` 的动作路径、查询串与正文
 * 翻译成一次 {@link SupplyService} 调用。
 *
 * 并入生态后不再单独注册 HTTP 路由：世界域统一持有 `webServer`，以 `supply:api`
 * 动作转发到 {@link handleSupplyAction}；独立 `/supply` 页面由生态面板承载，
 * 因此本模块只保留无 IO 的动作分派，不读面板静态文件。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/supply/routes
 */
import type { Context } from '@deepseek-ai/cordis'
import { SupplyError } from './errors.ts'
import { SupplyService } from './service.ts'

/** 动作路径里可能带的旧前缀：`/api/supply/`、`api/supply/` 与开头的 `/` 都去掉。 */
const ACTION_PREFIX = /^\/?(?:api\/supply\/?)?/

/**
 * `supply:api` 的入参：`supplyAction` 是原 `/api/supply` 之后的动作，`query` 是读接口的
 * 查询参数，其余字段都是写接口的正文。`ctx` / `service` 由主线注入：前者创建一次供需服务，
 * 后者复用主线已经持有的实例。
 */
export interface SupplyActionInput {
  /** 动作路径，例如 `market`、`demand/draft`；可带 `?` 查询串。 */
  supplyAction?: unknown
  /** 读接口的查询参数；与 `supplyAction` 自带查询串合并，后者先写入。 */
  query?: unknown
  /** 宿主上下文；省略时必须给 `service`。 */
  ctx?: Context
  /** 已创建的供需服务；主线持有实例时传入以复用（Key 变更仍然每次重新解析）。 */
  service?: SupplyService
  /** 其余字段都是写接口的正文参数。 */
  [key: string]: unknown
}

function text (value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 取本次动作要用的供需服务：优先复用注入的实例，否则按 `ctx` 建一个。
 * @param input - 动作入参。
 * @returns 供需服务。
 */
async function serviceOf (input: SupplyActionInput): Promise<SupplyService> {
  if (input.service) return input.service
  if (input.ctx) return SupplyService.create(input.ctx)
  throw new SupplyError('缺少宿主上下文：supply:api 需要 ctx 或 service', 'CONFIG_INVALID', 500)
}

/**
 * 供需动作入口：供主线接到世界路由的 `supply:api` 动作。
 * @param input - `{ ctx | service, supplyAction, query, ...body }`。
 * @returns 面板展示的业务数据。
 */
export async function handleSupplyAction (input: SupplyActionInput): Promise<unknown> {
  const service = await serviceOf(input)
  const [path, search = ''] = text(input.supplyAction).split('?')
  const action = (path ?? '').replace(ACTION_PREFIX, '')
  const query = new URLSearchParams(search)
  const params = input.query
  if (params && typeof params === 'object' && !Array.isArray(params)) {
    for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
      if (value !== undefined && value !== null && value !== '') query.set(key, text(value))
    }
  }
  const { action: _action, supplyAction: _supplyAction, query: _query, ctx: _ctx, service: _service, ...body } = input
  return dispatchSupplyAction(service, action, query, body)
}

/**
 * 面板动作分派：由世界路由以 `supply:api` 动作调用，参数与原来 `/api/supply` 的查询串/JSON 一致。
 * @param service - 供需服务。
 * @param action - 原 `/api/supply` 之后的路径，例如 `market` 或 `demand/draft`。
 * @param query - 原 GET 查询参数（只有读接口使用）。
 * @param body - 请求体其余字段（只有写接口使用）。
 * @returns 面板展示的业务数据。
 */
export async function dispatchSupplyAction (
  service: SupplyService,
  action: string,
  query: URLSearchParams,
  body: Record<string, unknown>,
): Promise<unknown> {
  if (action === '' || action === 'status') return service.status()
  if (action === 'categories') return service.categories(query.get('direction'))
  if (action === 'market') {
    return service.market({
      direction: query.get('direction'),
      keyword: query.get('keyword'),
      province: query.get('province'),
      city: query.get('city'),
      category: query.get('category'),
      page: query.get('page'),
      pageSize: query.get('pageSize'),
    })
  }
  if (action === 'market/detail') return service.marketDetail(query.get('id'))
  if (action === 'demand/records') return { items: service.records() }
  if (action === 'match/status') return service.matchStatus(query.get('matchRunId'))
  if (action === 'supply/mine') {
    return service.mySupplies({
      status: query.get('status'),
      cursor: query.get('cursor'),
      pageSize: query.get('pageSize'),
    })
  }
  if (action === 'conversations') {
    return service.conversations({
      matchRunId: query.get('matchRunId'),
      cursor: query.get('cursor'),
      pageSize: query.get('pageSize'),
    })
  }
  if (action === 'conversation') return service.conversation(query.get('id'))
  if (action === 'communication/preview') return service.preview(query.get('matchRunId'), query.get('previewVersion'))
  if (action === 'talents') {
    return service.talents({
      keyword: query.get('keyword'),
      province: query.get('province'),
      city: query.get('city'),
      cursor: query.get('cursor'),
      pageSize: query.get('pageSize'),
    })
  }
  if (action === 'demand/draft') return service.createDemand(body)
  if (action === 'demand/discover') return service.discover(body.listingId)
  if (action === 'demand/start-match') return service.startMatch(body.listingId, body.selectedServiceListingIds)
  if (action === 'supply/draft') return service.createSupply(body)
  if (action === 'supply/publish') return service.publishSupply(body.listingId)
  if (action === 'conversation/reply') return service.reply(body.conversationId, body.content)
  if (action === 'communication/create') return service.createPreview(body.matchRunId)
  if (action === 'appearance') return { appearance: await service.setAppearance(body.value) }
  if (action === 'communication/confirm') return service.confirmPreview(body.matchRunId, body.previewVersion)
  throw new SupplyError('接口不存在', 'NOT_FOUND', 404)
}
