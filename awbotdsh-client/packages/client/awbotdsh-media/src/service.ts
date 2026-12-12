import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage } from 'node:http'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { DramaSettings, MediaStatus, ProjectState } from './types.js'
import { jobSummary, projectIdOf, submitJob, type JobStarter, type LegacyJobControls } from './jobs-adapters.js'
import { createLlmRunner, type LlmRunner } from './llm.js'
import { researchMedia, type MediaApiBridge } from './media-research.js'
import { probeMediaGateway, probeMediaGateways } from './media/backend.js'
import { saveTosCredentials, testTos, tosStatus as tosStatusOf, uploadTosFile } from './media/tos.js'
import { assetChannelStatus as assetChannelStatusOf, saveAssetChannelCredentials, uploadAssetExternal } from './media/asset-oss.js'
import { createAssetToken, localAssetUrl } from './assets/link.js'
import { attachExternal, createFolder, deleteFolder, listLibrary, removeEntry, syncMainline, upsertEntry, type AssetKind } from './assets/library.js'
import { saveUploadStream } from './assets/files.js'
import { ensureCloudAssets } from './artifacts.js'
import { cleanArtifactSync } from './settings.js'
import { clearMediaKitKey, mediaKitKeyStatus, saveMediaKitKey, type MediaKitKeyStatus } from './media/mediakit.js'
import {
  generatePrompts,
  generateScript,
  generateStory,
  ingestSource,
  optimizeStory,
  planCharacters,
  planEpisodes,
  planProps,
  planScenes,
  saveStory,
  type PipelineContext,
} from './pipeline/content.js'
import {
  composeEpisodes,
  enhanceEpisodes,
  generateAudio,
  generateFrames,
  generatePortraits,
  generateSceneImages,
  generateVideos,
} from './pipeline/media.js'
import { loadSettings, normalizeSettings, pluginRoot, saveSettings } from './settings.js'
import { bindRoot } from './vectcut-paths.js'
import {
  promptPresetPayload,
  resetPromptPreset,
  savePromptPreset as applyPromptPreset,
  type PromptPresetPayload,
} from './prompt-presets.js'
import { hostMediaModels } from './toolbox/models.js'
import { DramaToolbox } from './toolbox/service.js'
import { ToolTaskManager } from './toolbox/tasks.js'
import {
  createProject,
  exportProject,
  listProjects,
  loadCanvas,
  loadProject,
  projectDir,
  projectSummary,
  readSource,
  removeProject,
  saveCanvas,
  loadConfigs,
  saveConfigs,
  saveProject,
  writeSource,
} from './store.js'

const MAX_SOURCE_BYTES = 8 * 1024 * 1024

