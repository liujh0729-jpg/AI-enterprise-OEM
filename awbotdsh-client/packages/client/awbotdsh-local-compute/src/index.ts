/**
 * 本地算力（Host 入口）：按 AIPDD API Key 接入共享算力，托管本机 Ollama / ComfyUI，
 * 并把 ComfyUI 运行地址提供给创作插件。
 *
 * 积分由平台计算：本插件只上报任务与用量证据，不展示、不记账。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@aipdd/dsh-awbotdsh-api-link'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { Config } from './config.ts'
import { registerLocalComputeRoutes } from './routes.ts'
import { appendLog, LOG_NAMESPACE_PREFIX } from './runtime/logs.ts'
import { LocalCompute, type LocalComputeService } from './service.ts'
import { localComputeTools } from './tools.ts'

export { Config }
export const name = 'awbotdsh-local-compute'
export const inject = ['credentials', 'webServer', 'tools']

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本地算力服务：运行时探测/托管、接单状态与 ComfyUI 地址。 */
    awbotdshLocalCompute: LocalComputeService
  }
}

export function apply(ctx: Context, config: Config): void {
  // 设置区入口由 Client 半侧注册；Host 只提供服务、工具、控制面与日志导出。
  const service = new LocalCompute(ctx, config)
  ctx.effect(() => ctx.provide('awbotdshLocalCompute', service))
  ctx.effect(() => () => { void service.dispose() })
  registerLocalComputeRoutes(ctx, service)
  for (const definition of localComputeTools(service)) ctx.effect(() => ctx.tools.register(definition))
  // 系统日志：只收本插件命名空间的记录，写进数据目录的轮转文件供面板查看。
  ctx.effect(() => ctx.logger.exporter({
    levels: { default: 2 },
    export: (message) => {
      if (!String(message.name).startsWith(LOG_NAMESPACE_PREFIX)) return
      const time = new Date(message.ts).toISOString()
      const text = message.args.map((arg: unknown) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ')
      void appendLog(`${time} [${message.type}] ${message.name}: ${text}`)
    },
  }), 'awbotdsh-local-compute: log exporter')
  ctx.logger.info('本地算力已启用：共享算力接入 + 本机 Ollama / ComfyUI 托管')
}
