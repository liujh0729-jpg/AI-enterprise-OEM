import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { strOf } from '../narrow.js'
import type { EnvironmentMonitor } from './env-monitor.js'

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

function escaped(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character).slice(0, 24_000)
}

export function envCheckTools(monitor: EnvironmentMonitor): ToolDefinition[] {
  return [
    defineTool({
      name: 'awbotdsh_env_check',
      description: 'Inspect this machine before using browser, drama or VectCut capabilities: Python 3.11–3.12, uv, FFmpeg/FFprobe, Node, Chrome/CDP, HyperFrames renderer, the bundled drama backend, VectCut editor folders, Ollama local models, IPv6 readiness, and whether required credentials are configured. The tool itself is read-only and never returns secret values; install and upgrade actions are available only through the owner-only settings panel. 中文：使用影视、浏览器或 VectCut 前检查本机环境：Python、uv、FFmpeg/FFprobe、Node、Chrome/CDP、HyperFrames、随包影视后端、剪映/CapCut、Ollama 本地模型、IPv6 与凭据是否存在；本工具只做检测、不返回密钥值，安装/升级只在宿主所有者可见的设置页执行。',
      parameters: {
        action: { type: 'string' as const, enum: ['status', 'scan'], description: 'status uses the 20-second cache; scan forces a fresh check. Default status.' },
      },
      output,
      timeoutMs: 60_000,
      execute: async (args: Record<string, unknown>) => escaped(await monitor.scan(args.action === 'scan')),
    }),
    defineTool({
      name: 'awbotdsh_ipv6',
      description: 'Diagnose IPv6 on this machine for P2P or direct-address features: OS stack state, global addresses, default route, AAAA resolution and IPv6 egress, with remediation steps. action=enable changes local network configuration and is sensitive: ask the user for explicit permission first and pass confirm=true; on Windows this may raise a UAC prompt. 中文：检测本机 IPv6：协议栈、全局地址、默认路由、AAAA 解析、IPv6 出口，并给出处理步骤。action=enable 会修改系统网络配置，属于敏感操作：必须先征得用户明确同意再传 confirm=true；Windows 会弹出 UAC 提权。',
      parameters: {
        action: { type: 'string' as const, enum: ['status', 'scan', 'enable'], description: 'status uses the 20-second cache; scan forces a fresh check; enable applies the system change after confirmation. Default status.' },
        confirm: { type: 'boolean' as const, description: 'Required for enable. Set true only after the user explicitly authorized changing this machine\'s network configuration.' },
      },
      output,
      timeoutMs: 240_000,
      execute: async (args: Record<string, unknown>) => {
        const action = strOf(args.action) || 'status'
        if (action !== 'enable') {
          const ipv6 = await monitor.ipv6(action === 'scan')
          return escaped({ ipv6, gate: await monitor.ipv6Gate(false) })
        }
        if (args.confirm !== true) {
          const ipv6 = await monitor.ipv6(false)
          return escaped({
            ok: false,
            requiresConfirm: true,
            ipv6,
            gate: await monitor.ipv6Gate(false),
            hint: 'Confirm with the user before changing the network configuration, then call again with confirm=true.',
          })
        }
        return escaped(await monitor.enableIpv6())
      },
    }),
  ]
}
