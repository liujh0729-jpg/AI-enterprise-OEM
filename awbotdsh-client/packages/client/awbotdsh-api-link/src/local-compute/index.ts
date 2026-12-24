/**
 * 本地算力（Host 半）：通过随包 AIPDD CLI 接入共享算力，托管本机 Ollama / ComfyUI，
 * 并把 ComfyUI 运行地址提供给创作插件。
 *
 * 积分由平台计算：本模块只展示 CLI 状态与结果，不计算、不展示积分。
 * 合并进 `awbotdsh-api-link` 后由根入口调用 {@link applyLocalCompute}。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { LocalComputeConfig } from './config.ts'
import { registerLocalComputeRoutes } from './routes.ts'
import { appendLog, LOG_NAMESPACE_PREFIXES } from './runtime/logs.ts'
import { LocalCompute } from './service.ts'
import { localComputeTools } from './tools.ts'

/**
 * 挂载本地算力服务：提供 `awbotdshLocalCompute`、注册 `/api/local-compute` 控制面、
 * 注册本地算力工具并导出本模块日志。
 * @param ctx - 宿主上下文，需提供 credentials / webServer / tools。
 * @param config - 合并后的插件配置。
 */
export function applyLocalCompute(ctx: Context, config: LocalComputeConfig): void {
  // 设置区入口由 Client 半侧注册；Host 只提供服务、工具、控制面与日志导出。
  const service = new LocalCompute(ctx, config)
  ctx.effect(() => ctx.provide('awbotdshLocalCompute', service))
  ctx.effect(() => () => { void service.dispose() })
  // 启动后与每分钟同步一次 CLI/模型 P2P 状态：已开启接单的机器无需打开面板也会自动做种。
  const initialSync = setTimeout(() => { void service.aipddCliStatus(false).catch(() => undefined) }, 1_500)
  initialSync.unref?.()
  const syncTimer = setInterval(() => { void service.aipddCliStatus(false).catch(() => undefined) }, 60_000)
  syncTimer.unref?.()
  ctx.effect(() => () => {
    clearTimeout(initialSync)
    clearInterval(syncTimer)
  }, 'awbotdsh-local-compute: p2p auto sync')
  registerLocalComputeRoutes(ctx, service)
  for (const definition of localComputeTools(service)) ctx.effect(() => ctx.tools.register(definition))
  // 系统日志：只收本插件命名空间的记录，写进数据目录的轮转文件供面板查看。
  ctx.effect(() => ctx.logger.exporter({
    levels: { default: 2 },
    export: (message) => {
      if (!LOG_NAMESPACE_PREFIXES.some(prefix => String(message.name).startsWith(prefix))) return
      const time = new Date(message.ts).toISOString()
      const text = message.args.map((arg: unknown) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ')
      void appendLog(`${time} [${message.type}] ${message.name}: ${text}`)
    },
  }), 'awbotdsh-local-compute: log exporter')
  ctx.logger.info('本地算力已启用：共享算力接入 + 本机 Ollama / ComfyUI 托管')
}
