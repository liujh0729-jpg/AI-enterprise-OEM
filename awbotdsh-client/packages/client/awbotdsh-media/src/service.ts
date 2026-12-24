import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage } from 'node:http'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { DramaSettings, ProjectState, WhiteModelAsset } from './types.js'
import type {
  GarmentArtifact, GarmentDocument, GarmentEnvReport, GarmentExportFormat, GarmentSimulateInput, GarmentSimulateSummary,
  GarmentStageProp, GarmentSummary,
} from './contract/garment.js'
import type { Generate3dInput, Generate3dResult, Model3dCatalog } from './contract/model3d.js'
import type { StageActor, StageDocument } from './contract/stage.js'
import type { JobStarter } from './jobs-adapters.js'
import { JobProjects, jobSummary } from './jobs-adapters.js'
import type { JobEventLog } from './jobs/event-log.js'
import { JobStepJournal } from './jobs/step-journal.js'
import { createLlmRunner, type LlmRunner } from './llm.js'
import { assistPrompt, type PromptAssistInput, type PromptAssistResult } from './toolbox/prompt-assist.js'
import { loadSettingsReport, pluginRoot } from './settings.js'
import { bindRoot } from './tools/aipddcut/paths.js'
import { DramaToolbox } from './toolbox/service.js'
import { ToolTaskManager } from './toolbox/tasks.js'
import type { AutomationRecord } from './tools/aipddcut/automation-types.js'
import type { DetectedEditor } from './tools/aipddcut/editor.js'
import type { AipddCutToolBridge } from './tools/aipddcut/tools.js'
import type { MediaKitKeyStatus } from './media/mediakit.js'
import type { ModelCatalogPayload } from './models/model-catalog.js'
import type { PromptPresetPayload } from './story/prompt-presets.js'
import type { WhiteModelImportResult } from './library/white-model.js'
import type { DramaDeps } from './app/deps.js'
import { AssetService } from './app/asset-service.js'
import { BeatService } from './app/beat-service.js'
import { GenerationService } from './app/generation-service.js'
import { HarnessService } from './app/harness-service.js'
import { ModelService } from './app/model-service.js'
import { ProjectService } from './app/project-service.js'
import { StageService } from './app/stage-service.js'
import { GarmentService } from './app/garment-service.js'
import { SystemService, type DramaState } from './app/system-service.js'
import { ToolboxService } from './app/toolbox-service.js'
import { AipddCutService } from './app/aipddcut-service.js'

export type { DramaState } from './app/system-service.js'
export { mediaParamsOf } from './app/generation-service.js'
export { RATIOS } from './app/deps.js'

/**
 * 创作插件的 Composition Root。
 *
 * 只负责装配共享依赖（Context/jobs/settings/llm/toolbox）与各应用服务，
 * 并把既有的 public 方法原样转发出去；领域逻辑在 `src/app/*-service.ts`。
 * 单测用 `Object.create(CreationService.prototype)` 造桩：转发方法按需装配，
 * 桩上直接赋值的 `settings`/`jobs` 照旧生效。
 */
export class CreationService {
  private settings: DramaSettings
  private readonly llm: LlmRunner
  private readonly toolbox: DramaToolbox
  private depsCache: DramaDeps | undefined
  private projectsCache: JobProjects | undefined
  private journalCache: JobStepJournal | undefined
  private projectCache: ProjectService | undefined
  private beatCache: BeatService | undefined
  private assetCache: AssetService | undefined
  private modelCache: ModelService | undefined
  private generationCache: GenerationService | undefined
  private aipddcutCache: AipddCutService | undefined
  private toolboxCache: ToolboxService | undefined
  /** 桌面软件 harness 服务；测试经 static create 的选项预置。 */
  harnessCache: HarnessService | undefined
  private systemCache: SystemService | undefined
  private stageCache: StageService | undefined
  private garmentCache: GarmentService | undefined

