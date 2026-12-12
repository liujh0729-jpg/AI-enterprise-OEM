import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { createPanelHost } from '@aipdd/dsh-awbotdsh-host-kit'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { SupplyError } from './errors.ts'
import type { SupplyService } from './service.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

// host-kit 只认 `panel/panel.html`，而供需面板是小世界面板目录下的 `supply.html`；
// 这里只用它的响应头与所有者检查，静态文件按 panel/supply/ 自行读取。
// 源码入口在 src/supply/，打包后是单文件 lib/index.js，两者的包根深度不同；
// 从入口往上找真实存在的 panel/，运行方式无关。
export function packageRootOf (entry: string): URL {
  let current = new URL('.', entry)
  for (let depth = 0; depth < 4; depth++) {
    if (existsSync(new URL('panel/supply.html', current))) return current
    current = new URL('../', current)
  }
  return new URL('../', entry)
}

const PACKAGE_ROOT = packageRootOf(import.meta.url)

const host = createPanelHost({
  packageRoot: PACKAGE_ROOT,
  staticFiles: ['panel.css', 'locales.js', 'app.js', 'icon.svg'],
  csp: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'",
})
const { staticFiles: STATIC_FILES } = host
const SUPPLY_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'"
const SUPPLY_PANEL = new URL('panel/supply.html', PACKAGE_ROOT)
// host.sendJson 是宿主对象上的箭头实现，这里包一层闭包转发，避免解构未绑定方法
const send = (res: ServerResponse, status: number, body: unknown): void => { host.sendJson(res, status, body) }

export function registerSupplyRoutes (ctx: Context): void {
  const guard = (res: ServerResponse, peer: Peer): boolean => {
    if (host.isOwner(peer)) return true
    send(res, 403, { code: 'FORBIDDEN', error: '仅宿主所有者可访问「供需服务」' })
    return false
  }

  const panel: Handler = async (req, res, peer) => {
    if (!guard(res, peer)) return
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, { code: 'METHOD_NOT_ALLOWED', error: '不支持的方法' })
      return
    }
    const html = await readFile(SUPPLY_PANEL, 'utf8')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'content-security-policy': SUPPLY_CSP,
    })
    res.end(req.method === 'HEAD' ? '' : html)
  }

  const statics: WebRoute[] = STATIC_FILES.map(name => ({
    kind: 'exact',
    path: `/supply-panel/${name}`,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (!guard(res, peer)) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(res, 405, { code: 'METHOD_NOT_ALLOWED', error: '不支持的方法' })
        return
      }
      // host-kit 固定从 packageRoot 读 `panel/<name>` 或根 `icon.svg`；供需资源都在 panel/supply/ 下，
      // 因此按文件类型读一次再复用它的响应头写出。
      const target = new URL(`panel/supply/${name}`, PACKAGE_ROOT)
      const type = name.endsWith('.js') ? 'text/javascript; charset=utf-8'
        : name.endsWith('.css') ? 'text/css; charset=utf-8'
          : 'image/svg+xml'
      host.sendFile(res, 200, type, req.method === 'HEAD' ? '' : await readFile(target))
    },
  }))

  const routes: WebRoute[] = [
    { kind: 'exact', path: '/supply', auth: 'required', handler: panel },
    { kind: 'exact', path: '/supply/settings', auth: 'required', handler: panel },
    ...statics,
  ]
  for (const route of routes) ctx.effect(() => ctx.webServer.register(route))
}

/**
 * 面板动作入口：由小世界单一路由以 `supply:api` 动作分派，参数与原来 `/api/supply` 的查询串/JSON 一致。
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

