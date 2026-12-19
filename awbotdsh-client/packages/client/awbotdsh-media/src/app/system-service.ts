import type { DramaSettings, MediaStatus } from '../types.js'
import { realpath } from 'node:fs/promises'
import { jobSummary } from '../jobs-adapters.js'
import { researchMedia } from '../media/media-research.js'
import { probeMediaGateway, probeMediaGateways } from '../media/backend.js'
import { saveTosCredentials, testTos, tosStatus as tosStatusOf, uploadTosFile, CLOUD_ASSET_SOURCE_HINT } from '../media/tos.js'
import { assetChannelStatus as assetChannelStatusOf } from '../media/asset-oss.js'
import { clearMediaKitKey, mediaKitKeyStatus, saveMediaKitKey, type MediaKitKeyStatus } from '../media/mediakit.js'
import { cleanArtifactSync } from '../settings.js'
import { listProjects, projectSummary, projectDir } from '../store.js'
import { probeEncoderAvailability } from '../pipeline/encoder.js'
import { describeDependencies, probeDependencies } from '../pipeline/dependencies.js'
import { hostModelDefaults, type HostModelDefault, type ModelCategory } from '../toolbox/models.js'
import { AppService, asText, settingsCopy, updateDramaSettings } from './deps.js'
import { tosUploadRelative } from './project-service.js'

export interface DramaState {
  settings: DramaSettings
  /** settings.json 读取提示（版本较新或非法）；空数组表示正常。 */
  settingsWarnings: readonly string[]
  workspaceDir: string
  media: MediaStatus
  tos: unknown
  assetChannel: unknown
  mediakit: MediaKitKeyStatus
  defaultSelection: { provider: string; model: string } | null
  /** 宿主/平台的分类模型默认；创作字段为空时按分类继承，面板据此显示「继承全局默认」。 */
  modelDefaults: Record<ModelCategory, HostModelDefault>
  projects: Array<Record<string, unknown>>
  jobs: Array<Record<string, unknown>>
}

/** Settings/Research/Media 基础设施上下文：设置、状态、密钥通道与选题调研。 */
export class SystemService extends AppService {
  getSettings(): DramaSettings {
    return settingsCopy(this.currentSettings())
  }

  async updateSettings(patch: Partial<DramaSettings>): Promise<DramaSettings> {
    return updateDramaSettings(this.deps, patch)
  }