  private constructor(
    private readonly ctx: Context,
    private readonly jobs: JobStarter | null,
    toolTasks: ToolTaskManager,
    settings: DramaSettings,
    /** settings.json 读取提示（版本较新或非法）；设置页据此显示提示，不阻止加载。 */
    private readonly settingsWarnings: readonly string[] = [],
  ) {
    this.settings = settings
    bindRoot(settings.aipddcutDir)
    this.llm = createLlmRunner(ctx, () => this.settings)
    this.toolbox = new DramaToolbox(ctx, () => this.workspaceDir, () => this.settings, this.llm, toolTasks)
  }

  /**
   * 组装一份创作服务。
   * @param ctx - 宿主上下文。
   * @param options - 可选的覆盖项；`harnessCollectionsDir` 只在测试里指向临时目录。
   */
  static async create(ctx: Context, options: { readonly harnessCollectionsDir?: string } = {}): Promise<CreationService> {
    const { settings, warnings } = await loadSettingsReport()
    for (const warning of warnings) ctx.logger.warn(`创作设置：${warning}`)
    const jobs = ctx.get('jobs') as JobStarter | undefined
    const toolTasks = new ToolTaskManager(join(pluginRoot(), 'tool-tasks.json'), jobs ?? null, ctx.logger)
    await toolTasks.init()
    const service = new CreationService(ctx, jobs ?? null, toolTasks, settings, warnings)
    if (options.harnessCollectionsDir !== undefined) {
      service.harnessCache = new HarnessService({ collectionsDir: options.harnessCollectionsDir })
    }
    return service
  }

  /** settings.json 读取提示；正常文件为空数组。 */
  getSettingsWarnings(): readonly string[] {
    return this.settingsWarnings
  }

  /** 创作工作区根目录：项目、产物与剪辑草稿都在其下。 */
  get workspaceDirectory(): string {
    return this.workspaceDir
  }

  private get workspaceDir(): string {
    return this.settings.workspaceDir
  }

  /** 提交时登记的 jobId→projectId；懒建以兼容 `Object.create` 桩。 */
  private get jobProjects(): JobProjects {
    return (this.projectsCache ??= new JobProjects())
  }

  /** Job Step 检查点日志：应用服务与 v1 SSE 共用这一份实例（同一条事件 id 序列）。 */
  private get jobJournal(): JobStepJournal {
    return (this.journalCache ??= new JobStepJournal())
  }

  /** `/api/creation/v1/jobs/{id}/events` 复用同一份事件日志；单测桩可能没有该入口。 */
  jobEventLog(): JobEventLog {
    return this.jobJournal.log()
  }

  /** 提示词助手：优化、反向词或按平台语法适配草稿。 */
  promptAssist(input: PromptAssistInput): Promise<PromptAssistResult> {
    return assistPrompt(this.llm, input)
  }

  private deps(): DramaDeps {
    this.depsCache ??= {
      ctx: this.ctx,
      jobs: this.jobs,
      jobProjects: this.jobProjects,
      journal: this.jobJournal,
      llm: this.llm,
      toolbox: this.toolbox,
      currentSettings: () => this.settings,
      replaceSettings: (next) => { this.settings = next },
      host: this,
    }
    return this.depsCache
  }

  private get project(): ProjectService {
    this.projectCache ??= new ProjectService(this.deps())
    return this.projectCache
  }

  private get beat(): BeatService {
    this.beatCache ??= new BeatService(this.deps())
    return this.beatCache
  }

  private get asset(): AssetService {
    this.assetCache ??= new AssetService(this.deps())
    return this.assetCache
  }

  private get model(): ModelService {
    this.modelCache ??= new ModelService(this.deps())
    return this.modelCache
  }

  private get generation(): GenerationService {
    this.generationCache ??= new GenerationService(this.deps())
    return this.generationCache
  }

  private get aipddcut(): AipddCutService {
    this.aipddcutCache ??= new AipddCutService(this.deps())
    return this.aipddcutCache
  }

