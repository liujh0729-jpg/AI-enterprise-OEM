import { unlink } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import type { DramaSettings, WhiteModelAsset } from '../types.js'
import { attachExternalOrRollback, ExternalAttachError, signedLibrary } from '../assets/external.js'
import { projectArtifacts, projectMediaUrl } from '../assets/artifact-bindings.js'
import { saveUploadStream } from '../assets/files.js'
import { createAssetToken, localAssetReachable, localAssetUrl, normalizeAssetPublicBaseUrl, LOCAL_PUBLIC_URL_REQUIRED } from '../assets/link.js'
import {
  createFolder,
  deleteFolder,
  isAssetLedgerKind,
  listLibrary,
  removeEntry,
  syncMainline,
  upsertEntry,
  type AssetEntry,
} from '../assets/library.js'
import { assetChannelStatus as assetChannelStatusOf, platformAssetsReady, requirePlatformAssets, saveAssetChannelCredentials, uploadAssetExternal } from '../media/asset-oss.js'
import { pluginRoot } from '../settings.js'
import { loadProject, projectDir, projectSummary } from '../store.js'
import {
  whiteModelImport,
  whiteModelList,
  whiteModelRemove,
  type WhiteModelImportResult,
} from '../library/white-model.js'
import { AppService, asText } from './deps.js'

/** 资产库上传（`asset-upload`）的单文件上限：1GB，与平台数字资产上传上限一致。 */
const ASSET_UPLOAD_MAX_BYTES = 1024 * 1024 * 1024

/** 白模 DTO：记录里的本机来源路径只用于溯源，不返回给调用方。 */
function whiteModelView(asset: WhiteModelAsset): WhiteModelAsset {
  const { sourcePath: _omitted, ...rest } = asset
  return rest
}

