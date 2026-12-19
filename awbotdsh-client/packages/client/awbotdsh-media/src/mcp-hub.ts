/**
 * 把本插件的 MCP 端点注册进 MCP Hub。
 *
 * `/api/drama/mcp` 是 JSON-RPC 工具端点（见 api/mcp-endpoint.ts）。这里在 mcp-manager
 * 存在时，以 `awbotdsh-media` 为服务器名注册一个 streamable-http 服务器条目，
 * 让它在 MCP Hub 里可见、可被 Agent 与外部 MCP 客户端调用；插件卸载时条目随之移除。
 *
 * mcp-manager 是可选服务：没有挂载时什么都不做，插件照常加载（不拦截）。
 *
 * @module mcp-hub
 */
import type { Context } from '@deepseek-ai/cordis'
import { LEGACY_DRAMA_API_PREFIX } from './contract/http.js'

/** MCP 服务器名：同时是工具命名空间 `mcp__awbotdsh-media__*` 的前缀。 */
export const MCP_SERVER_NAME = 'awbotdsh-media'

/** MCP 端点路径（相对本机 Web 服务根）。 */
export const MCP_ENDPOINT_PATH = `${LEGACY_DRAMA_API_PREFIX}/mcp`

/** mcp-manager 的最小注册面（只声明本文件用到的部分）。 */
interface McpManagerLike {
  register(name: string, entry: { transport: 'streamable-http'; url: string; toolLoading?: 'eager' | 'on-demand' }): () => void
}

/** 本机 Web 服务的最小面。 */
interface WebServerLike {
  getOrigin(): string
}

/**
 * 注册本插件的 MCP 端点。
 * @param ctx - 插件上下文。
 * @returns 注册器；没有 mcp-manager 或端口尚未绑定时是空操作。
 */
export function registerMediaMcpHub(ctx: Context): () => void {
  const manager = ctx.get('mcpManager', false) as McpManagerLike | undefined
  if (manager === undefined || typeof manager.register !== 'function') return () => undefined
  const server = ctx.get('webServer', false) as WebServerLike | undefined
  let origin: string
  try {
    origin = server?.getOrigin() ?? ''
  } catch {
    // 监听端口还没绑定：注册稍后由管理器重试，这里用一个稳定的占位来源。
    origin = ''
  }
  if (!origin) return () => undefined
  return manager.register(MCP_SERVER_NAME, {
    transport: 'streamable-http',
    url: `${origin}${MCP_ENDPOINT_PATH}`,
    // on-demand：工具很多，按需加载，避免一次性塞进每个会话的提示词。
    toolLoading: 'on-demand',
  })
}