  private get toolboxApp(): ToolboxService {
    this.toolboxCache ??= new ToolboxService(this.deps())
    return this.toolboxCache
  }

  /** 桌面软件 harness：能力发现与 OBS 场景集合读写（API 层只经这里调用）。 */
  harness(): HarnessService {
    this.harnessCache ??= new HarnessService()
    return this.harnessCache
  }

  private get system(): SystemService {
    this.systemCache ??= new SystemService(this.deps())
    return this.systemCache
  }

  private get stage(): StageService {
    this.stageCache ??= new StageService(this.deps())
    return this.stageCache
  }

  private get garment(): GarmentService {
    this.garmentCache ??= new GarmentService(this.deps())
    return this.garmentCache
  }

  /** 3D 导演台列表（索引视图）。 */
  async stageList(projectId: string): Promise<Record<string, unknown>> {
    return this.stage.listStages(projectId)
  }

  /** 读取单个 3D 导演台文档。 */
  async stageOf(projectId: string, stageId: string) {
    return this.stage.getStage(projectId, stageId)
  }

  /** 新建 3D 导演台。 */
  async createStage(projectId: string, title: string) {
    return this.stage.createStage(projectId, title)
  }

  /** 保存 3D 导演台文档。 */
  async saveStage(document: unknown) {
    return this.stage.saveStage(document)
  }

  /** 删除 3D 导演台。 */
  async deleteStage(projectId: string, stageId: string, confirm: boolean): Promise<Record<string, unknown>> {
    return this.stage.deleteStage(projectId, stageId, confirm)
  }

  /** 导演台增量编辑（Agent 工具用）。 */
  async editStage(projectId: string, stageId: string, action: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.stage.editStage(projectId, stageId, action, input)
  }

  /** 自然语言规划场景并合并进导演台（Agent 工具 plan）。 */
  async planStage(projectId: string, stageId: string, prompt: string): Promise<Record<string, unknown>> {
    return this.stage.planStage(projectId, stageId, prompt)
  }

  /** 图片生成 3D 可用的模型目录（DSH 模型网关里的模型 + 当前默认）。 */
  async model3dCatalog(): Promise<Model3dCatalog> {
    return this.garment.model3dCatalog()
  }

  /** 图片生成 3D 并加入导演台活动镜头。 */
  async stageGenerate3d(
    input: Generate3dInput & { stageId: string },
  ): Promise<Generate3dResult & { stage?: StageDocument; actor?: StageActor }> {
    return this.stage.generate3d(input)
  }

  /** Blender 可用性检查。 */
  async blenderStatus(blenderBin?: string): Promise<{ available: boolean; version?: string }> {
    return this.stage.blenderStatus(blenderBin)
  }

  /** 把 .blend 转成项目内 GLB。 */
  async importBlend(projectId: string, blendPath: string, blenderBin?: string): Promise<{ file: string; elapsedMs: number }> {
    return this.stage.importBlend(projectId, blendPath, blenderBin)
  }

  /** 3D 服装设计：环境总报告（内置引擎始终就绪，无需外部软件）。 */
  async garmentEnv(): Promise<GarmentEnvReport> {
    return this.garment.envReport()
  }

  /** 3D 服装设计：内置版型模板列表。 */
  garmentTemplates(): Array<{ id: string; name: string; nameEn: string; pieceCount: number }> {
    return this.garment.templates()
  }

  /** 3D 服装设计：项目款式列表。 */
  async garmentList(projectId: string): Promise<{ garments: GarmentSummary[]; broken: string[] }> {
    return this.garment.listGarments(projectId)
  }

  /** 3D 服装设计：读取单个款式文档。 */
  async garmentOf(projectId: string, garmentId: string): Promise<GarmentDocument> {
    return this.garment.getGarment(projectId, garmentId)
  }

