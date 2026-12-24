import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@aipdd/dsh-awbotdsh-api-link'
import type {} from '@deepseek-ai/dsh-skill'
import { packageRoot } from './package-root.js'
import { applyComfyUI } from './tools/comfyui/index.js'
import { registerRoutes } from './routes.js'
import { CreationService } from './service.js'
import {
  DRAMA_SKILL_CONTENT, DRAMA_SKILL_DESCRIPTION, DRAMA_SKILL_NAME, DRAMA_SKILL_WHEN,
  PROMPT_SKILL_DESCRIPTION, PROMPT_SKILL_NAME, PROMPT_SKILL_WHEN,
  REVERSE_SKILL_DESCRIPTION, REVERSE_SKILL_NAME, REVERSE_SKILL_WHEN,
  VIDEO_SKILL_DESCRIPTION, VIDEO_SKILL_NAME, VIDEO_SKILL_WHEN,
} from './skill.js'
import { toolboxTools } from './toolbox/agent-tools.js'
import { dramaTools } from './tools.js'
import { reverseTools } from './reverse/tools.js'
import { mediaTools } from './pipeline/tools.js'
import { registerMediaMcpHub } from './mcp-hub.js'
import { ComfyUiClient, comfyuiTools } from './harness/adapters/comfyui.js'
import { obsTools } from './harness/adapters/obs-tools.js'
import { kdenliveTools } from './harness/adapters/kdenlive.js'
import { harnessTools } from './harness/tools.js'
import { AIPDDCUT_SKILL_CONTENT, AIPDDCUT_SKILL_DESCRIPTION, AIPDDCUT_SKILL_NAME } from './tools/aipddcut/skill.js'
import { aipddcutTools } from './tools/aipddcut/tools.js'

export const name = 'awbotdsh-media'

/**
 * 读取随包技能入口页（SKILL.md）的正文：去掉 frontmatter，注册表自己提供元数据，
 * 参考手册经 resourceBase 按需加载。
 * @param folder - skill-assets 下的技能目录名。
 * @returns 去掉 frontmatter 的 Markdown 正文。
 */
function readSkillEntry(folder: string): string {
  // 源码态（src/index.ts）与打包态（lib/index.js、可能位于 app.asar 内）到包根的层数不同，
  // 由 packageRoot() 逐级向上解析，统一读 `<pkg>/skill-assets/<folder>/SKILL.md`。
  const text = readFileSync(join(packageRoot(), 'skill-assets', folder, 'SKILL.md'), 'utf8')
  const withoutFrontmatter = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  return withoutFrontmatter.trim()
}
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
  for (const definition of aipddcutTools(service.aipddcutToolBridge())) ctx.effect(() => ctx.tools.register(definition))
  // 视频逆向/方法论工具（提示词检查、画面方式判定、工具箱体检）：注册后经 /mcp 自动对 MCP Hub 可见。
  for (const definition of reverseTools(service)) ctx.effect(() => ctx.tools.register(definition))
  // 音视频加工工具（字幕对齐、SRT 导出、排版、配色、节拍网格、关键帧、像素抖动）：同样经 /mcp 对 MCP Hub 可见。
  for (const definition of mediaTools()) ctx.effect(() => ctx.tools.register(definition))
  // 桌面软件 harness：能力发现 + 各应用适配器（ComfyUI、OBS 场景集合等）。
  for (const definition of harnessTools()) ctx.effect(() => ctx.tools.register(definition))
  const comfyui = new ComfyUiClient()
  for (const definition of comfyuiTools(comfyui)) ctx.effect(() => ctx.tools.register(definition))
  for (const definition of obsTools({})) ctx.effect(() => ctx.tools.register(definition))
  // Kdenlive：MLT XML 工程的读取与编辑；所有路径限制在创作工作区内。
  for (const definition of kdenliveTools({ root: service.workspaceDirectory })) ctx.effect(() => ctx.tools.register(definition))
  registerRoutes(ctx, service)
  // 把 /api/drama/mcp 端点注册进 MCP Hub（没有 mcp-manager 时静默跳过）。
  ctx.effect(() => registerMediaMcpHub(ctx))
  try {
    await applyComfyUI(ctx, join(packageRoot(), 'assets', 'comfyui'))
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
    name: AIPDDCUT_SKILL_NAME,
    description: AIPDDCUT_SKILL_DESCRIPTION,
    source: 'runtime',
    content: AIPDDCUT_SKILL_CONTENT,
    whenToUse: '用户要把本机视频、图片、音频或字幕剪成一条片子，或要求生成剪映/CapCut 可编辑草稿时使用。',
  }))
  // 视频方法论技能：正文是入口页，参考手册与脚本原样放在 skill-assets/ 下，
  // 通过 resourceBase 告诉模型按需加载（渐进披露），不把近 1 MB 资料塞进上下文。
  const skillAssets = join(packageRoot(), 'skill-assets')
  ctx.effect(() => ctx.skills.register({
    name: VIDEO_SKILL_NAME,
    description: VIDEO_SKILL_DESCRIPTION,
    source: 'runtime',
    content: readSkillEntry('video-code-studio'),
    whenToUse: VIDEO_SKILL_WHEN,
    resourceBase: { kind: 'directory', path: join(skillAssets, 'video-code-studio') },
  }))
  ctx.effect(() => ctx.skills.register({
    name: REVERSE_SKILL_NAME,
    description: REVERSE_SKILL_DESCRIPTION,
    source: 'runtime',
    content: readSkillEntry('reav'),
    whenToUse: REVERSE_SKILL_WHEN,
    resourceBase: { kind: 'directory', path: join(skillAssets, 'reav') },
  }))
  // 提示词创作技能：入口页做路由，正向/反向规则与平台语法等手册在 references/ 下按需加载。
  ctx.effect(() => ctx.skills.register({
    name: PROMPT_SKILL_NAME,
    description: PROMPT_SKILL_DESCRIPTION,
    source: 'runtime',
    content: readSkillEntry('prompt-master'),
    whenToUse: PROMPT_SKILL_WHEN,
    resourceBase: { kind: 'directory', path: join(skillAssets, 'prompt-master') },
  }))
  ctx.logger.info('音视频已启用：原生工具箱 + 核心工具 + 本地剪辑草稿')
}
