import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { strOf } from '../core/json.js'
import type { EnvironmentMonitor } from './monitor.js'

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

function escaped(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character).slice(0, 24_000)
}

const INSTALLABLE = ['node', 'python', 'uv', 'ffmpeg', 'yt-dlp', 'hyperframes', 'ollama', 'git', 'android-jdk', 'android-sdk', 'android-emulator', 'flutter', 'wechat-devtools'] as const

export function envCheckTools(monitor: EnvironmentMonitor): ToolDefinition[] {
  return [
    defineTool({
      name: 'awbotdsh_env_check',
      description: 'Inspect this machine before using browser, drama, AIPDDCut or coding capabilities: Python 3.11–3.12, uv, FFmpeg/FFprobe, Node, Chrome/CDP, HyperFrames renderer, the bundled drama backend, AIPDDCut editor draft folders and the Jianying/CapCut app, ComfyUI service, Blender (blockout/3D preview), Ollama local models, IPv6 readiness, coding toolchain (Git, JDK, Android SDK/emulator, WeChat DevTools, Flutter), and whether required credentials are configured. Missing third-party apps are reported with an official download link; this tool never installs them. The tool itself is read-only and never returns secret values. 中文：使用影视、浏览器、AIPDDCut 或编程能力前检查本机环境：Python、uv、FFmpeg/FFprobe、Node、Chrome/CDP、HyperFrames、随包影视后端、剪映/CapCut 草稿目录与客户端程序、ComfyUI 服务、Blender（白模/3D 预演）、Ollama 本地模型、IPv6、编程工具链（Git、JDK、Android SDK/模拟器、微信开发者工具、Flutter）与凭据是否存在；缺失的第三方软件只给官方下载链接、不代为安装；本工具只做检测、不返回密钥值。',
      parameters: {
        action: { type: 'string' as const, enum: ['status', 'scan'], description: 'status uses the 20-second cache; scan forces a fresh check. Default status.' },
      },
      output,
      timeoutMs: 60_000,
      execute: async (args: Record<string, unknown>) => escaped(await monitor.scan(args.action === 'scan')),
    }),
    defineTool({
      name: 'awbotdsh_env_install',
      description: 'Install or upgrade one local environment component (node, python, uv, ffmpeg, yt-dlp, hyperframes, ollama, git, android-jdk, android-sdk, android-emulator, flutter, wechat-devtools) and return a fresh environment report. android-sdk downloads the official Android command-line tools, installs platform-tools/platforms/build-tools and accepts the SDK licenses; android-emulator needs the SDK (installed first when missing), adds the emulator and a Google APIs system image, and creates an awbotdsh AVD. wechat-devtools installs the official Stable Windows build and raises a UAC prompt. Installing changes this machine, so first run awbotdsh_env_check, explain the missing items to the user, and call this tool with confirm=true only after the user explicitly agrees for each item. 中文：安装或升级本机环境组件（node、python、uv、ffmpeg、yt-dlp、hyperframes、ollama、git、android-jdk、android-sdk、android-emulator、flutter、wechat-devtools），安装后返回最新检测报告。android-sdk 下载官方 Android 命令行工具，安装 platform-tools/platforms/build-tools 并接受 SDK 许可证；android-emulator 依赖 SDK（缺失时先装 SDK），再装 emulator 与 Google APIs 系统镜像并创建 awbotdsh AVD。wechat-devtools 安装官方 Windows 稳定版，会弹出 UAC 管理员授权。安装会改动本机环境：先调用 awbotdsh_env_check 检测，并把缺失项与安装内容告诉用户，逐项取得用户明确同意后再以 confirm=true 调用。',
      parameters: {
        id: { type: 'string' as const, enum: [...INSTALLABLE], description: 'Component to install or upgrade. ffprobe is provided by the ffmpeg package.' },
        confirm: { type: 'boolean' as const, description: 'Set true only after the user explicitly agreed to install this component on this machine.' },
      },
      output,
      timeoutMs: 45 * 60_000,
      execute: async (args: Record<string, unknown>) => {
        const id = strOf(args.id).trim()
        if (args.confirm !== true) {
          const report = await monitor.scan(false)
          return escaped({
            ok: false,
            requiresConfirm: true,
            missing: report.items
              .filter(row => row.status !== 'ok')
              .map(row => ({ id: row.id, status: row.status, required: row.required, detail: row.detail })),
            hint: 'Explain these items to the user and call again with confirm=true after they agree to install on this machine.',
          })
        }
        const controller = AbortSignal.timeout(40 * 60_000)
        try {
          const outcome = await monitor.install(id, controller)
          return escaped({
            ok: true,
            installed: outcome.result,
            overall: outcome.report.overall,
            remaining: outcome.report.items
              .filter(row => row.status !== 'ok')
              .map(row => ({ id: row.id, status: row.status, required: row.required, detail: row.detail })),
          })
        } catch (error: unknown) {
          const timedOut = controller.aborted && controller.reason instanceof Error && controller.reason.name === 'TimeoutError'
          return escaped({
            ok: false,
            id,
            error: timedOut
              ? '安装超时（40 分钟）已中止；临时文件已清理，请检查网络后重试'
              : error instanceof Error ? error.message : String(error),
          })
        }
      },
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