  async state(): Promise<DramaState> {
    const settings = this.currentSettings()
    const projects = (await listProjects(this.workspaceDir)).map(projectSummary)
    return {
      settings: this.getSettings(),
      settingsWarnings: this.deps.host.getSettingsWarnings(),
      workspaceDir: this.workspaceDir,
      media: await probeMediaGateway(this.ctx),
      tos: await tosStatusOf(this.ctx, settings),
      assetChannel: await assetChannelStatusOf(this.ctx, settings),
      mediakit: await mediaKitKeyStatus(this.ctx),
      defaultSelection: this.defaultSelection(),
      modelDefaults: hostModelDefaults(this.ctx),
      projects,
      jobs: this.jobs?.list().map(job => jobSummary(this.deps.jobProjects.view(job))) ?? [],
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
      tos: await tosStatusOf(this.ctx, this.currentSettings()),
      workspaceDir: this.workspaceDir,      projectCount: projects.length,
      ffmpeg: '合成使用本机 ffmpeg；没有时只写 compose.json 并保留逐段视频',
      // 硬件编码器的可用性（NVENC/QSV/AMF/VideoToolbox），不可用时说明会用软件编码。
      videoEncoder: await probeEncoderAvailability().catch((error: unknown) => ({ available: false, encoder: 'libx264', detail: `编码器探测失败，将使用软件编码：${error instanceof Error ? error.message : String(error)}` })),
      // 可选运行时（ffmpeg/ffprobe）：是否就绪与缺失时的安装建议。
      dependencies: describeDependencies(await probeDependencies().catch(() => [])),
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
    return researchMedia(this.ctx.get('awbotdshMediaApi'), input)
  }

  /**
   * 通用节点接口：选题研究（只读转发 awbotdsh-api-link 的媒体搜索）。
   * 本接口不做任何计费记账；限流与扣费由接口插件按平台规则执行，
   * 返回里原样带上 `costNote` / `notices`，界面据此提示按次计费。
   */
  async researchOf(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const result = await this.deps.host.researchMedia({
      platform: input.platform,
      keyword: input.keyword,
      maxResults: input.limit,
    })
    return { ...(result as Record<string, unknown>) }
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
    return { ...await tosStatusOf(this.ctx, this.currentSettings()) }
  }

  async saveTos(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const current = this.currentSettings()
    const patch: Partial<DramaSettings> = {}
    if (typeof input.tosEnabled === 'boolean') patch.tosEnabled = input.tosEnabled
    if (typeof input.tosRegion === 'string') patch.tosRegion = input.tosRegion
    if (typeof input.tosBucket === 'string') patch.tosBucket = input.tosBucket
    if (typeof input.tosEndpoint === 'string') patch.tosEndpoint = input.tosEndpoint
    if (typeof input.tosPrefix === 'string') patch.tosPrefix = input.tosPrefix
    if (typeof input.tosPublicBaseUrl === 'string') patch.tosPublicBaseUrl = input.tosPublicBaseUrl
    if (typeof input.tosUseForVideoFrame === 'boolean') patch.tosUseForVideoFrame = input.tosUseForVideoFrame
    if (input.artifactSync && typeof input.artifactSync === 'object') patch.artifactSync = cleanArtifactSync(input.artifactSync, current.artifactSync)
    if (Object.keys(patch).length > 0) await this.deps.host.updateSettings(patch)
    await saveTosCredentials(this.ctx, {
      accessKeyId: input.accessKeyId,
      secretAccessKey: input.secretAccessKey,
      sessionToken: input.sessionToken,
      clearSecrets: input.clearSecrets,
    })
    return { settings: this.deps.host.getSettings(), tos: await tosStatusOf(this.ctx, this.currentSettings()) }
  }

  async tosTest(): Promise<Record<string, unknown>> {
    return testTos(this.ctx, this.currentSettings())
  }

  /**
   * 把项目素材上传到云端资产来源。
   *
   * 数字资产管理是资产主通道：平台数字资产可用时优先走它；TOS 只在用户于数字资产管理里
   * 显式选择它作为对象存储来源时使用（已存配置继续兼容读取，不删除）。
   * 只读取项目工作区内的文件：`relative` 经项目目录 realpath 校验（见媒体路径策略），
   * `path` 仅是 `relative` 的兼容别名，绝对路径、符号链接逃逸与敏感目录一律拒绝。
   * @param input - 请求体：projectId、relative（或兼容的 path）、可选 key。
   */
  async tosUpload(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const projectId = asText(input.projectId).trim()
    if (!projectId) throw new Error('请提供 projectId：上传只接受项目工作区内的相对路径（projectId + relative）')
    const relative = tosUploadRelative({ relative: input.relative, path: input.path })
    const filePath = await this.deps.host.mediaFilePath(projectId, relative)
    const rootDir = await realpath(projectDir(this.workspaceDir, projectId)).catch(() => '')
    if (!rootDir) throw new Error(`项目目录不存在：${projectId}`)
    const assets = this.ctx.get('awbotdshPlatformAssets') as
      | { upload(input: { path: string; filename?: string }): Promise<{ id: number; url: string }> }
      | undefined
    if (assets !== undefined) {
      const uploaded = await assets.upload({ path: filePath, filename: relative.split('/').pop() || 'asset' })
      return { channel: 'platform', key: String(uploaded.id), url: uploaded.url, publicUrl: uploaded.url }
    }
    if (this.currentSettings().assetChannel !== 'tos') throw new Error(CLOUD_ASSET_SOURCE_HINT)
    return {
      ...await uploadTosFile(this.ctx, this.currentSettings(), {
        filePath,
        projectId,
        relative,
        rootDir,
        ...(typeof input.key === 'string' && input.key.trim() ? { key: input.key.trim() } : {}),
      }),
    }
  }
}
