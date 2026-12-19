/**
 * 秘境奇遇 Host 入口。
 *
 * 独立插件，单向依赖智慧生态：通过 Context 服务名消费 P2P、票据、互惠、账本与小世界；
 * 生态缺失时进入阻塞态，只注册诊断路由与工具，不初始化游戏数据、不启动后台任务。
 * @module @aipdd/dsh-awbotdsh-secret-realm
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-tools'
import { resolveEcosystem } from './contract.ts'
import { registerRealmRoutes } from './routes.ts'
import { createNarrator } from './realm/narrator.ts'
import { RealmService } from './service.ts'
import { realmTools } from './tools.ts'

export const name = 'awbotdsh-secret-realm'
export const inject = ['webServer', 'llm', 'agentDefaultModel', 'tools', 'skills']

/**
 * 启动秘境奇遇。
 * @param ctx - 宿主 Context。
 */
// oxlint-disable-next-line typescript/require-await -- Cordis 插件 apply 契约是异步入口；内部只做同步注册，保持 async 不改调用方可见时序
export async function apply(ctx: Context): Promise<void> {
  const resolution = resolveEcosystem(ctx)
  const narrator = createNarrator(ctx)
  const service = new RealmService({ get: (name): unknown => ctx.get(name), logger: ctx.logger, narrator }, resolution)
  ctx.effect(() => () => { service.dispose() }, 'awbotdsh-secret-realm: 本地存档句柄')
  ctx.effect(() => ctx.provide('awbotdshSecretRealm', service))
  registerRealmRoutes(ctx, service)
  for (const definition of realmTools(service)) {
    ctx.effect(() => ctx.tools.register(definition))
  }
  if (resolution.ok) {
    const info = resolution.services.info
    ctx.logger.info(`秘境奇遇已启用：生态契约 v${info.version}，能力 ${info.capabilities.join('、')}，叙述模型 ${narrator.available() ? '可用' : '未配置（走模板文本）'}`)
    for (const warning of resolution.warnings) ctx.logger.warn(`秘境奇遇降级运行：${warning.message}`)
  } else {
    ctx.logger.warn(`秘境奇遇进入阻塞态：${resolution.problem.message}（缺少 ${resolution.problem.missing.join('、')}）`)
  }
}
