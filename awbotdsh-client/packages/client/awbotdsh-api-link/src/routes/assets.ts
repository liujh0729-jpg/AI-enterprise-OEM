/**
 * Digital-asset actions. The service is optional (it only exists once the Host
 * provides the `digitalAssets` config), so a missing service fails with the
 * same 400 message as before; an unknown sub-path keeps the original 404.
 */
import { strOf } from '../core/json.ts'
import type { AssetsService } from '../assets/service.ts'
import { ROUTE_NOT_FOUND, type RouteDeps, type RouteHandler } from './types.ts'

/** Action prefix owned by this module. */
export const ASSETS_ACTION_PREFIX = 'assets/'

/**
 * Resolve one `assets/<sub>` action.
 *
 * Returns {@link ROUTE_NOT_FOUND} for an unknown sub-path so the router can
 * answer 404 without guessing, and throws for a missing service so the router
 * answers 400 (the historical behaviour for `assets/*` without config).
 */
export function resolveAssetsAction(deps: RouteDeps, sub: string): RouteHandler | typeof ROUTE_NOT_FOUND {
  const { assetsService: service, ctx, runAsJob } = deps
  if (!service) throw new Error('数字资产配置未就绪')
  const serviceOf = (): AssetsService => service
  const actions: Record<string, RouteHandler> = {
    status: () => serviceOf().status(),
    local: async () => ({ items: await serviceOf().listLocal() }),
    root: ({ body }) => serviceOf().saveRoot(body.root),
    cloud: async ({ body }) => {
      const cloudQuery: { source?: unknown; type?: string; keyword?: string } = { source: body.source }
      if (strOf(body.type)) cloudQuery.type = strOf(body.type)
      if (strOf(body.keyword)) cloudQuery.keyword = strOf(body.keyword)
      return await serviceOf().listCloud(cloudQuery)
    },
    source: ({ body }) => serviceOf().setCloudSource(body.source),
    oss: ({ body }) => serviceOf().saveOss(body.provider, body),
    test: ({ body }) => serviceOf().testCloud(body.provider),
    upload: ({ body }) => serviceOf().upload(body, body.target),
    share: ({ body }) => serviceOf().share(body),
    delete: ({ body }) => serviceOf().deleteCloud(body),
    read: ({ body }) => serviceOf().readLocal(body),
    p2p: ({ body }) => serviceOf().setP2PEnabled(body.enabled),
    'p2p-search': ({ body }) => serviceOf().searchP2P(body.keyword),
    'p2p-download': ({ body }) => runAsJob(ctx, {
      kind: 'assets', label: `P2P 下载 ${strOf(body.fileSha256).slice(0, 12)}`,
      run: async ({ progress }) => {
        progress('连接做种节点…')
        return await serviceOf().downloadP2P(body, (done, total) => { progress(`分片 ${String(done)}/${String(total)}`) })
      },
    }),
  }
  return actions[sub] ?? ROUTE_NOT_FOUND
}
