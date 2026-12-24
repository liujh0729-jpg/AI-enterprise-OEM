import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-tools'
import { registerRoutes } from './routes.ts'
import { MarketingService } from './service.ts'
import {
  MARKETING_SKILL_CONTENT,
  MARKETING_SKILL_DESCRIPTION,
  MARKETING_SKILL_NAME,
  MARKETING_SKILL_WHEN,
} from './skill.ts'
import { marketingTools } from './tools.ts'

/**
 * 营销工具宿主端：本地数据、独立面板、Agent 工具与 GEO 采集调度，不依赖企业平台。
 * 原独立插件 awbotdsh-marketing 已并入本插件，由智慧分析统一安装。
 */
export async function applyMarketing(ctx: Context): Promise<void> {
  const service = await MarketingService.create(ctx)
  // 上次进程里未完成的获客任务标记为中断，避免永远停在「运行中」。
  await service.recoverAcqTasks().catch((error: unknown) => {
    ctx.logger.warn(`获客任务恢复失败：${error instanceof Error ? error.message : String(error)}`)
  })
  ctx.effect(() => () => { service.dispose() })
  for (const definition of marketingTools(service)) ctx.effect(() => ctx.tools.register(definition))
  ctx.effect(() => ctx.skills.register({
    name: MARKETING_SKILL_NAME,
    description: MARKETING_SKILL_DESCRIPTION,
    source: 'runtime',
    content: MARKETING_SKILL_CONTENT,
    whenToUse: MARKETING_SKILL_WHEN,
  }))
  registerRoutes(ctx, service)
  // 品牌上下文、内置方法模板与已有内容资产同步沉淀到本地知识库（幂等；知识库不可用时静默跳过）。
  await service.syncMarketingKnowledge().catch((error: unknown) => {
    ctx.logger.warn(`营销知识同步知识库失败：${error instanceof Error ? error.message : String(error)}`)
  })
  ctx.logger.info('营销工具已启用：/marketing（GEO 数据保存在本机）')
}
