import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-tools'
import { SmallWorldSession } from './bridge.js'
import { registerRoutes } from './routes.js'
import { registerSupplyRoutes } from './supply/routes.js'
import { SUPPLY_SKILL_CONTENT, SUPPLY_SKILL_DESCRIPTION, SUPPLY_SKILL_NAME, SUPPLY_SKILL_WHEN_TO_USE } from './supply/skill.js'
import { supplyTools } from './supply/tools.js'

export const name = 'awbotdsh-small-world'
export const inject = ['webServer']

export async function apply(ctx: Context): Promise<void> {
  const session = new SmallWorldSession(ctx)
  registerRoutes(ctx, session)
  registerSupplyRoutes(ctx)
  ctx.effect(() => () => session.dispose(), 'small-world: runtime lifetime')
  // 供需工具与技能属于同一个插件；工具/技能服务缺席时只跳过它们，不阻塞小世界本体。
  ctx.inject(['tools', 'skills'], (scope) => {
    void session.supplyService().then((service) => {
      for (const definition of supplyTools(service)) {
        scope.effect(() => scope.tools.register(definition))
      }
      scope.effect(() => scope.skills.register({
        name: SUPPLY_SKILL_NAME,
        description: SUPPLY_SKILL_DESCRIPTION,
        source: 'runtime',
        content: SUPPLY_SKILL_CONTENT,
        whenToUse: SUPPLY_SKILL_WHEN_TO_USE,
      }))
    })
  })
  await session.initialization
  ctx.logger.info('小世界已启用：本地数据、IPv6 诊断、供需服务与桌面管理面板已就绪（邮箱与数字云盘已迁至智慧工作）')
}
