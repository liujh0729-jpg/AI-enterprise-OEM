/**
 * 新媒体接口能力（Host 半）：平台 API 广场积分通道 + 上游 AIPDD 直连通道的 12 个查询接口。
 *
 * 设置项由插件入口（`awbotdsh-api-link`）的 volatile Config 持有（`billing` / `enabled` / `showCost`，
 * 改完即时生效，不需要重启）；凭据只进本机凭据库，配置文件与设置里只留引用与掩码。
 * 浏览器半通过本插件自己的 `/api/media-api/*` 路由读状态、写设置（仅宿主所有者）。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-settings'
import { createTransport } from './transport.ts'
import { MediaApiService } from './service.ts'
import { bridgeImageEdit, bridgeImageGenerate, type ImageEditInput, type ImageGenerateInput } from './image-bridge.ts'
import { MEDIA_ROUTES } from './catalog.ts'
import { discoveredTool, mediaTools } from './tools.ts'
import type { MediaPreference } from './types.ts'
import { recordOf } from '../core/json.ts'

/** 路由处理器收到的 Peer 作用域（由 WebServer 路由签名派生，不另外引入依赖）。 */
type Peer = Parameters<NonNullable<WebRoute['handler']>>[2]

export const inject = ['tools', 'credentials', 'settings']

/** 装配所需的入口配置子集；命名空间与默认值由门面统一持有。 */
export interface MediaApiEntryConfig {
  /** 通道偏好：auto 或显式通道。 */
  billing: Volatile<MediaPreference>
  /** 接口能力总开关。 */
  enabled: Volatile<boolean>
  /** 是否在每次调用末尾附成本说明。 */
  showCost: Volatile<boolean>
}

function readBody(req: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolveBody) => {
    const request = req as { on(event: string, listener: (chunk: unknown) => void): void }
    let raw = ''
    request.on('data', (chunk) => {
      raw += String(chunk)
      if (raw.length > 256 * 1024) raw = raw.slice(0, 256 * 1024)
    })
    request.on('end', () => {
      try {
        resolveBody(recordOf(JSON.parse(raw || '{}') as unknown))
      } catch {
        resolveBody({})
      }
    })
  })
}

function sendJson(res: unknown, status: number, body: unknown): void {
  const response = res as { writeHead(code: number, headers: Record<string, string>): void; end(data: string): void }
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(JSON.stringify(body))
}

/**
 * 注册接口能力的 Host 侧：工具、设置路由与状态路由。
 * @param ctx - Host context。
 * @param config - 已解析的入口 Config，volatile 字段是实时引用。
 * @param entryId - 插件入口命名空间；设置写入落到这里。
 */
export async function apply(ctx: Context, config: MediaApiEntryConfig, entryId: string): Promise<void> {
  // 本次进程内已注册的发现接口（模板键），避免重复注册同名工具。
  const registered = new Set<string>()
  const service = new MediaApiService(ctx, {
    enabled: () => config.enabled.get(),
    billing: () => config.billing.get(),
    showCost: () => config.showCost.get(),
    write: async (key, value) => {
      const settings = ctx.get('settings')
      if (settings === undefined) throw new Error('设置服务不可用，无法保存接口能力设置')
      await settings.mutate(entryId, [{ op: 'set', path: [key], value }])
    },
  }, createTransport(ctx))
  await service.init()
  ctx.effect(() => () => { void service.dispose() })
  // 配对就绪后异步催一次广场配置同步，避免用户第一次调工具时才知道通道状态。
  ctx.effect(() => ctx.provide('awbotdshMediaApi', {
    status: refresh => service.status(refresh),
    call: (tool: string, platform: unknown, operation: unknown, args: Record<string, unknown>, billing: unknown, signal: AbortSignal) =>
      service.call(tool, platform, operation, args, billing, signal),
    matrix: () => MEDIA_ROUTES.map(route => ({ platform: route.platform, operation: route.operation, path: route.path })),
    imageGenerate: (input: ImageGenerateInput, signal: AbortSignal) => bridgeImageGenerate(ctx, input, signal),
    imageEdit: (input: ImageEditInput, signal: AbortSignal) => bridgeImageEdit(ctx, input, signal),
  }))
  void service.plaza.sync(true).catch(() => undefined)
  for (const definition of mediaTools(service)) {
    ctx.effect(() => ctx.tools.register(definition))
  }
  // 平台目录发现到、本地矩阵没有的接口：同步后动态注册一个工具（同一接口只注册一次）。
  // 发现是增强信息，失败只记日志，不影响内置工具。
  ctx.effect(() => {
    let disposed = false
    void service.status(true).then((view) => {
      if (disposed) return
      const known = new Set(MEDIA_ROUTES.map(route => `${route.platform}:${route.operation}`))
      for (const entry of view.discovered) {
        if (known.has(`${entry.platform}:${entry.operation}`)) continue
        if (registered.has(entry.templateKey)) continue
        registered.add(entry.templateKey)
        ctx.tools.register(discoveredTool(service, entry))
      }
    }).catch(() => undefined)
    return () => { disposed = true }
  })

  // 注入面的子上下文带 webServer（类型面由 dsh-host-webserver 的 Context 声明合并提供）。
  ctx.inject(['webServer'], (child: Context) => {
    // 统一前缀是主路径，旧路径继续挂着：客户端与外部脚本已经在用，改名只会变成故障。
    for (const routePath of ['/api/platform/media-api', '/api/media-api']) child.webServer.register({
      kind: 'prefix',
      path: routePath,
      auth: 'required',
      handler: async (req: IncomingMessage, res: ServerResponse, peer?: Peer) => {
        const url = new URL(req.url || '/', 'http://local')
        const action = url.pathname.slice(routePath.length + 1)
        // 设置写入与平台读取只允许宿主所有者，避免同机访客借道代持凭据。
        if (peer?.principal.kind !== 'owner') {  sendJson(res, 403, { error: '仅宿主所有者可访问该接口' }); return }
        try {
          const data = req.method === 'POST' ? await readBody(req) : {}
          if (action === 'status') sendJson(res, 200, await service.status(url.searchParams.get('fresh') === '1'))
          else if (action === 'calls') sendJson(res, 200, { calls: service.recentCalls() })
          else if (action === 'settings') sendJson(res, 200, await service.setSetting(data.key, data.value))
          else {  sendJson(res, 404, { error: '接口不存在' }); return }
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) }); return
        }
      },
    })
  })
  ctx.logger.info('新媒体接口能力已启用：media_* 工具（默认通道可在「设置 → 接口能力」于平台积分与 AIPDD 直连之间切换）')
}