/** 入参是 JSON 字段，可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

export interface DramaState {
  settings: DramaSettings
  workspaceDir: string
  media: MediaStatus
  tos: unknown
  assetChannel: unknown
  mediakit: MediaKitKeyStatus
  defaultSelection: { provider: string; model: string } | null
  projects: Array<Record<string, unknown>>
  jobs: Array<Record<string, unknown>>
}

export class DramaService {
  private settings: DramaSettings
  private readonly llm: LlmRunner
  private readonly toolbox: DramaToolbox

  private constructor(
    private readonly ctx: Context,
    private readonly jobs: JobStarter | null,
    toolTasks: ToolTaskManager,
    settings: DramaSettings,
  ) {
    this.settings = settings
    bindRoot(settings.vectcutDir)
    this.llm = createLlmRunner(ctx, () => this.settings)
    this.toolbox = new DramaToolbox(ctx, () => this.workspaceDir, () => this.settings, this.llm, toolTasks)
  }

  static async create(ctx: Context): Promise<DramaService> {
    const settings = await loadSettings()
    const jobs = ctx.get('jobs') as JobStarter | undefined
    const toolTasks = new ToolTaskManager(join(pluginRoot(), 'tool-tasks.json'), jobs ?? null, ctx.logger)
    await toolTasks.init()
    return new DramaService(ctx, jobs ?? null, toolTasks, settings)
  }

  /** Start one drama job with the calling session as owner when the call has an agent. */
  private submit(
    projectId: string,
    label: string,
    work: (controls: LegacyJobControls) => Promise<unknown>,
    owner?: string,
  ): Record<string, unknown> {
    const job = submitJob(this.jobs, { projectId, label, work, ...(owner === undefined ? {} : { owner }) })
    return { ...job, projectId }
  }

  getSettings(): DramaSettings {
    return { ...this.settings, textSelection: this.settings.textSelection ? { ...this.settings.textSelection } : null }
  }

  async updateSettings(patch: Partial<DramaSettings>): Promise<DramaSettings> {
    this.settings = await saveSettings(normalizeSettings({ ...this.settings, ...patch }, this.settings))
    bindRoot(this.settings.vectcutDir)
    return this.getSettings()
  }

  private get workspaceDir(): string {
    return this.settings.workspaceDir
  }

  private defaultSelection(): { provider: string; model: string } | null {
    try {
      const selection = this.ctx.agentDefaultModel.currentSelection()
      return selection.provider && selection.model ? { provider: selection.provider, model: selection.model } : null
    } catch {
      return null
    }
  }

  async modelCatalog(): Promise<Record<string, unknown>> {
    const providers: Array<Record<string, unknown>> = []
    try {
      const rows = this.ctx.llm.listProviders()
      for (const provider of rows as Array<{ id: string; name?: string }>) {
        let models: Array<{ id: string; name: string }> = []
        try {
          const listed = await this.ctx.llm.listModels(provider.id)
          models = (listed as Array<{ id: string; name?: string }>).map(item => ({ id: item.id, name: item.name || item.id }))
        } catch {
          models = []
        }
        providers.push({ id: provider.id, name: provider.name || provider.id, models })
      }
    } catch {
      // 模型目录读取失败时仍可跟随默认模型
    }
    return { providers, defaultSelection: this.defaultSelection(), selected: this.settings.textSelection }
  }

  async state(): Promise<DramaState> {
    const projects = (await listProjects(this.workspaceDir)).map(projectSummary)
    return {
      settings: this.getSettings(),
      workspaceDir: this.workspaceDir,
      media: await probeMediaGateway(this.ctx),
      tos: await tosStatusOf(this.ctx, this.settings),
      assetChannel: await assetChannelStatusOf(this.ctx, this.settings),
      mediakit: await mediaKitKeyStatus(this.ctx),
      defaultSelection: this.defaultSelection(),
      projects,
      jobs: this.jobs?.list().map(jobSummary) ?? [],
    }
  }

  async check(): Promise<Record<string, unknown>> {
    const gateways = await probeMediaGateways(this.ctx)
    const media = gateways.primary
    let text: Record<string, unknown>
    try {
      const selection = this.llm.selection()
      text = { ok: true, provider: selection.provider, model: selection.model }
    } catch (error) {
      text = { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
    const projects = await listProjects(this.workspaceDir).catch(() => [])
    return {
      text,
      media,
      gateways: gateways.gateways,
      tos: await tosStatusOf(this.ctx, this.settings),
      workspaceDir: this.workspaceDir,      projectCount: projects.length,
      ffmpeg: '合成使用本机 ffmpeg；没有时只写 compose.json 并保留逐段视频',
    }
  }

  /** 选题调研：按关键词搜索三平台公开内容；只读、按次计费，不下载素材。 */
  async researchMedia(input: {
    platform: unknown
    keyword: unknown
    maxResults?: unknown
    billing?: unknown
    signal?: AbortSignal
  }): Promise<unknown> {
    return researchMedia(this.ctx.get('awbotdshMediaApi') as MediaApiBridge | undefined, input)
  }

  async projects(): Promise<Array<Record<string, unknown>>> {
    return (await listProjects(this.workspaceDir)).map(projectSummary)
  }

  async projectDetail(id: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    return {
      project: projectSummary(project),
      detail: project,
      canvas: await loadCanvas(this.workspaceDir, project.id),
      configs: await loadConfigs(this.workspaceDir, project.id),
      jobs: this.jobs?.list().filter(job => projectIdOf(job.label) === project.id).map(jobSummary) ?? [],
      media: await probeMediaGateway(this.ctx),
    }
  }

  async create(input: Record<string, unknown>): Promise<ProjectState> {
    // 影视项目的资产库以云端数字资产为底座：建项目前先验证云资产已配置。
    await ensureCloudAssets(this.ctx)
    const source = asText(input.source)
    const rawId = typeof input.projectId === 'string' ? input.projectId : typeof input.id === 'string' ? input.id : undefined
    const project = await createProject(this.workspaceDir, {
      ...(rawId ? { id: rawId } : {}),
      ...(typeof input.title === 'string' ? { title: input.title } : {}),
      source,
      aspectRatio: typeof input.aspectRatio === 'string' && input.aspectRatio ? input.aspectRatio : this.settings.aspectRatio,
      targetEpisodes: Number(input.targetEpisodes) || this.settings.targetEpisodes,
      targetBeats: Number(input.targetBeats) || this.settings.targetBeats,
    })
    return project
  }

  async importFromPath(input: Record<string, unknown>): Promise<ProjectState> {
    const raw = asText(input.path).trim()
    if (!raw) throw new Error('请提供小说文件绝对路径')
    const path = isAbsolute(raw) ? raw : resolve(raw)
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) throw new Error(`文件不存在：${path}`)
    if (info.size > MAX_SOURCE_BYTES) throw new Error(`文件超过 ${Math.round(MAX_SOURCE_BYTES / 1024 / 1024)}MB，请先拆分`)
    const source = await readFile(path, 'utf8')
    const title = typeof input.title === 'string' && input.title.trim() ? input.title : path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || '未命名项目'
    return this.create({ ...input, title, source })
  }

  async deleteProject(id: string, confirm: boolean): Promise<Record<string, unknown>> {
    if (!confirm) throw new Error('删除项目需要显式传 confirm=true')
    // 先停掉该项目在途任务，并等生产者真正释放资源后再删目录。
    const jobs = this.jobs
    if (jobs !== null) {
      for (const job of jobs.list().filter(item => projectIdOf(item.label) === id && (item.status === 'running' || item.status === 'stopping'))) {
        jobs.kill(job.id, undefined, '删除项目')
      }
    }
    await removeProject(this.workspaceDir, id)
    return { ok: true, id }
  }

  async sourceOf(id: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    return { project: projectSummary(project), source: await readSource(this.workspaceDir, project), chapters: project.chapters }
  }

  async saveSourceOf(id: string, text: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    await writeSource(this.workspaceDir, project, text)
    project.stages.ingest = 'pending'
    project.bible = null
    project.episodes = []
    project.stages.episodes = 'pending'
    project.stages.prompts = 'pending'
    await saveProject(this.workspaceDir, project)
    return { project: projectSummary(project), chapters: project.chapters }
  }

  async canvasOf(id: string): Promise<Record<string, unknown>> {
    await loadProject(this.workspaceDir, id)
    return { projectId: id, positions: await loadCanvas(this.workspaceDir, id) }
  }

  async saveCanvasOf(id: string, positions: unknown, layoutVersion?: unknown): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const saved = await saveCanvas(this.workspaceDir, id, positions)
    const version = Number(layoutVersion)
    if (Number.isFinite(version) && version >= 2 && project.canvasLayoutVersion !== version) {
      project.canvasLayoutVersion = version
      await saveProject(this.workspaceDir, project)
    }
    return { projectId: id, positions: saved }
  }

  /** 节点参数配置：画布配置层唯一的持久化出口。 */
  async configsOf(id: string): Promise<Record<string, unknown>> {
    await loadProject(this.workspaceDir, id)
    return { projectId: id, configs: await loadConfigs(this.workspaceDir, id) }
  }

  async saveConfigsOf(id: string, configs: unknown): Promise<Record<string, unknown>> {
    await loadProject(this.workspaceDir, id)
    return { projectId: id, configs: await saveConfigs(this.workspaceDir, id, configs) }
  }

  /** Per-project prompt presets: built-in fragments plus local overrides. */
  async promptPresets(id: string): Promise<PromptPresetPayload> {
    return promptPresetPayload(await loadProject(this.workspaceDir, id))
  }

  async savePromptPreset(id: string, key: unknown, value: unknown, reset: boolean): Promise<PromptPresetPayload> {
    const project = await loadProject(this.workspaceDir, id)
    const changed = reset ? resetPromptPreset(project, key) : applyPromptPreset(project, key, value)
    if (changed) await saveProject(this.workspaceDir, project)
    return promptPresetPayload(project)
  }

  async mediaFilePath(id: string, rel: string): Promise<string> {
    await loadProject(this.workspaceDir, id)
    const root = await realpath(projectDir(this.workspaceDir, id))
    const abs = await realpath(resolve(root, rel)).catch(() => '')
    if (!abs || (abs !== root && !abs.startsWith(root + sep))) throw new Error('媒体路径越界或文件不存在')
    const info = await stat(abs).catch(() => null)
    if (!info?.isFile()) throw new Error('媒体文件不存在')
    return abs
  }

  /** Media picker catalogs grouped by capability, read from Settings → Models. */
  async mediaModels(): Promise<Record<string, unknown>> {
    const text = this.defaultSelection()
    try {
      const lists = await hostMediaModels(this.ctx)
      const groups: Record<string, Array<Record<string, unknown>>> = {}
      for (const [kind, options] of Object.entries(lists)) {
        if (options.length > 0) groups[kind] = options.map(option => ({ id: option.id, name: option.name }))
      }
      const empty = Object.keys(groups).length === 0
      return {
        text,
        media: { groups },
        selected: this.getSettings(),
        ...(empty ? { error: '未发现可用的媒体模型：请到「设置 → 模型」检查已配置的模型与渠道' } : {}),
      }
    } catch (error) {
      return {
        text,
        media: { groups: {} },
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /** 保存火山 MediaKit Key（独立配置，不写项目文件）。 */
  async saveMediaKit(input: Record<string, unknown>): Promise<MediaKitKeyStatus> {
    return saveMediaKitKey(this.ctx, input.key)
  }

  /** 清除本机保存的火山 MediaKit Key。 */
  async clearMediaKit(): Promise<MediaKitKeyStatus> {
    return clearMediaKitKey(this.ctx)
  }

  async tosStatus(): Promise<Record<string, unknown>> {
    return { ...await tosStatusOf(this.ctx, this.settings) }
  }

  async saveTos(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const patch: Partial<DramaSettings> = {}
    if (typeof input.tosEnabled === 'boolean') patch.tosEnabled = input.tosEnabled
    if (typeof input.tosRegion === 'string') patch.tosRegion = input.tosRegion
    if (typeof input.tosBucket === 'string') patch.tosBucket = input.tosBucket
    if (typeof input.tosEndpoint === 'string') patch.tosEndpoint = input.tosEndpoint
    if (typeof input.tosPrefix === 'string') patch.tosPrefix = input.tosPrefix
    if (typeof input.tosPublicBaseUrl === 'string') patch.tosPublicBaseUrl = input.tosPublicBaseUrl
    if (typeof input.tosUseForVideoFrame === 'boolean') patch.tosUseForVideoFrame = input.tosUseForVideoFrame
    if (input.artifactSync && typeof input.artifactSync === 'object') patch.artifactSync = cleanArtifactSync(input.artifactSync, this.settings.artifactSync)
    if (Object.keys(patch).length > 0) await this.updateSettings(patch)
    await saveTosCredentials(this.ctx, {
      accessKeyId: input.accessKeyId,
      secretAccessKey: input.secretAccessKey,
      sessionToken: input.sessionToken,
      clearSecrets: input.clearSecrets,
    })
    return { settings: this.getSettings(), tos: await tosStatusOf(this.ctx, this.settings) }
  }

  async tosTest(): Promise<Record<string, unknown>> {
    return testTos(this.ctx, this.settings)
  }

  async tosUpload(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const projectId = asText(input.projectId)
    const relative = asText(input.relative)
    const absolutePath = asText(input.path)
    if (!projectId) throw new Error('请提供 projectId')
    const filePath = relative ? await this.mediaFilePath(projectId, relative) : absolutePath
    if (!filePath) throw new Error('请提供 relative（项目内相对路径）或 path（本机绝对路径）')
    return {
      ...await uploadTosFile(this.ctx, this.settings, {
        filePath,
        projectId,
        relative: relative || filePath.split(/[\\/]/).pop() || 'artifact',
        ...(typeof input.key === 'string' && input.key.trim() ? { key: input.key.trim() } : {}),
      }),
    }
  }

  async assetsOf(id: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const root = projectDir(this.workspaceDir, id)
    const item = (file: string | undefined): Record<string, unknown> => file ? { relative: file, path: join(root, file) } : {}
    const withFile = (base: Record<string, unknown>, file: string | undefined): Record<string, unknown> => ({ ...base, ...item(file) })
    const frames: Array<Record<string, unknown>> = []
    const videos: Array<Record<string, unknown>> = []
    const audios: Array<Record<string, unknown>> = []
    for (const episode of project.episodes) {
      for (const beat of episode.beats) {
        if (beat.frameFile) frames.push({ episode: episode.index, beat: beat.index, ...item(beat.frameFile) })
        if (beat.videoFile) videos.push({ episode: episode.index, beat: beat.index, ...item(beat.videoFile) })
        if (beat.audioFile) audios.push({ episode: episode.index, beat: beat.index, ...item(beat.audioFile) })
      }
    }
    return {
      project: projectSummary(project),
      root,
      text: {
        source: item(project.sourceFile),
        stories: project.episodes.map(episode => withFile({ episode: episode.index }, episode.storyFile)).filter(row => row.relative),
        scripts: project.episodes.map(episode => ({
          episode: episode.index,
          script: item(episode.scriptFile),
          markdown: item(episode.scriptMdFile),
        })),
        subtitles: project.episodes.map(episode => withFile({ episode: episode.index }, episode.srtFile)).filter(row => row.relative),
      },
      library: await listLibrary(this.workspaceDir, id),
      media: {
        portraits: project.characters
          .map(character => withFile({ name: character.name }, character.portraitFile))
          .filter(row => row.relative),
        scenes: project.scenes.map(scene => withFile({ name: scene.name }, scene.imageFile)).filter(row => row.relative),
        frames,
        videos,
        audios,
        finals: project.episodes.map(episode => withFile({ episode: episode.index }, episode.finalFile)).filter(row => row.relative),
        enhanced: project.episodes.map(episode => withFile({ episode: episode.index }, episode.enhancedFile)).filter(row => row.relative),
        compose: project.episodes.map(episode => withFile({ episode: episode.index }, episode.composeFile)).filter(row => row.relative),
      },
    }
  }

  async assetChannel(): Promise<Record<string, unknown>> {
    return assetChannelStatusOf(this.ctx, this.settings)
  }

  async saveAssetChannel(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const patch: Partial<DramaSettings> = {}
    if (input.assetChannel === 'local' || input.assetChannel === 'aliyun' || input.assetChannel === 'tencent' || input.assetChannel === 'tos') patch.assetChannel = input.assetChannel
    if (typeof input.assetPublicBaseUrl === 'string') patch.assetPublicBaseUrl = input.assetPublicBaseUrl
    if (typeof input.aliyunOssRegion === 'string') patch.aliyunOssRegion = input.aliyunOssRegion
    if (typeof input.aliyunOssBucket === 'string') patch.aliyunOssBucket = input.aliyunOssBucket
    if (typeof input.aliyunOssEndpoint === 'string') patch.aliyunOssEndpoint = input.aliyunOssEndpoint
    if (typeof input.aliyunOssPrefix === 'string') patch.aliyunOssPrefix = input.aliyunOssPrefix
    if (typeof input.tencentCosRegion === 'string') patch.tencentCosRegion = input.tencentCosRegion
    if (typeof input.tencentCosBucket === 'string') patch.tencentCosBucket = input.tencentCosBucket
    if (typeof input.tencentCosPrefix === 'string') patch.tencentCosPrefix = input.tencentCosPrefix
    if (Object.keys(patch).length > 0) await this.updateSettings(patch)
    await saveAssetChannelCredentials(this.ctx, input)
    return { settings: this.getSettings(), channel: await assetChannelStatusOf(this.ctx, this.settings) }
  }

  async uploadAsset(req: IncomingMessage, projectId: string, rawName: string, folderId: string): Promise<Record<string, unknown>> {
    const id = projectId.trim()
    if (!id) throw new Error('请先选择项目')
    await loadProject(this.workspaceDir, id)
    const dir = join(projectDir(this.workspaceDir, id), 'assets', 'uploads')
    const saved = await saveUploadStream(req, dir, 'assets/uploads', rawName, 200 * 1024 * 1024)
    const entry = await upsertEntry(this.workspaceDir, id, { name: saved.name, relative: saved.relative, kind: 'uploads', folderId: folderId || null })
    if (this.settings.assetChannel !== 'local') {
      const external = await uploadAssetExternal(this.ctx, this.settings, { filePath: saved.path, projectId: id, relative: saved.relative })
      const updated = await attachExternal(this.workspaceDir, id, saved.relative, external)
      return { entry: updated || entry, bytes: saved.bytes, channel: this.settings.assetChannel }
    }
    return { entry, bytes: saved.bytes, channel: 'local' }
  }

  async uploadReference(req: IncomingMessage, projectId: string, rawName: string): Promise<Record<string, unknown>> {
    const id = projectId.trim()
    if (!id) throw new Error('请先选择项目')
    await loadProject(this.workspaceDir, id)
    const dir = join(projectDir(this.workspaceDir, id), 'references')
    const saved = await saveUploadStream(req, dir, 'references', rawName, 100 * 1024 * 1024)
    const entry = await upsertEntry(this.workspaceDir, id, { name: saved.name, relative: saved.relative, kind: 'references' })
    let url = ''
    if (this.settings.assetChannel === 'local') {
      const link = await createAssetToken(id, saved.relative)
      url = localAssetUrl(this.settings.assetPublicBaseUrl, link.token)
    } else {
      const external = await uploadAssetExternal(this.ctx, this.settings, { filePath: saved.path, projectId: id, relative: saved.relative })
      await attachExternal(this.workspaceDir, id, saved.relative, external)
      url = external.url
    }
    return { entry, bytes: saved.bytes, url, channel: this.settings.assetChannel }
  }

  async createAssetFolder(projectId: string, name: string): Promise<Record<string, unknown>> {
    return { ...await createFolder(this.workspaceDir, projectId, name) }
  }

  async deleteAssetFolder(projectId: string, id: string): Promise<Record<string, unknown>> {
    return deleteFolder(this.workspaceDir, projectId, id)
  }

  async removeAsset(projectId: string, id: string): Promise<Record<string, unknown>> {
    return { removed: await removeEntry(this.workspaceDir, projectId, id) }
  }

  async syncAssets(projectId: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, projectId)
    return { ...await syncMainline(this.workspaceDir, project) }
  }

  async assetLink(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const projectId = asText(input.projectId).trim()
    const relative = asText(input.relative).replace(/\\/g, '/').replace(/^\/+/, '')
    if (!projectId || !relative) throw new Error('请提供 projectId 与 relative')
    await loadProject(this.workspaceDir, projectId)
    await this.mediaFilePath(projectId, relative)
    const kindRaw = asText(input.kind)
    const kinds: AssetKind[] = ['uploads', 'references', 'portraits', 'scenes', 'frames', 'videos', 'audios', 'finals']
    const kind = kinds.includes(kindRaw as AssetKind) ? kindRaw as AssetKind : relative.startsWith('references/') ? 'references' : 'uploads'
    let entry = (await listLibrary(this.workspaceDir, projectId)).entries.find(item => item.relative === relative)
    if (!entry) {
      entry = await upsertEntry(this.workspaceDir, projectId, {
        name: asText(input.name) || relative.split('/').pop() || relative,
        relative,
        kind,
        folderId: typeof input.folderId === 'string' ? input.folderId : null,
      })
    }
    if (this.settings.assetChannel === 'local') {
      const link = await createAssetToken(projectId, relative)
      return { url: localAssetUrl(this.settings.assetPublicBaseUrl, link.token), expiresAt: link.expiresAt, channel: 'local', entry }
    }
    if (!entry.externalUrl) {
      const filePath = await this.mediaFilePath(projectId, relative)
      const external = await uploadAssetExternal(this.ctx, this.settings, { filePath, projectId, relative })
      entry = (await attachExternal(this.workspaceDir, projectId, relative, external)) || entry
    }
    return { url: entry.externalUrl, channel: this.settings.assetChannel, entry }
  }

  async assetChannelTest(): Promise<Record<string, unknown>> {
    if (this.settings.assetChannel === 'local') {
      const link = await createAssetToken('_healthcheck', 'healthcheck.txt')
      return { ok: Boolean(link.token), channel: 'local', url: localAssetUrl(this.settings.assetPublicBaseUrl, link.token) }
    }
    const dir = join(pluginRoot(), 'asset-test')
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(dir, { recursive: true })
    const filePath = join(dir, 'healthcheck.txt')
    await writeFile(filePath, 'AWBotDSH drama asset channel healthcheck\n', 'utf8')
    const external = await uploadAssetExternal(this.ctx, this.settings, { filePath, projectId: '_asset-channel-test', relative: 'healthcheck.txt' })
    return { ok: true, channel: external.channel, url: external.url, key: external.key }
  }

  startRun(
    id: string,
    options: { through?: 'text' | 'media' | 'final'; force?: boolean; targetEpisodes?: number; targetBeats?: number; owner?: string } = {},
  ): Record<string, unknown> {
    const through = options.through || 'text'
    return this.submit(id, '一键生产', controls => this.withProject(id, controls, async (pipe) => {
      const project = pipe.project
      if (!project.bible) await ingestSource(pipe)
      if (project.episodes.length === 0 || options.force) {
        await planEpisodes(pipe, options.targetEpisodes || project.style.targetEpisodes)
      }
      for (const episode of project.episodes) {
        if (!episode.story || options.force) await generateStory(pipe, episode.index)
      }
      for (const episode of project.episodes) {
        if (episode.beats.length === 0 || options.force) {
          await generateScript(pipe, episode.index, options.targetBeats || project.style.targetBeats)
        }
      }
      if (project.characters.length === 0 || options.force) await planCharacters(pipe)
      if (project.scenes.length === 0 || options.force) await planScenes(pipe)
      if (project.props.length === 0) await planProps(pipe)
      if (project.stages.prompts !== 'done' || options.force) await generatePrompts(pipe)
      if (through === 'text') return { through, project: projectSummary(project) }

      const media = await probeMediaGateway(this.ctx)
      if (!media.available) throw new Error(`文本主链已完成；媒体阶段未执行：${media.detail}`)
      const mediaOptions = options.force ? { force: true } : {}
      await generatePortraits(pipe, mediaOptions)
      await generateSceneImages(pipe, mediaOptions)
      await generateFrames(pipe, mediaOptions)
      await generateVideos(pipe, mediaOptions)
      await generateAudio(pipe, mediaOptions)
      if (through === 'final') await composeEpisodes(pipe, mediaOptions)
      return { through, project: projectSummary(project) }
    }), options.owner)
  }





  startIngest(id: string): Record<string, unknown> {
    return this.submit(id, '小说解析', controls => this.withProject(id, controls, pipe => ingestSource(pipe)))
  }

  startEpisodes(id: string, count?: number): Record<string, unknown> {
    return this.submit(id, '分集规划', controls => this.withProject(id, controls, pipe =>
      planEpisodes(pipe, Number(count) || pipe.project.style.targetEpisodes)))
  }

  startStory(id: string, episode?: number, notes?: string): Record<string, unknown> {
    return this.submit(id, notes ? '故事优化' : '故事生成', async (controls) => {
      const project = await loadProject(this.workspaceDir, id)
      const targets = episode ? [episode] : project.episodes.map(item => item.index)
      if (targets.length === 0) throw new Error('还没有分集，请先规划分集')
      const results: Record<string, unknown>[] = []
      controls.progress(0, targets.length, '生成故事')
      for (let index = 0; index < targets.length; index += 1) {
        const target = targets[index]
        if (target === undefined) continue
        const fresh = await loadProject(this.workspaceDir, id)
        const pipe = this.pipe(fresh, controls)
        const episodeState = notes
          ? await optimizeStory(pipe, target, notes)
          : await generateStory(pipe, target)
        results.push({ episode: target, title: episodeState.title, storyChars: episodeState.story.length })
        controls.progress(index + 1, targets.length, `第 ${target} 集故事完成`)
      }
      return { episodes: results }
    })
  }

  async saveStoryText(id: string, episode: number, story: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const pipe = this.pipe(project, null)
    const saved = await saveStory(pipe, episode, story)
    return { episode: saved.index, storyChars: saved.story.length, project: projectSummary(project) }
  }

  startScript(id: string, episode?: number, beats?: number): Record<string, unknown> {
    return this.submit(id, '剧本生成', async (controls) => {
      const project = await loadProject(this.workspaceDir, id)
      const targets = episode ? [episode] : project.episodes.map(item => item.index)
      if (targets.length === 0) throw new Error('还没有分集，请先规划分集')
      const results: Record<string, unknown>[] = []
      controls.progress(0, targets.length, '生成剧本')
      for (let index = 0; index < targets.length; index += 1) {
        const target = targets[index]
        if (target === undefined) continue
        const fresh = await loadProject(this.workspaceDir, id)
        const pipe = this.pipe(fresh, controls)
        const episodeState = await generateScript(pipe, target, Number(beats) || fresh.style.targetBeats)
        results.push({ episode: target, title: episodeState.title, beats: episodeState.beats.length })
        controls.progress(index + 1, targets.length, `第 ${target} 集剧本完成`)
      }
      return { episodes: results }
    })
  }

  startPlan(id: string, kind: 'characters' | 'scenes' | 'props'): Record<string, unknown> {
    return this.submit(id, kind === 'characters' ? '人物规划' : kind === 'scenes' ? '场景规划' : '道具规划', controls =>
      this.withProject(id, controls, async (pipe) => {
        if (kind === 'characters') return { characters: (await planCharacters(pipe)).length }
        if (kind === 'scenes') return { scenes: (await planScenes(pipe)).length }
        return { props: (await planProps(pipe)).length }
      }))
  }

  startPrompts(id: string): Record<string, unknown> {
    return this.submit(id, '分镜提示词', controls => this.withProject(id, controls, pipe => generatePrompts(pipe)))
  }

  startMedia(
    id: string,
    kind: string,
    options: { episode?: number; force?: boolean; resolution?: string; engine?: string; params?: Record<string, unknown> } = {},
  ): Record<string, unknown> {
    const labels: Record<string, string> = {
      portraits: '人物定妆照',
      scenes: '场景图',
      frames: '首帧',
      videos: '视频片段',
      audio: '配音',
      compose: '合成成片',
      enhance: '成片增强',
    }
    if (!labels[kind]) throw new Error('kind 只能是 portraits / scenes / frames / videos / audio / compose / enhance')
    const episodes = options.episode ? [options.episode] : undefined
    const nodeOptions = mediaParamsOf(options.params)
    return this.submit(id, labels[kind], controls => this.withProject(id, controls, async (pipe) => {
      const mediaOptions = {
        ...(episodes ? { episodes } : {}),
        ...(options.force ? { force: true } : {}),
        ...nodeOptions,
        ...(options.resolution && !nodeOptions.resolution ? { resolution: options.resolution } : {}),
      }
      if (kind === 'portraits') return generatePortraits(pipe, mediaOptions)
      if (kind === 'scenes') return generateSceneImages(pipe, mediaOptions)
      if (kind === 'frames') return generateFrames(pipe, mediaOptions)
      if (kind === 'videos') return generateVideos(pipe, mediaOptions)
      if (kind === 'audio') return generateAudio(pipe, mediaOptions)
      if (kind === 'enhance') return enhanceEpisodes(pipe, {
        ...mediaOptions,
        ...(options.resolution && !nodeOptions.resolution ? { resolution: options.resolution } : {}),
        ...(options.engine ? { engine: options.engine as 'auto' | 'volc' | 'local' } : {}),
      })
      return composeEpisodes(pipe, mediaOptions)
    }))
  }

  async exportProject(id: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const result = await exportProject(this.workspaceDir, project)
    project.stages.export = 'done'
    await saveProject(this.workspaceDir, project)
    return result
  }

  status(projectId?: string, jobId?: string): Record<string, unknown> {
    const jobs = this.jobs
    if (jobs === null) return jobId ? { job: null } : { jobs: [] }
    if (jobId) return { job: jobs.get(jobId as Parameters<typeof jobs.get>[0]) }
    return { jobs: jobs.list().filter(job => projectId === undefined || projectIdOf(job.label) === projectId).map(jobSummary) }
  }

  cancelJob(jobId: string): Record<string, unknown> {
    const jobs = this.jobs
    if (jobs === null) throw new Error(`任务 ${jobId} 不存在`)
    const job = jobs.get(jobId as Parameters<typeof jobs.get>[0])
    return { job: { ...job, cancel: jobs.kill(job.id, undefined, '用户取消') } }
  }

  async dispose(): Promise<void> {
    await this.toolbox.dispose()
  }

  toolboxCatalog(): ReturnType<DramaToolbox['catalog']> {
    return this.toolbox.catalog()
  }

  toolboxModels(): ReturnType<DramaToolbox['models']> {
    return this.toolbox.models()
  }

  toolboxTasks(projectId?: string): Record<string, unknown> {
    return { tasks: this.toolbox.list(projectId) }
  }

  toolboxTask(id: string): Record<string, unknown> {
    const task = this.toolbox.get(id)
    if (task === undefined) throw new Error(`工具任务 ${id} 不存在`)
    return { task }
  }

  toolboxSubmit(projectId: string, kind: unknown, input: unknown): Record<string, unknown> {
    return { task: this.toolbox.submit(projectId, kind, input) }
  }

  toolboxCancel(id: string): Record<string, unknown> {
    const task = this.toolbox.cancel(id)
    if (task === undefined) throw new Error(`工具任务 ${id} 不存在`)
    return { task }
  }

  toolboxUpload(req: Parameters<DramaToolbox['upload']>[0], projectId: string, name: string): ReturnType<DramaToolbox['upload']> {
    return this.toolbox.upload(req, projectId, name)
  }

  toolboxImport(projectId: string, localPath: string): ReturnType<DramaToolbox['importFile']> {
    return this.toolbox.importFile(projectId, localPath)
  }

  toolboxRunNow(projectId: string, kind: unknown, input: unknown, signal?: AbortSignal, owner?: string): Promise<unknown> {
    return this.toolbox.runNow(projectId, kind, input, signal, owner)
  }

  private pipe(project: ProjectState, controls: LegacyJobControls | null): PipelineContext {
    const signal = controls?.signal ?? new AbortController().signal
    return {
      workspaceDir: this.workspaceDir,
      project,
      llm: this.llm,
      settings: this.getSettings(),
      ctx: this.ctx,
      signal,
      save: () => saveProject(this.workspaceDir, project),
      progress: (done, total, label) => controls?.progress(done, total, label),
      log: line => controls?.log(line),
    }
  }

  private async withProject<T>(id: string, controls: LegacyJobControls, work: (pipe: PipelineContext) => Promise<T>): Promise<T> {
    const project = await loadProject(this.workspaceDir, id)
    return work(this.pipe(project, controls))
  }
}

/**
 * 节点配置 → 生成参数（白名单）。
 *
 * 配置值来自前端自由结构，越界或类型不符一律丢弃而不是报错：
 * 一个坏值不该让整次生成失败，但也绝不能原样透传给上游。
 * @param raw - 配置层写入的参数集合。
 * @returns 可安全用于生成流程的参数。
 */
export function mediaParamsOf(raw: Record<string, unknown> | undefined): {
  prompt?: string
  size?: string
  ratio?: string
  durationSec?: number
  resolution?: string
  superResolution?: boolean
  references?: string[]
  imageModel?: string
  videoModel?: string
} {
  const result: {
    prompt?: string
    size?: string
    ratio?: string
    durationSec?: number
    resolution?: string
    superResolution?: boolean
    references?: string[]
    imageModel?: string
    videoModel?: string
  } = {}
  if (!raw || typeof raw !== 'object') return result
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : ''
  if (prompt) result.prompt = prompt.slice(0, 4000)
  // Model ids come from the host catalog; only a plain id-shaped string is forwarded.
  for (const key of ['imageModel', 'videoModel'] as const) {
    const value = typeof raw[key] === 'string' ? raw[key].trim() : ''
    if (value && value.length <= 200 && /^[\w.:\/-]+$/u.test(value)) result[key] = value
  }
  const size = typeof raw.size === 'string' ? raw.size.trim() : ''
  if (/^\d{2,4}x\d{2,4}$/u.test(size)) result.size = size
  const ratio = typeof raw.ratio === 'string' ? raw.ratio.trim() : ''
  if ((RATIOS as readonly string[]).includes(ratio)) result.ratio = ratio
  const resolution = typeof raw.resolution === 'string' ? raw.resolution.trim() : ''
  if (resolution === '720p' || resolution === '1080p') result.resolution = resolution
  if (raw.superResolution === true || raw.superResolution === 'on') result.superResolution = true
  const referenceUrl = (item: unknown): string => {
    if (typeof item === 'string') return item.trim()
    if (item && typeof item === 'object' && typeof (item as { url?: unknown }).url === 'string') return (item as { url: string }).url.trim()
    return ''
  }
  const references = Array.isArray(raw.references)
    ? [...new Set(raw.references
      .map(referenceUrl)
      .filter(url => /^(https?:\/\/|\/drama-asset\/)/i.test(url))
      .map(url => url.slice(0, 2000)))]
    : []
  if (references.length > 0) result.references = references.slice(0, 8)
  const duration = Number(raw.durationSec)
  if (Number.isFinite(duration) && duration >= 2 && duration <= 30) result.durationSec = Math.round(duration)
  return result
}

/** 可选的画面比例，与上游 ratio 字段一致。 */
export const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const
