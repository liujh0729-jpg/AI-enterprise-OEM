/**
 * MCP 网关的组合点：harness 的 mcp-server 只在这里接入。
 *
 * `path` 与 `consent` 是用户可见配置，由门面解析后显式传进来。
 */
import type { Context } from '@deepseek-ai/cordis'
import { apply, Config, inject } from '@deepseek-ai/dsh-mcp-server'

/** MCP 挂载配置。 */
export type McpMountConfig = {
  /** 本地 MCP 端点路径。 */
  readonly path: string
  /** 外部客户端调用工具时的授权方式。 */
  readonly consent: string
}

/**
 * 把 MCP 服务挂成子 fiber。
 * @param ctx - 本插件的 context。
 * @param config - 已解析的挂载配置。
 */
export function mountMcp(ctx: Context, config: McpMountConfig): void {
  ctx.plugin({ name: 'awbotdsh-mcp', inject, Config, apply }, config as never)
}

