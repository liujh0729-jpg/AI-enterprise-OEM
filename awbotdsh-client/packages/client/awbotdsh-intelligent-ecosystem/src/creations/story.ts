/**
 * 创作域·故事与提示词：提示词预设读写、故事 / 分镜提示词构建，以及经宿主模型网关生成故事稿。
 * 由 `actions.ts` 按 `creation/*` 动作分派；不直接依赖 `daily` 域。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/story
 */
import { strOf } from '../shared/narrow.ts'
import { scriptPrompt, storyPrompt, type PromptPair } from './prompts.ts'
import { loadProject, type CreationProject } from './projects.ts'
import type { CreationActionContext } from './actions.ts'

/** 从项目分集里按序号取一集（旧项目/新项目都兼容）。 */
export function findEpisode (
  project: CreationProject, index: number,
): { index: number; title: string; summary: string; keyEvents: string[]; hook: string; story: string } {
  const episodes = Array.isArray(project.episodes)
    ? project.episodes.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : []
  const found = episodes.find((item) => {
    const raw = item.index ?? item.episode ?? item.no
    return Number(raw) === index
  }) ?? (episodes.some(item => item.index !== undefined || item.episode !== undefined || item.no !== undefined)
    ? undefined
    : episodes[index - 1])
  const row = found ?? {}
  const keyEvents = Array.isArray(row.keyEvents) ? row.keyEvents.map(item => strOf(item)).filter(Boolean) : []
  return {
    index,
    title: strOf(row.title) || `第 ${index} 集`,
    summary: strOf(row.summary) || strOf(row.synopsis),
    keyEvents,
    hook: strOf(row.hook),
    story: strOf(row.story),
  }
}

/** 构建一集的故事提示词（纯本地，不调用模型）。 */
export function storyPromptFor (project: CreationProject, episodeIndex: number, previousHook = ''): PromptPair {
  const episode = findEpisode(project, episodeIndex)
  return storyPrompt(project, episode, previousHook)
}

/** 构建一集的分镜提示词（纯本地，不调用模型）。 */
export function scriptPromptFor (project: CreationProject, episodeIndex: number): PromptPair {
  const episode = findEpisode(project, episodeIndex)
  return scriptPrompt(project, episode, project.style.targetBeats)
}

/**
 * 处理 `creation/*` 的故事与提示词动作。
 * @returns 命中时返回结果；未命中返回 `undefined`。
 */
export async function creationStoryAction (ctx: CreationActionContext): Promise<unknown> {
  const { service, method, action, body, query } = ctx
  if (method === 'GET') {
    if (action === 'prompts') return service.promptPresets(query.get('id'))
    if (action === 'story/prompt') {
      const project = await loadProject(query.get('id'))
      const episodeIndex = Math.max(1, Math.floor(Number(query.get('episode')) || 1))
      const previousHook = strOf(query.get('previousHook'))
      return { prompt: storyPromptFor(project, episodeIndex, previousHook), episode: findEpisode(project, episodeIndex) }
    }
    if (action === 'script/prompt') {
      const project = await loadProject(query.get('id'))
      const episodeIndex = Math.max(1, Math.floor(Number(query.get('episode')) || 1))
      return { prompt: scriptPromptFor(project, episodeIndex), episode: findEpisode(project, episodeIndex) }
    }
    return undefined
  }
  if (action === 'prompts/save') {
    return service.savePromptPreset(body.id, body.key, body.value, body.reset === true)
  }
  if (action === 'story/write') {
    const llm = service.llm()
    if (!llm) throw new Error('尚未接入宿主模型网关：请在宿主设置里配置默认文本模型后重试')
    const project = await loadProject(body.id)
    const episodeIndex = Math.max(1, Math.floor(Number(body.episode) || 1))
    const prompt = storyPromptFor(project, episodeIndex, strOf(body.previousHook))
    const raw = await llm.complete({ system: prompt.system, user: prompt.user, maxTokens: 2000 })
    const text = raw.trim()
    return { prompt, episode: findEpisode(project, episodeIndex), raw: text }
  }
  return undefined
}
