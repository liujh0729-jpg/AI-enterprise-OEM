/**
 * 创作域服务：承载创作设置与创作项目的读取与保存，以及创作数据根（`$DSH_HOME/awbotdsh-ecosystem/creations`）的状态。
 * 后续创作业务（剧本、工具箱、ComfyUI、剪辑草稿等）在此域内按模块扩展。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/service
 */
import {
  creationProjectsDir, creationRoot, creationSettingsFile, defaultCreationSettings, loadCreationSettings,
  saveCreationSettings, type CreationSettings,
} from './settings.ts'
import {
  createProject, episodesOf, exportProject, getEpisode, listProjects, loadCanvas, loadConfigs, loadProject,
  normalizeEpisode, projectSummary, removeEpisode, removeProject, renameProject, sanitizeEpisodeIndex, saveCanvas,
  saveConfigs, saveSource, saveStyle, saveProject, upsertEpisode, readSource,
  type CanvasDocument, type CanvasEdge, type CanvasLayout, type CreateProjectInput, type CreationEpisode,
  type CreationProject, type CreationProjectSummary, type NodeConfigs,
} from './projects.ts'
import {
  promptPresetPayload, withPromptPreset, withoutPromptPreset,
  type PromptPair, type PromptPresetPayload,
} from './prompts.ts'
import type { LlmRunner } from '../llm.ts'
import type { PrototypeMediaBridge } from '../daily/public.ts'

export interface CreationStatus {
  root: string
  settingsFile: string
  projectsDir: string
  settings: CreationSettings
}

export interface CreationServiceOptions {
  /** 宿主模型网关封装；缺省时只有需要调用模型的创作动作会报可行动错误。 */
  llm?: LlmRunner
  /** 媒体接口桥（awbotdsh-api-link）；缺省时图片生成等入口报可行动错误。 */
  media?: PrototypeMediaBridge | null
}

/** saveEpisode 允许写入的分集字段；未知字段一律忽略。 */
const EPISODE_INPUT_KEYS = ['title', 'summary', 'keyEvents', 'hook', 'story', 'script', 'stages', 'beats'] as const