  /** 3D 服装设计：新建款式（可按版型模板）。 */
  async createGarment(projectId: string, title: string, templateId?: string): Promise<GarmentDocument> {
    return this.garment.createGarment(projectId, title, templateId ?? '')
  }

  /** 3D 服装设计：保存款式文档。 */
  async saveGarment(document: unknown): Promise<GarmentDocument> {
    return this.garment.saveGarment(document)
  }

  /** 3D 服装设计：上传图片生成 3D 模型并登记到款式（不传 garmentId 时新建款式）。 */
  async garmentGenerate3d(
    input: Generate3dInput & { garmentId?: string },
  ): Promise<Generate3dResult & { garment?: GarmentDocument }> {
    return this.garment.generate3d(input)
  }

  /** 3D 服装设计：删除款式（需 confirm）。 */
  async deleteGarment(projectId: string, garmentId: string, confirm: boolean): Promise<{ deleted: string }> {
    return this.garment.deleteGarment(projectId, garmentId, confirm)
  }

  /** 3D 服装设计：宿主端布料模拟（PBD 纯函数解算）。 */
  async simulateGarment(input: GarmentSimulateInput): Promise<GarmentSimulateSummary> {
    return this.garment.simulateGarment(input)
  }

  /** 3D 服装设计：导出模型 / 纸样 / 上传渲染的快照与视频。 */
  /** 3D 服装设计：导入外部 3D 模型（GLB / GLTF / FBX）并登记为舞台物件。 */
  async garmentImportModel(input: {
    readonly projectId: string
    readonly garmentId: string
    readonly base64: string
    readonly format: string
    readonly name?: string
  }): Promise<{ readonly prop: GarmentStageProp; readonly garment: GarmentDocument }> {
    return this.garment.importGarmentModel(input)
  }

  async exportGarment(input: {
    projectId: string
    garmentId: string
    format: GarmentExportFormat
    frame?: number
    base64?: string
    text?: string
  }): Promise<GarmentArtifact> {
    return this.garment.exportGarment(input)
  }

  /** 接收导演台导出文件并登记为白模素材。 */
  async exportStage(input: {
    projectId: string
    stageId: string
    shotId?: string
    mime: string
    base64: string
    frames?: number
    fps?: number
    codec?: string
  }): Promise<{ file: string; url: string; asset: Record<string, unknown> }> {
    const { asset, ...rest } = await this.stage.exportStage(input)
    return { ...rest, asset: { ...asset } }
  }

  getSettings(): DramaSettings {
    return this.system.getSettings()
  }

  async updateSettings(patch: Partial<DramaSettings>): Promise<DramaSettings> {
    return this.system.updateSettings(patch)
  }

  async planAipddCutAutomation(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.planAipddCutAutomation(body)
  }

  async replanAipddCutSegment(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.replanAipddCutSegment(body)
  }

  async aipddcutEditorAction(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.aipddcutEditorAction(body)
  }

  async aipddcutEditorPolish(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.aipddcutEditorPolish(body)
  }

  async aipddcutEditorAgent(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.aipddcutEditorAgent(body)
  }

  async startAipddCutAutomation(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.startAipddCutAutomation(body)
  }

  async batchAipddCutAutomation(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.batchAipddCutAutomation(body)
  }

  async cancelAipddCutAutomation(id: string): Promise<Record<string, unknown>> {
    return this.aipddcut.cancelAipddCutAutomation(id)
  }

  async aipddcutAutomation(id: string): Promise<AutomationRecord> {
    return this.aipddcut.aipddcutAutomation(id)
  }

  async recentAipddCutAutomations(limit = 10): Promise<AutomationRecord[]> {
    return this.aipddcut.recentAipddCutAutomations(limit)
  }

  async resumeAipddCutAutomation(id: string): Promise<Record<string, unknown>> {
    return this.aipddcut.resumeAipddCutAutomation(id)
  }

