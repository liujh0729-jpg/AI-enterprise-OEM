/**
 * 桌面软件 harness 的 agent 工具：能力发现。
 *
 * 发现工具让 agent 先知道这台机器能操作什么、缺什么、怎么装，再选择具体应用工具；
 * 应用专属的工具由各自的适配器注册（ComfyUI、OBS 场景集合等）。
 *
 * @module harness/tools
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { DESKTOP_APPS } from './apps.js'
import { discoverApps, formatDiscovery } from './discovery.js'

const output = {
  schema: { type: 'string' } as const,
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
} as const

/**
 * 构造 harness 的通用工具定义。
 * @returns 可直接 `ctx.tools.register` 的工具定义。
 */
export function harnessTools (): ToolDefinition[] {
  return [
    defineTool({
      name: 'desktop_apps',
      description: '列出这台电脑上可被 Agent 操作的桌面软件，以及每个是否可用、版本、缺失时的安装方法。只探测本机（可执行文件与本地服务），不联网、不读取任何凭据值。'
        + ' List the desktop apps an agent can operate on this computer, with availability, version and install hints for missing ones. Probes only this machine (executables and local services); no network and no credential values.',
      parameters: {
        group: { type: 'string', enum: ['creation', 'editing', 'office', 'development'], description: '只看某一分组（可选）' },
      },
      output,
      async execute (args: Record<string, unknown>) {
        const group = typeof args.group === 'string' ? args.group : ''
        const selected = group === '' ? DESKTOP_APPS : DESKTOP_APPS.filter(app => app.group === group)
        if (selected.length === 0) return `没有分组为「${group}」的应用`
        const probes = await discoverApps(selected)
        return formatDiscovery(selected, probes)
      },
    }),
  ]
}
