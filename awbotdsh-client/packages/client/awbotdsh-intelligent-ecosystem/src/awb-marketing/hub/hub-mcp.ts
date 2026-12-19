/**
 * MCP：把 hub-mcp-tools.ts 的工具面默认注册到宿主 MCP Hub（ctx.mcpManager）。
 *
 * - 同名 server 已存在时跳过（幂等），不写用户配置；随插件生命周期注销。
 * - 工具数据直接读本卡片的本地库，不经过面板接口。
 * - 宿主未提供 mcpManager 时安静跳过（MCP Hub 需要对应插件）。
 */
import type { HubDeps, HubModule } from './hub.ts'
import { callHubMcpTool, createHubMcpHandlers, HUB_MCP_TOOLS, registerHubMcpServer, type HubMcpSource, type McpManagerLike } from './hub-mcp-tools.ts'

/** 由 MarketingService 提供的本地数据读取面。 */
export interface McpDataBridge extends HubMcpSource {}

export function createMcpModule (data: McpDataBridge): HubModule {
  return {
    name: 'mcp',
    actions: ['mcp'],
    setup: async (deps: HubDeps) => {
      // 设置里关掉 MCP 时不再默认注册（仍可通过 MCP Hub 手动添加）。
      const settings = deps.settings().hub as Record<string, unknown> | undefined
      if (settings && settings.mcpEnabled === false) return
      const manager = deps.ctx.get('mcpManager') as McpManagerLike | undefined
      const dispose = registerHubMcpServer(manager, createHubMcpHandlers(async () => data))
      if (dispose) deps.ctx.effect(() => dispose, '新媒体矩阵运营：注销 MCP server')
    },
    read: async () => ({ tools: HUB_MCP_TOOLS }),
    write: async (_deps, action, body) => {
      // 随包 stdio MCP server（runtime/mcp/hub-mcp）经 /api/marketing/hub/mcp/<tool> 调到这里：
      // 与宿主进程内的 MCP 工具共用同一份工具定义与数据面，不做任何外部网络调用。
      if (action !== 'mcp/call') throw new Error('接口不存在')
      const name = String(body.name || '')
      const args = body.args && typeof body.args === 'object' ? body.args as Record<string, unknown> : {}
      if (!HUB_MCP_TOOLS.some(tool => tool.name === name)) throw new Error(`未知工具：${name}`)
      return callHubMcpTool(createHubMcpHandlers(async () => data), name, args)
    },
  }
}
