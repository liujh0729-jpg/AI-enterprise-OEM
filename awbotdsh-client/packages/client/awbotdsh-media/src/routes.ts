import type { Context } from '@deepseek-ai/cordis'
import type { CreationService } from './service.js'
import { registerAssetRoutes } from './api/asset-routes.js'
import { registerGenerationRoutes } from './api/generation-routes.js'
import { registerHarnessRoutes } from './api/harness-routes.js'
import { registerReverseRoutes } from './api/reverse-routes.js'
import { createApiContext } from './api/http.js'
import { registerModelRoutes } from './api/model-routes.js'
import { registerProjectRoutes } from './api/project-routes.js'
import { registerStageRoutes } from './api/stage-routes.js'
import { registerGarmentRoutes } from './api/garment-routes.js'
import { registerSystemRoutes } from './api/system-routes.js'
import { registerCreationV1Routes } from './api/v1-routes.js'
import { registerAipddCutRoutes } from './api/aipddcut-routes.js'
import { createMcpHandler } from './api/mcp-endpoint.js'
import { dramaTools } from './tools.js'
import { aipddcutTools } from './tools/aipddcut/tools.js'

/**
 * 注册创作插件的全部 HTTP 路由。对外契约不变：`/drama*` 面板与静态资源、
 * `/drama-media`、`/drama-asset` 文件响应，以及 `/api/drama` 单前缀的 action 分发。
 *
 * 这里只创建一次 HTTP 上下文（面板宿主、请求体上限、媒体响应与分发注册表），
 * 再按领域交给各注册函数；`/api/drama` 最后挂载，路由顺序与拆分前一致。
 * `/api/creation/v1` 是独立的只读前缀（`api/v1-routes.ts`），不参与 action 分发。
 */
export function registerRoutes(ctx: Context, service: CreationService): void {
  const api = createApiContext(ctx, service, new URL('../', import.meta.url))
  // MCP 端点的处理器在组合根构造：工具表是根级 `tools.ts` 的职责；
  // 剪映/AIPDDCut 工具一并暴露，外部 MCP 客户端可完整驱动剪辑自动化。
  registerSystemRoutes(api, createMcpHandler(() => [...dramaTools(service), ...aipddcutTools(service.aipddcutToolBridge())]))
  registerAssetRoutes(api)
  registerProjectRoutes(api)
  registerStageRoutes(api)
  registerGarmentRoutes(api)
  registerGenerationRoutes(api)
  registerModelRoutes(api)
  registerAipddCutRoutes(api)
  registerHarnessRoutes(api)
  registerReverseRoutes(api)
  registerCreationV1Routes(api)
  api.mount()
}