/** Library 上下文：用户素材、生成产物引用、外链与白模资产。 */
export class AssetService extends AppService {
  /**
   * 项目素材与产物的只读视图。
   *
   * 素材台账（`uploads` / `references`）与产物库（`ArtifactStore`/`ArtifactGroup`）分库返回，
   * 各自按 kind / 槽位分组，不混在一起；旧的 `media` 分组保留给既有节点，值来自 Beat 与
   * 人物/场景卡上的路径镜像。DTO 只输出项目相对路径与 `/drama-media` URL，不含根目录与绝对路径。
   * @param id - 项目 id。
   */
  async assetsOf(id: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const item = (file: string | undefined): Record<string, unknown> =>
      file ? { relative: file, url: projectMediaUrl(id, file) } : {}
    const withFile = (base: Record<string, unknown>, file: string | undefined): Record<string, unknown> => ({ ...base, ...item(file) })
    const frames: Array<Record<string, unknown>> = []
    const videos: Array<Record<string, unknown>> = []
    const audios: Array<Record<string, unknown>> = []
    /** 已回读的像素尺寸作为附加字段；旧项目没有记录时整对省略。 */
    const size = (width: number | undefined, height: number | undefined): Record<string, number> =>
      width !== undefined && height !== undefined ? { width, height } : {}
    for (const episode of project.episodes) {
      for (const beat of episode.beats) {
        if (beat.frameFile) frames.push({
          episode: episode.index,
          beat: beat.index,
          ...item(beat.frameFile),
          ...size(beat.frameWidth, beat.frameHeight),
        })
        if (beat.videoFile) videos.push({
          episode: episode.index,
          beat: beat.index,
          ...item(beat.videoFile),
          ...size(beat.videoWidth, beat.videoHeight),
        })
        if (beat.audioFile) audios.push({ episode: episode.index, beat: beat.index, ...item(beat.audioFile) })
      }
    }
    const library = await signedLibrary(this.ctx, this.currentSettings(), this.workspaceDir, id)
    const assetRow = (entry: AssetEntry): Record<string, unknown> => ({
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      relative: entry.relative,
      url: projectMediaUrl(id, entry.relative),
      folderId: entry.folderId,
      createdAt: entry.createdAt,
      ...(entry.externalUrl === undefined ? {} : { externalUrl: entry.externalUrl }),
    })
    return {
      project: projectSummary(project),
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
      /** 素材分组：只含用户素材（上传件 / 参考图），与产物分组分开。 */
      assets: {
        uploads: library.entries.filter(entry => entry.kind === 'uploads').map(assetRow),
        references: library.entries.filter(entry => entry.kind === 'references').map(assetRow),
      },
      /** 兼容字段：既有面板按 `library.entries` 读取素材。 */
      library,
      /** 产物分组：来自 ArtifactStore/ArtifactGroup，按槽位分组、未进组单列。 */
      artifacts: await projectArtifacts(this.workspaceDir, id),
      media: {
        portraits: project.characters
          .map(character => withFile({
            name: character.name,
            ...size(character.width, character.height),
          }, character.portraitFile))
          .filter(row => row.relative),
        scenes: project.scenes
          .map(scene => withFile({
            name: scene.name,
            ...size(scene.width, scene.height),
          }, scene.imageFile))
          .filter(row => row.relative),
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
    return assetChannelStatusOf(this.ctx, this.currentSettings())
  }

  /**
   * 产物与分组（Artifact/ArtifactGroup）的只读视图，供 `/api/creation/v1` 的
   * `/projects/{id}/artifacts` 使用。项目不存在时由 `loadProject` 抛结构化缺失错误。
   * @param id - 项目 id。
   */
  async artifactsOf(id: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    return { project: projectSummary(project), ...await projectArtifacts(this.workspaceDir, id) }
  }

  /**
   * 保存资产通道设置。
   *
   * IPv6 直连就是 `assetPublicBaseUrl`：非空时必须是合法的公开地址（非法直接拒绝，
   * 不静默落一个不可达配置）；显式提交空串表示关闭直连。数字资产管理的优先级不变。
   * @param input - 请求体：assetChannel / assetPublicBaseUrl 与对象存储凭据字段。
   */
  async saveAssetChannel(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const patch: Partial<DramaSettings> = {}
    if (input.assetChannel === 'local' || input.assetChannel === 'aliyun' || input.assetChannel === 'tencent' || input.assetChannel === 'tos') patch.assetChannel = input.assetChannel
    if (typeof input.assetPublicBaseUrl === 'string') {
      try {
        patch.assetPublicBaseUrl = normalizeAssetPublicBaseUrl(input.assetPublicBaseUrl)
      } catch (error) {
        // 地址非法时不写任何设置：保留旧配置，并说明怎么改。
        throw new Error(`${error instanceof Error ? error.message : String(error)}（本次未保存）`)
      }
    }    if (typeof input.aliyunOssRegion === 'string') patch.aliyunOssRegion = input.aliyunOssRegion
    if (typeof input.aliyunOssBucket === 'string') patch.aliyunOssBucket = input.aliyunOssBucket
    if (typeof input.aliyunOssEndpoint === 'string') patch.aliyunOssEndpoint = input.aliyunOssEndpoint
    if (typeof input.aliyunOssPrefix === 'string') patch.aliyunOssPrefix = input.aliyunOssPrefix
    if (typeof input.tencentCosRegion === 'string') patch.tencentCosRegion = input.tencentCosRegion
    if (typeof input.tencentCosBucket === 'string') patch.tencentCosBucket = input.tencentCosBucket
    if (typeof input.tencentCosPrefix === 'string') patch.tencentCosPrefix = input.tencentCosPrefix
    if (Object.keys(patch).length > 0) await this.deps.host.updateSettings(patch)
    await saveAssetChannelCredentials(this.ctx, input)
    return { settings: this.deps.host.getSettings(), channel: await assetChannelStatusOf(this.ctx, this.currentSettings()) }
  }

  async uploadAsset(req: IncomingMessage, projectId: string, rawName: string, folderId: string): Promise<Record<string, unknown>> {
    const id = projectId.trim()
    if (!id) throw new Error('请先选择项目')
    await loadProject(this.workspaceDir, id)
    const settings = this.currentSettings()
    // 先确定资产去向再落文件：两者都不可用时直接给出可操作错误，不留半文件。
    const platformReady = await platformAssetsReady(this.ctx)
    const localReady = !platformReady && localAssetReachable(settings.assetPublicBaseUrl)
    if (!platformReady && !localReady) await requirePlatformAssets(this.ctx)
    const dir = join(projectDir(this.workspaceDir, id), 'assets', 'uploads')
    const saved = await saveUploadStream(req, dir, 'assets/uploads', rawName, ASSET_UPLOAD_MAX_BYTES)
    let entry: AssetEntry
    try {
      entry = await upsertEntry(this.workspaceDir, id, { name: saved.name, relative: saved.relative, kind: 'uploads', folderId: folderId || null })
    } catch (error) {
      await unlink(saved.path).catch(() => undefined)
      throw error
    }
    // 数字资产管理是资产主通道；平台未就绪时已配置的 IPv6 直连仍可用。
    if (platformReady) {
      // 外链失败时回滚本次新建的文件与台账条目，避免「台账有、外链无」。
      const attached = await attachExternalOrRollback({
        ctx: this.ctx,
        settings,
        workspaceDir: this.workspaceDir,
        projectId: id,
        entry,
        filePath: saved.path,
        createdFile: true,
        createdEntry: true,
      })
      return { entry: attached.entry, bytes: saved.bytes, channel: attached.external.channel }
    }
    const link = await createAssetToken(id, saved.relative)
    return {
      entry,
      bytes: saved.bytes,
      url: localAssetUrl(settings.assetPublicBaseUrl, link.token),
      channel: 'local',
    }
  }

  async uploadReference(req: IncomingMessage, projectId: string, rawName: string): Promise<Record<string, unknown>> {
    const id = projectId.trim()
    if (!id) throw new Error('请先选择项目')
    await loadProject(this.workspaceDir, id)
    const settings = this.currentSettings()
    // 数字资产就绪时参考图交给它；否则本地通道保存文件即可：
    // 图片模型直接读本机文件，需要公网地址的模型接口在生成时自动上传换取。
    const platform = await platformAssetsReady(this.ctx)
    const local = !platform
    const dir = join(projectDir(this.workspaceDir, id), 'references')
    const saved = await saveUploadStream(req, dir, 'references', rawName, ASSET_UPLOAD_MAX_BYTES)
    let entry: AssetEntry
    try {
      entry = await upsertEntry(this.workspaceDir, id, { name: saved.name, relative: saved.relative, kind: 'references' })
    } catch (error) {
      await unlink(saved.path).catch(() => undefined)
      throw error
    }
    if (local) {
      // 本地参考素材：有公开直连地址时给出公网令牌地址，否则给项目内媒体地址；
      // 模型接口需要公网地址时由生成阶段自动上传换取。
      if (localAssetReachable(settings.assetPublicBaseUrl)) {
        const link = await createAssetToken(id, saved.relative)
        return { entry, bytes: saved.bytes, url: localAssetUrl(settings.assetPublicBaseUrl, link.token), channel: 'local' }
      }
      return { entry, bytes: saved.bytes, url: `/drama-media/${encodeURIComponent(id)}/${saved.relative.split('/').map(encodeURIComponent).join('/')}`, channel: 'local' }
    }
    const attached = await attachExternalOrRollback({
      ctx: this.ctx,
      settings,
      workspaceDir: this.workspaceDir,
      projectId: id,
      entry,
      filePath: saved.path,
      createdFile: true,
      createdEntry: true,
    })
    return { entry: attached.entry, bytes: saved.bytes, url: attached.external.url, channel: attached.external.channel }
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

  /**
   * 白模 / Previz 列表：只返回项目内记录，文件预览走 `/drama-media/<projectId>/<file>`。
   * @param projectId - 项目 id。
   */
  async listWhiteModels(projectId: string): Promise<{ projectId: string; whiteModels: WhiteModelAsset[] }> {
    const id = projectId.trim()
    if (!id) throw new Error('请先选择项目')
    const rows = await whiteModelList(this.workspaceDir, id)
    return { projectId: id, whiteModels: rows.map(whiteModelView) }
  }

  /**
   * 导入本机白模视频：绝对路径、mp4/mov/webm/mkv、2GB 以内，复制到项目 `white-model/`。
   * @param projectId - 项目 id。
   * @param input - 请求体：path（必填）/ name / note。
   */
  async importWhiteModel(projectId: string, input: Record<string, unknown>): Promise<WhiteModelImportResult> {
    const id = projectId.trim()
    if (!id) throw new Error('请先选择项目')
    const result = await whiteModelImport(this.workspaceDir, id, input)
    return { ...result, asset: whiteModelView(result.asset) }
  }

  /**
   * 删除白模记录与项目内副本；副本解析后越出项目目录时拒绝删除。
   * @param projectId - 项目 id。
   * @param id - 白模资产 id。
   */
  async removeWhiteModel(projectId: string, id: string): Promise<{ removed: WhiteModelAsset }> {
    const project = projectId.trim()
    if (!project) throw new Error('请先选择项目')
    return { removed: whiteModelView(await whiteModelRemove(this.workspaceDir, project, id)) }
  }

  async syncAssets(projectId: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, projectId)
    return { ...await syncMainline(this.workspaceDir, project) }
  }

  async assetLink(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const settings = this.currentSettings()
    const projectId = asText(input.projectId).trim()
    const relative = asText(input.relative).replace(/\\/g, '/').replace(/^\/+/, '')
    if (!projectId || !relative) throw new Error('请提供 projectId 与 relative')
    await loadProject(this.workspaceDir, projectId)
    await this.deps.host.mediaFilePath(projectId, relative)
    const kindRaw = asText(input.kind)
    // 素材台账只登记用户素材：调用方给了旧产物种类（frames/videos…）时按目录回落。
    const kind = isAssetLedgerKind(kindRaw) ? kindRaw : relative.startsWith('references/') ? 'references' : 'uploads'
    let entry = (await listLibrary(this.workspaceDir, projectId)).entries.find(item => item.relative === relative)
    let created = false
    if (!entry) {
      entry = await upsertEntry(this.workspaceDir, projectId, {
        name: asText(input.name) || relative.split('/').pop() || relative,
        relative,
        kind,
        folderId: typeof input.folderId === 'string' ? input.folderId : null,
      })
      created = true
    }
    // 数字资产就绪时走它；否则有公开直连地址时给公网令牌地址。
    // 没有任何公开地址时：引用用途（allowLocal）返回项目内媒体地址，
    // 模型接口需要公网地址时在生成阶段自动上传换取；复制外链用途仍明确报错。
    if (!await platformAssetsReady(this.ctx)) {
      if (!localAssetReachable(settings.assetPublicBaseUrl)) {
        if (input.allowLocal === true) {
          return {
            url: `/drama-media/${encodeURIComponent(projectId)}/${relative.split('/').map(encodeURIComponent).join('/')}`,
            channel: 'local',
            entry,
          }
        }
        if (created) await removeEntry(this.workspaceDir, projectId, entry.id).catch(() => undefined)
        throw new Error(LOCAL_PUBLIC_URL_REQUIRED)
      }
      const link = await createAssetToken(projectId, relative)
      return { url: localAssetUrl(settings.assetPublicBaseUrl, link.token), expiresAt: link.expiresAt, channel: 'local', entry }
    }
    // 数字资产管理是主通道：没有平台外链事实（或待重试）时上传一次，之后只读台账。
    if (entry.externalChannel !== 'platform' || !entry.externalKey || entry.externalPending === true) {
      const filePath = await this.deps.host.mediaFilePath(projectId, relative)
      try {
        const attached = await attachExternalOrRollback({
          ctx: this.ctx,
          settings,
          workspaceDir: this.workspaceDir,
          projectId,
          entry,
          filePath,
          createdEntry: created,
        })
        entry = attached.entry
      } catch (error) {
        // 对象已上传、台账没写回：条目已标 pending（只留 key）或已回滚；如实返回待重试，而不是已有外链。
        if (!(error instanceof ExternalAttachError) || error.pendingEntry === null) throw error
        const pendingEntry = error.pendingEntry
        return { url: undefined, channel: pendingEntry.externalChannel, entry: pendingEntry, pending: true }
      }
    }
    return {
      url: entry.externalUrl,
      channel: entry.externalChannel,
      entry,
      ...(entry.externalPending === true ? { pending: true } : {}),
    }
  }

  async assetChannelTest(): Promise<Record<string, unknown>> {
    const settings = this.currentSettings()
    // 数字资产未就绪时测本地直连；对象存储字段不再作为资产去向。
    if (!await platformAssetsReady(this.ctx)) {
      if (!localAssetReachable(settings.assetPublicBaseUrl)) {
        // 没有公开地址时明确返回不可达，而不是给出看似可用的相对地址。
        return { ok: false, channel: 'local', reachable: false, detail: LOCAL_PUBLIC_URL_REQUIRED }
      }
      const link = await createAssetToken('_healthcheck', 'healthcheck.txt')
      return { ok: true, channel: 'local', reachable: true, url: localAssetUrl(settings.assetPublicBaseUrl, link.token) }
    }
    const dir = join(pluginRoot(), 'asset-test')
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(dir, { recursive: true })
    const filePath = join(dir, 'healthcheck.txt')
    await writeFile(filePath, 'AWBotDSH drama asset channel healthcheck\n', 'utf8')
    const external = await uploadAssetExternal(this.ctx, { filePath, projectId: '_asset-channel-test', relative: 'healthcheck.txt' })
    return { ok: true, channel: external.channel, url: external.url, key: external.key }
  }
}
