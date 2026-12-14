/**
 * MCP 网关的组合点：harness 的 mcp-server 只在这里接入。
 *
 * `path` 与 `consent` 是原 awbotdsh-mcp 的用户可见配置，合并后仍必须可配，
 * 由门面解析后显式传进来；命名空间搬迁见 platform/store 的读旧兜底。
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

/**
 * 决定 MCP 挂载参数。
 *
 * 只在这一次装配里优先取搬迁值：`path` / `consent` 是挂载时读一次的静态项，
 * 而 volatile 引用要到配置重载才更新，同 tick 直接读会让自定义过端点的用户
 * 整个会话都挂在默认 `/mcp` 上。
 * @param migrated - 本次搬迁实际写入的值。
 * @param fallback - 本插件 Config 的当前引用值。
 * @returns 挂载配置。
 */
export function resolveMountConfig(
  migrated: Record<string, unknown>,
  fallback: { path: string; consent: string },
): McpMountConfig {
  return {
    path: typeof migrated.path === 'string' && migrated.path !== '' ? migrated.path : fallback.path,
    consent: typeof migrated.consent === 'string' && migrated.consent !== '' ? migrated.consent : fallback.consent,
  }
}
