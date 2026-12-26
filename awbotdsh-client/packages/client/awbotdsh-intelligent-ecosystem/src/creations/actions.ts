/**
 * 创作域的 REST 动作分发：`dailyAction` 把 `creation/*` 动作交给这里。
 * 各子模块（设置、项目、故事、工具箱、剪辑…）按动作前缀注册，互不依赖。
 * 未命中的动作返回 `undefined`，由 `dailyAction` 最后统一报「接口不存在」。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/actions
 */
import { strOf } from '../shared/narrow.ts'
import type { CreationService } from './service.ts'
import type { CreateProjectInput } from './projects.ts'
import { creationStoryAction } from './story.ts'
import { creationToolboxAction } from './toolbox/actions.ts'
import { creationComfyuiAction } from './comfyui.ts'
import { creationAipddcutAction } from './aipddcut.ts'
import { creationImageAction } from './image-actions.ts'

export interface CreationActionContext {
  service: CreationService
  method: 'GET' | 'POST'
  /** `creation/` 之后的动作名，如 `status`、`project/create`。 */
  action: string
  /** POST 的 JSON 体；GET 时为空对象。 */
  body: Record<string, unknown>
  query: URLSearchParams
}

/** 动作处理器：命中时返回结果；未命中返回 `undefined`。 */
export type CreationActionHandler = (ctx: CreationActionContext) => unknown

function bodyOf (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function num (value: unknown): number {
  const parsed = Math.floor(Number(value) || 0)
  return parsed > 0 ? parsed : 0
}

/** 创作域的 GET 动作。 */
async function handleGet (ctx: CreationActionContext): Promise<unknown> {
  const { service, action, query } = ctx
  if (action === 'status') return { ...service.status(), warnings: service.warnings(), importedFromLegacy: service.importedFromLegacy() }
  if (action === 'settings') return service.settings()
  if (action === 'projects') return service.listProjects()
  if (action === 'project') return service.getProject(query.get('id'))
  if (action === 'canvas') return service.projectCanvas(query.get('id'))
  if (action === 'configs') return service.projectConfigs(query.get('id'))
  if (action === 'episodes') return service.episodes(query.get('id'))
  if (action === 'episode') return service.episode(query.get('id'), query.get('episode'))
  const story = await creationStoryAction(ctx)
  if (story !== undefined) return story
  const gated = await creationGatedAction(ctx)
  if (gated !== undefined) return gated
  return undefined
}

/** 创作域的 POST 动作。 */
async function handlePost (ctx: CreationActionContext): Promise<unknown> {
  const { service, action, body } = ctx
  if (action === 'save') return service.saveSettings(body)
  if (action === 'project/create') {
    const input: CreateProjectInput = {
      ...(strOf(body.id) ? { id: strOf(body.id) } : {}),
      ...(strOf(body.title) ? { title: strOf(body.title) } : {}),
      ...(strOf(body.source) ? { source: strOf(body.source) } : {}),
      ...(strOf(body.aspectRatio) ? { aspectRatio: strOf(body.aspectRatio) } : {}),
      ...(num(body.targetEpisodes) ? { targetEpisodes: num(body.targetEpisodes) } : {}),
      ...(num(body.targetBeats) ? { targetBeats: num(body.targetBeats) } : {}),
    }
    return service.createProject(input)
  }
  if (action === 'project/rename') return service.renameProject(body.id, body.title)
  if (action === 'project/style') return service.saveProjectStyle(body.id, bodyOf(body))
  if (action === 'project/source') {
    if (typeof body.text !== 'string') throw new Error('缺少正文内容（text 必须是字符串）')
    return service.saveProjectSource(body.id, body.text)
  }
  if (action === 'project/remove') return service.removeProject(body.id)
  if (action === 'canvas/save') return service.saveProjectCanvas(body.id, body.positions, body.edges, body.layoutVersion)
  if (action === 'configs/save') return service.saveProjectConfigs(body.id, body.configs)
  if (action === 'project/export') return service.exportProject(body.id)
  if (action === 'episode/save') {
    const episodeBody = bodyOf(body)
    const { id, episode, ...input } = episodeBody
    return service.saveEpisode(id, episode, input)
  }
  if (action === 'episode/remove') return service.removeEpisode(body.id, body.episode)
  if (action === 'episode/story') {
    if (typeof body.story !== 'string') throw new Error('缺少故事稿内容（story 必须是字符串）')
    return service.saveEpisodeStory(body.id, body.episode, body.story)
  }
  if (action === 'episode/beats') {
    if (!Array.isArray(body.beats)) throw new Error('缺少分镜列表（beats 必须是数组）')
    return service.saveEpisodeBeats(body.id, body.episode, body.beats)
  }
  const story = await creationStoryAction(ctx)
  if (story !== undefined) return story
  const gated = await creationGatedAction(ctx)
  if (gated !== undefined) return gated
  return undefined
}

/** 工具箱、ComfyUI、AIPDDCut 草稿与图片创作动作：各自在自己的模块里分发，未命中返回 `undefined`。 */
async function creationGatedAction (ctx: CreationActionContext): Promise<unknown> {
  const toolbox = await creationToolboxAction(ctx)
  if (toolbox !== undefined) return toolbox
  const comfyui = await creationComfyuiAction(ctx)
  if (comfyui !== undefined) return comfyui
  const aipddcut = await creationAipddcutAction(ctx)
  if (aipddcut !== undefined) return aipddcut
  const image = await creationImageAction(ctx)
  if (image !== undefined) return image
  return undefined
}

/**
 * 分发一个 `creation/*` 动作。
 * @returns 动作结果；未命中返回 `undefined`。
 */
export async function creationAction (
  service: CreationService, method: 'GET' | 'POST', action: string, body: Record<string, unknown>, query: URLSearchParams,
): Promise<unknown> {
  const ctx: CreationActionContext = { service, method, action, body, query }
  return method === 'GET' ? handleGet(ctx) : handlePost(ctx)
}