  async aipddcutAutomations(): Promise<AutomationRecord[]> {
    return this.aipddcut.aipddcutAutomations()
  }

  async aipddcutAutomationPreview(id: string): Promise<string> {
    return this.aipddcut.aipddcutAutomationPreview(id)
  }

  async openAipddCutEditor(editor: string): Promise<DetectedEditor> {
    return this.aipddcut.openAipddCutEditor(editor)
  }

  aipddcutTemplatePreviewRelative(id: string): string | null {
    return this.aipddcut.aipddcutTemplatePreviewRelative(id)
  }

  async aipddcutLibrary(): Promise<Record<string, unknown>> {
    return this.aipddcut.aipddcutLibrary()
  }

  aipddcutDraftCover(id: string): string {
    return this.aipddcut.aipddcutDraftCover(id)
  }

  async aipddcutDraftAction(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.aipddcutDraftAction(body)
  }

  async aipddcutTemplateAction(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.aipddcutTemplateAction(body)
  }

  /** 自建模板封面文件（视频或图片）；没有封面返回 null。 */
  async aipddcutTemplateCover(id: string): Promise<{ file: string; kind: 'video' | 'image' } | null> {
    return this.aipddcut.aipddcutTemplateCover(id)
  }

  async aipddcutPresetAction(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.aipddcutPresetAction(body)
  }

  async aipddcutNleExport(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.aipddcut.aipddcutNleExport(body)
  }

  /** 下载真实导出渲染的成品文件：id 与文件名都校验，越界或不存在返回 null。 */
  aipddcutEditorExportFile(documentId: string, file: string): string | null {
    return this.aipddcut.aipddcutEditorExportFile(documentId, file)
  }

  /** 剪辑器预览用的本地媒体文件：只接受媒体扩展名的绝对路径。 */
  aipddcutEditorLocalMedia(path: string): string | null {
    return this.aipddcut.aipddcutEditorLocalMedia(path)
  }

  aipddcutToolBridge(): AipddCutToolBridge {
    return this.aipddcut.aipddcutToolBridge()
  }

  async modelCatalog(): Promise<Record<string, unknown>> {
    return this.model.modelCatalog()
  }

  async capabilityCatalog(): Promise<ModelCatalogPayload> {
    return this.model.capabilityCatalog()
  }

  async mediaModels(): Promise<Record<string, unknown>> {
    return this.model.mediaModels()
  }

  async state(): Promise<DramaState> {
    return this.system.state()
  }

  async check(): Promise<Record<string, unknown>> {
    return this.system.check()
  }

  /** 选题调研：按关键词搜索三平台公开内容；只读、按次计费，不下载素材。 */
  async researchMedia(input: {
    platform: unknown
    keyword: unknown
    maxResults?: unknown
    billing?: unknown
    signal?: AbortSignal
  }): Promise<unknown> {
    return this.system.researchMedia(input)
  }

  async projects(): Promise<Array<Record<string, unknown>>> {
    return this.project.projects()
  }

  async projectDetail(id: string): Promise<Record<string, unknown>> {
    return this.project.projectDetail(id)
  }

  async create(input: Record<string, unknown>): Promise<ProjectState> {
    return this.project.create(input)
  }

  async saveStyleOf(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.project.saveStyleOf(id, input)
  }

  async importFromPath(input: Record<string, unknown>): Promise<ProjectState> {
    return this.project.importFromPath(input)
  }

  async deleteProject(id: string, confirm: boolean): Promise<Record<string, unknown>> {
    return this.project.deleteProject(id, confirm)
  }

  async sourceOf(id: string): Promise<Record<string, unknown>> {
    return this.project.sourceOf(id)
  }

  async saveSourceOf(id: string, text: string): Promise<Record<string, unknown>> {
    return this.project.saveSourceOf(id, text)
  }

  async canvasOf(id: string): Promise<Record<string, unknown>> {
    return this.project.canvasOf(id)
  }