function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class CreationService {
  private settingsValue: CreationSettings
  private readonly warningsValue: string[]
  private readonly importedFromLegacyValue: boolean
  private readonly llmValue: LlmRunner | undefined
  private readonly mediaValue: PrototypeMediaBridge | undefined

  private constructor (
    loaded: { settings: CreationSettings; warnings: string[]; importedFromLegacy: boolean },
    options: CreationServiceOptions = {},
  ) {
    this.settingsValue = loaded.settings
    this.warningsValue = loaded.warnings
    this.importedFromLegacyValue = loaded.importedFromLegacy
    this.llmValue = options.llm
    this.mediaValue = options.media ?? undefined
  }

  /** 加载创作设置（首次读取会自动从旧创作插件只读导入或写入默认值）。 */
  static async create (options: CreationServiceOptions = {}): Promise<CreationService> {
    const loaded = await loadCreationSettings()
    return new CreationService(loaded, options)
  }

  /**
   * 同步构造的内存实例（构造时不读写磁盘）：只在调用方没有注入创作域服务时作为占位；
   * 之后调用 settings/saveSettings/projects 等方法时仍按数据根读盘。
   */
  static empty (options: CreationServiceOptions = {}): CreationService {
    return new CreationService({ settings: defaultCreationSettings(), warnings: [], importedFromLegacy: false }, options)
  }

  /** 宿主模型网关；未注入时为 undefined。 */
  llm (): LlmRunner | undefined {
    return this.llmValue
  }

  /** 媒体接口桥（图片生成等）；未注入时为 undefined。 */
  media (): PrototypeMediaBridge | undefined {
    return this.mediaValue
  }

  settings (): CreationSettings {
    return structuredClone(this.settingsValue)
  }

  warnings (): readonly string[] {
    return [...this.warningsValue]
  }

  importedFromLegacy (): boolean {
    return this.importedFromLegacyValue
  }

  async saveSettings (patch: unknown): Promise<CreationSettings> {
    this.settingsValue = await saveCreationSettings(patch)
    return this.settings()
  }

  status (): CreationStatus {
    return {
      root: creationRoot(),
      settingsFile: creationSettingsFile(),
      projectsDir: creationProjectsDir(),
      settings: this.settings(),
    }
  }

  /* ------------------------------------------------ 项目 */

  /** 列出全部创作项目（摘要，按更新时间倒序）与无法读取项目的警告。 */
  async listProjects (): Promise<{ projects: CreationProjectSummary[]; warnings: string[] }> {
    const result = await listProjects()
    return { projects: result.projects.map(projectSummary), warnings: result.warnings }
  }

  /** 读取一个创作项目（完整文档 + 摘要 + 当前源码）。 */
  async getProject (id: unknown): Promise<{ project: CreationProjectSummary; detail: CreationProject; source: string }> {
    const project = await loadProject(id)
    return { project: projectSummary(project), detail: project, source: await readSource(project.id) }
  }

  /** 新建创作项目：未指定的风格取自创作设置。 */
  async createProject (input: CreateProjectInput): Promise<CreationProject> {
    const settings = this.settingsValue
    return createProject(input, {
      aspectRatio: settings.aspectRatio,
      targetEpisodes: settings.targetEpisodes,
      targetBeats: settings.targetBeats,
    })
  }

  async renameProject (id: unknown, title: unknown): Promise<CreationProjectSummary> {
    return projectSummary(await renameProject(id, title))
  }

  async saveProjectStyle (id: unknown, input: Record<string, unknown>): Promise<{ project: CreationProjectSummary; style: CreationProject['style'] }> {
    const project = await saveStyle(id, input)
    return { project: projectSummary(project), style: { ...project.style } }
  }

  async saveProjectSource (id: unknown, source: string): Promise<{ project: CreationProjectSummary; chapters: number }> {
    const project = await saveSource(id, source)
    return { project: projectSummary(project), chapters: project.chapters.length }
  }

  async removeProject (id: unknown): Promise<{ removed: true; id: string }> {
    return removeProject(id)
  }

  async projectCanvas (id: unknown): Promise<CanvasDocument & { projectId: string }> {
    const project = await loadProject(id)
    const canvas = await loadCanvas(project.id)
    return { projectId: project.id, ...canvas }
  }

  async saveProjectCanvas (
    id: unknown, positions: unknown, edges?: unknown, layoutVersion?: unknown,
  ): Promise<{ projectId: string; positions: CanvasLayout; edges: CanvasEdge[] | null }> {
    return saveCanvas(id, positions, edges, layoutVersion)
  }

  async projectConfigs (id: unknown): Promise<{ projectId: string; configs: NodeConfigs }> {
    const project = await loadProject(id)
    return { projectId: project.id, configs: await loadConfigs(project.id) }
  }

  async saveProjectConfigs (id: unknown, configs: unknown): Promise<{ projectId: string; configs: NodeConfigs }> {
    const project = await loadProject(id)
    return { projectId: project.id, configs: await saveConfigs(project.id, configs) }
  }

  async exportProject (id: unknown): Promise<{ dir: string; files: string[] }> {
    return exportProject(id)
  }

  /* ------------------------------------------------ 分集与分镜 */

  /** 列出项目的全部分集（按集数升序）与项目摘要。 */
  async episodes (id: unknown): Promise<{ project: CreationProjectSummary; episodes: CreationEpisode[] }> {
    const project = await loadProject(id)
    return { project: projectSummary(project), episodes: episodesOf(project) }
  }

  /** 读取一集；集不存在时报错。 */
  async episode (id: unknown, index: unknown): Promise<{ project: CreationProjectSummary; episode: CreationEpisode }> {
    const project = await loadProject(id)
    const episode = await getEpisode(project.id, index)
    return { project: projectSummary(project), episode }
  }

  /**
   * 保存一集：只接受已知字段（title / summary / keyEvents / hook / story / script / stages / beats），
   * 未传的字段保持原值；index 不存在时新建该集。
   */
  async saveEpisode (
    id: unknown, index: unknown, input: Record<string, unknown>,
  ): Promise<{ project: CreationProjectSummary; episode: CreationEpisode }> {
    const epIndex = sanitizeEpisodeIndex(index)
    const project = await loadProject(id)
    const patch = isRecord(input) ? input : {}
    const existing = episodesOf(project).find(item => item.index === epIndex)
    const merged: Record<string, unknown> = existing ? { ...existing } : {}
    for (const key of EPISODE_INPUT_KEYS) {
      if (Object.hasOwn(patch, key) && patch[key] !== undefined) merged[key] = patch[key]
    }
    const episode = normalizeEpisode(merged, epIndex)
    const saved = await saveProject(upsertEpisode(project, episode))
    return { project: projectSummary(saved), episode }
  }

  /** 删除一集（保留其余分集的集数不变）。 */
  async removeEpisode (id: unknown, index: unknown): Promise<{ project: CreationProjectSummary; removed: number }> {
    const epIndex = sanitizeEpisodeIndex(index)
    const saved = await removeEpisode(id, epIndex)
    return { project: projectSummary(saved), removed: epIndex }
  }

  /** 只保存一集的故事稿（替换 story 并校正 stages.story 标记）。 */
  async saveEpisodeStory (
    id: unknown, index: unknown, story: string,
  ): Promise<{ project: CreationProjectSummary; episode: CreationEpisode }> {
    const epIndex = sanitizeEpisodeIndex(index)
    const project = await loadProject(id)
    const existing = episodesOf(project).find(item => item.index === epIndex)
    const clean = typeof story === 'string' ? story.replace(/\r\n/g, '\n').trim() : ''
    const stages = { ...(existing?.stages ?? {}), story: clean ? 'done' : 'pending' }
    const episode = normalizeEpisode({ ...existing, story: clean, stages }, epIndex)
    const saved = await saveProject(upsertEpisode(project, episode))
    return { project: projectSummary(saved), episode }
  }

  /** 只保存一集的分镜列表（index 重排为 1..N，最多 80 个）。 */
  async saveEpisodeBeats (
    id: unknown, index: unknown, beats: unknown,
  ): Promise<{ project: CreationProjectSummary; episode: CreationEpisode }> {
    const epIndex = sanitizeEpisodeIndex(index)
    const project = await loadProject(id)
    const existing = episodesOf(project).find(item => item.index === epIndex)
    const episode = normalizeEpisode({ ...existing, beats }, epIndex)
    const saved = await saveProject(upsertEpisode(project, episode))
    return { project: projectSummary(saved), episode }
  }

  /* ------------------------------------------------ 提示词预设 */

  /** 读取某项目的提示词预设清单（内置默认 + 项目覆盖）。 */
  async promptPresets (id: unknown): Promise<PromptPresetPayload> {
    return promptPresetPayload(await loadProject(id))
  }

  /** 保存或重置一个提示词预设；`reset` 为 true 时丢弃覆盖项。 */
  async savePromptPreset (id: unknown, key: unknown, value: unknown, reset: boolean): Promise<PromptPresetPayload> {
    const project = await loadProject(id)
    const nextPrompts = reset ? withoutPromptPreset(project.prompts, key) : withPromptPreset(project.prompts, key, value)
    const next: CreationProject = { ...project }
    if (nextPrompts === undefined) delete next.prompts
    else next.prompts = nextPrompts
    const saved = await saveProject(next)
    return promptPresetPayload(saved)
  }

  /** 只构建提示词、不调用模型（用于界面预览与工具探查）。 */
  buildPrompt (input: { system: string; user: string }): PromptPair {
    return { system: input.system, user: input.user }
  }
}
