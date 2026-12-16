import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@aipdd/dsh-awbotdsh-api-link'
import type {} from '@deepseek-ai/dsh-skill'
import { applyComfyUI } from './tools/comfyui/index.js'
import { registerRoutes } from './routes.js'
import { CreationService } from './service.js'
import { DRAMA_SKILL_CONTENT, DRAMA_SKILL_DESCRIPTION, DRAMA_SKILL_NAME, DRAMA_SKILL_WHEN } from './skill.js'
import { toolboxTools } from './toolbox/agent-tools.js'
import { dramaTools } from './tools.js'
import { VECTCUT_SKILL_CONTENT, VECTCUT_SKILL_DESCRIPTION, VECTCUT_SKILL_NAME } from './tools/vectcut/skill.js'
import { vectcutTools } from './tools/vectcut/tools.js'

export const name = 'awbotdsh-media'
// `jobs` is optional: without the harness job registry the media pipeline still
// runs, but no long task can be started, so it is read through `ctx.get`.
export const inject = ['tools', 'webServer', 'llm', 'agentDefaultModel', 'skills', 'credentials']

export async function apply(ctx: Context): Promise<void> {
  const service = await CreationService.create(ctx)
  ctx.effect(() => async () => {
    await service.dispose()
  })
  // 创作面板从 HTTP 路由发起任务时没有 agent 身份；宿主侧的控制器让这些任务能被收集和停止。
  const jobs = ctx.get('jobs') as { attachController(name: string): () => void } | undefined
  if (jobs !== undefined) ctx.effect(() => jobs.attachController('awbotdsh-media'))
  for (const definition of dramaTools(service)) ctx.effect(() => ctx.tools.register(definition))
  for (const definition of toolboxTools(service)) ctx.effect(() => ctx.tools.register(definition))
  for (const definition of vectcutTools(service.vectcutToolBridge())) ctx.effect(() => ctx.tools.register(definition))
  registerRoutes(ctx, service)
  try {
    await applyComfyUI(ctx, fileURLToPath(new URL('../assets/comfyui/', import.meta.url)))
  } catch (error) {
    ctx.logger.warn(`ComfyUI 宿主未就绪：${error instanceof Error ? error.message : String(error)}`)
  }
  ctx.effect(() => ctx.skills.register({
    name: DRAMA_SKILL_NAME,
    description: DRAMA_SKILL_DESCRIPTION,
    source: 'runtime',
    content: DRAMA_SKILL_CONTENT,
    whenToUse: DRAMA_SKILL_WHEN,
  }))
  ctx.effect(() => ctx.skills.register({
    name: VECTCUT_SKILL_NAME,
    description: VECTCUT_SKILL_DESCRIPTION,
    source: 'runtime',
    content: VECTCUT_SKILL_CONTENT,
    whenToUse: '用户要把本机视频、图片、音频或字幕剪成一条片子，或要求生成剪映/CapCut 可编辑草稿时使用。',
  }))
  ctx.logger.info('音视频已启用：原生工具箱 + 核心工具 + 本地剪辑草稿')
}