  async saveCanvasOf(id: string, positions: unknown, layoutVersion?: unknown, edges?: unknown): Promise<Record<string, unknown>> {
    return this.project.saveCanvasOf(id, positions, layoutVersion, edges)
  }

  async configsOf(id: string): Promise<Record<string, unknown>> {
    return this.project.configsOf(id)
  }

  async saveConfigsOf(id: string, configs: unknown): Promise<Record<string, unknown>> {
    return this.project.saveConfigsOf(id, configs)
  }

  async beatContextOf(id: string, episode: unknown, beat: unknown): Promise<Record<string, unknown>> {
    return this.beat.beatContextOf(id, episode, beat)
  }

  async saveBeatContextOf(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.beat.saveBeatContextOf(id, input)
  }

  async patchBeatsOf(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.beat.patchBeatsOf(id, input)
  }

  async reorderBeatsOf(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.beat.reorderBeatsOf(id, input)
  }

  async researchOf(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.system.researchOf(input)
  }

  async listNodeAssetsOf(projectId: string, nodeId: unknown): Promise<Record<string, unknown>> {
    return this.beat.listNodeAssetsOf(projectId, nodeId)
  }

  async uploadNodeAssetOf(
    req: IncomingMessage,
    projectId: string,
    nodeId: unknown,
    rawName: string,
  ): Promise<Record<string, unknown>> {
    return this.beat.uploadNodeAssetOf(req, projectId, nodeId, rawName)
  }

  async removeNodeAssetOf(projectId: string, nodeId: unknown, assetId: unknown): Promise<Record<string, unknown>> {
    return this.beat.removeNodeAssetOf(projectId, nodeId, assetId)
  }

  async promptPresets(id: string): Promise<PromptPresetPayload> {
    return this.project.promptPresets(id)
  }

  async savePromptPreset(id: string, key: unknown, value: unknown, reset: boolean): Promise<PromptPresetPayload> {
    return this.project.savePromptPreset(id, key, value, reset)
  }

  async mediaFilePath(id: string, rel: string): Promise<string> {
    return this.project.mediaFilePath(id, rel)
  }

  async assetsOf(id: string): Promise<Record<string, unknown>> {
    return this.asset.assetsOf(id)
  }

  async artifactsOf(id: string): Promise<Record<string, unknown>> {
    return this.asset.artifactsOf(id)
  }

  async assetChannel(): Promise<Record<string, unknown>> {
    return this.asset.assetChannel()
  }

  async saveAssetChannel(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.asset.saveAssetChannel(input)
  }

  async uploadAsset(req: IncomingMessage, projectId: string, rawName: string, folderId: string): Promise<Record<string, unknown>> {
    return this.asset.uploadAsset(req, projectId, rawName, folderId)
  }

  async uploadReference(req: IncomingMessage, projectId: string, rawName: string): Promise<Record<string, unknown>> {
    return this.asset.uploadReference(req, projectId, rawName)
  }

  async createAssetFolder(projectId: string, name: string): Promise<Record<string, unknown>> {
    return this.asset.createAssetFolder(projectId, name)
  }

  async deleteAssetFolder(projectId: string, id: string): Promise<Record<string, unknown>> {
    return this.asset.deleteAssetFolder(projectId, id)
  }

  async removeAsset(projectId: string, id: string): Promise<Record<string, unknown>> {
    return this.asset.removeAsset(projectId, id)
  }

  async listWhiteModels(projectId: string): Promise<{ projectId: string; whiteModels: WhiteModelAsset[] }> {
    return this.asset.listWhiteModels(projectId)
  }

  async importWhiteModel(projectId: string, input: Record<string, unknown>): Promise<WhiteModelImportResult> {
    return this.asset.importWhiteModel(projectId, input)
  }

  async removeWhiteModel(projectId: string, id: string): Promise<{ removed: WhiteModelAsset }> {
    return this.asset.removeWhiteModel(projectId, id)
  }

  async syncAssets(projectId: string): Promise<Record<string, unknown>> {
    return this.asset.syncAssets(projectId)
  }

  async assetLink(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.asset.assetLink(input)
  }

  async assetChannelTest(): Promise<Record<string, unknown>> {
    return this.asset.assetChannelTest()
  }

  startRun(
    id: string,
    options: { through?: 'text' | 'media' | 'final'; force?: boolean; targetEpisodes?: number; targetBeats?: number; owner?: string } = {},
  ): Record<string, unknown> {
    return this.generation.startRun(id, options)
  }

  startIngest(id: string): Record<string, unknown> {
    return this.generation.startIngest(id)
  }

  startEpisodes(id: string, count?: number): Record<string, unknown> {
    return this.generation.startEpisodes(id, count)
  }

  startStory(id: string, episode?: number, notes?: string): Record<string, unknown> {
    return this.generation.startStory(id, episode, notes)
  }

  async saveStoryText(id: string, episode: number, story: string): Promise<Record<string, unknown>> {
    return this.generation.saveStoryText(id, episode, story)
  }

  startScript(id: string, episode?: number, beats?: number): Record<string, unknown> {
    return this.generation.startScript(id, episode, beats)
  }

  startPlan(id: string, kind: 'characters' | 'scenes' | 'props'): Record<string, unknown> {
    return this.generation.startPlan(id, kind)
  }

  startPrompts(id: string): Record<string, unknown> {
    return this.generation.startPrompts(id)
  }

  startMedia(
    id: string,
    kind: string,
    options: { episode?: number; force?: boolean; resolution?: string; engine?: string; params?: Record<string, unknown> } = {},
  ): Record<string, unknown> {
    return this.generation.startMedia(id, kind, options)
  }

  async exportProject(id: string): Promise<Record<string, unknown>> {
    return this.project.exportProject(id)
  }

  /**
   * 任务状态 / 列表：projectId 只读提交时登记的显式元数据，label 仅作展示。
   *
   * 旧任务或重启后的任务没有登记时 projectId 为空并标记 `projectIdKnown:false`，
   * 不从标签反解；任务本身仍照常出现在列表里。
   * @param projectId - 只看该项目；省略时返回任务注册表可见的全部任务。
   * @param jobId - 单个任务 id；未知 id 由注册表抛错（与改造前一致）。
   */
  status(projectId?: string, jobId?: string): Record<string, unknown> {
    // 单测桩用 Object.create 造宿主，`jobs` 可能未赋值，仍按「未加载」处理。
    const jobs = this.jobs as JobStarter | null | undefined
    if (jobs === null || jobs === undefined) return jobId ? { job: null } : { jobs: [] }
    if (jobId) {
      try {
        return { job: this.jobProjects.view(jobs.get(jobId as Parameters<typeof jobs.get>[0])) }
      } catch (error) {
        // 工具箱任务 id（`tool_…`）不是宿主任务 id：映射成对应宿主任务，
        // 或直接由工具任务记录给出任务视图。否则 `/jobs/{id}` 与事件流都会失败，
        // 编辑器拿不到终态，只能卡在「生成中」直到超时。
        const mapped = this.toolTaskJobView(jobId)
        if (mapped !== null) return { job: mapped }
        throw error
      }
    }
    const rows = jobs.list()
      .filter(job => projectId === undefined || this.jobProjects.projectIdOf(job.id) === projectId)
      .map(job => jobSummary(this.jobProjects.view(job)))
    return { jobs: rows }
  }

  /** Job-shaped view of one tool task; null when the id is not a tool task. */
  private toolTaskJobView(taskId: string): object | null {
    if (!taskId.startsWith('tool_')) return null
    // 单测桩可能没有装配 toolbox 字段。
    const toolbox = this.toolbox as DramaToolbox | undefined
    const task = toolbox?.get(taskId)
    if (task === undefined || task === null) return null
    const jobs = this.jobs as JobStarter | null | undefined
    if (jobs !== null && jobs !== undefined && task.harnessJobId !== undefined) {
      try {
        return this.jobProjects.view(jobs.get(task.harnessJobId as Parameters<typeof jobs.get>[0]))
      } catch {
        // 宿主任务已被收起：退回由工具任务记录合成任务视图（状态与错误仍完整）。
      }
    }
    const hostStatus = task.status === 'done' ? 'completed' : task.status === 'cancelled' ? 'killed' : task.status
    const created = Date.parse(task.createdAt)
    const updated = Date.parse(task.updatedAt)
    return {
      id: task.id,
      kind: 'drama',
      label: task.kind,
      status: hostStatus === 'queued' || hostStatus === 'running' ? 'running' : hostStatus,
      progress: task.progress.label,
      ...(task.error === undefined ? {} : { detail: task.error }),
      startedAt: Number.isFinite(created) ? created : Date.now(),
      ...(Number.isFinite(updated) ? { finishedAt: updated } : {}),
    }
  }

  cancelJob(jobId: string): Record<string, unknown> {
    return this.generation.cancelJob(jobId)
  }

  /**
   * 断点恢复：只重跑失败且可重试的 Step；无可恢复 Step 时抛 CONFLICT（409）。
   * @param jobId - 要恢复的失败任务。
   */
  resumeJob(jobId: string): Record<string, unknown> {
    return this.generation.resumeJob(jobId)
  }

  async dispose(): Promise<void> {
    await this.toolboxApp.dispose()
  }

  toolboxCatalog(): ReturnType<DramaToolbox['catalog']> {
    return this.toolboxApp.toolboxCatalog()
  }

  toolboxModels(): ReturnType<DramaToolbox['models']> {
    return this.toolboxApp.toolboxModels()
  }

  toolboxTasks(projectId?: string): Record<string, unknown> {
    return this.toolboxApp.toolboxTasks(projectId)
  }

  toolboxTask(id: string): Record<string, unknown> {
    return this.toolboxApp.toolboxTask(id)
  }

  toolboxSubmit(projectId: string, kind: unknown, input: unknown): Record<string, unknown> {
    return this.toolboxApp.toolboxSubmit(projectId, kind, input)
  }

  toolboxCancel(id: string): Record<string, unknown> {
    return this.toolboxApp.toolboxCancel(id)
  }

  toolboxUpload(req: Parameters<DramaToolbox['upload']>[0], projectId: string, name: string): ReturnType<DramaToolbox['upload']> {
    return this.toolboxApp.toolboxUpload(req, projectId, name)
  }

  toolboxImport(projectId: string, localPath: string): ReturnType<DramaToolbox['importFile']> {
    return this.toolboxApp.toolboxImport(projectId, localPath)
  }

  toolboxRunNow(projectId: string, kind: unknown, input: unknown, signal?: AbortSignal, owner?: string): Promise<unknown> {
    return this.toolboxApp.toolboxRunNow(projectId, kind, input, signal, owner)
  }

  async saveMediaKit(input: Record<string, unknown>): Promise<MediaKitKeyStatus> {
    return this.system.saveMediaKit(input)
  }

  async clearMediaKit(): Promise<MediaKitKeyStatus> {
    return this.system.clearMediaKit()
  }

  async tosStatus(): Promise<Record<string, unknown>> {
    return this.system.tosStatus()
  }

  async saveTos(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.system.saveTos(input)
  }

  async tosTest(): Promise<Record<string, unknown>> {
    return this.system.tosTest()
  }

  async tosUpload(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.system.tosUpload(input)
  }
}

/** 旧名别名：新代码使用 {@link CreationService}；仅保留给既有注入与单测。 */
export { CreationService as DramaService }

/** 内部主名：DramaState 的系统状态读模型别名；新代码优先使用本名。 */
export type CreationState = DramaState
