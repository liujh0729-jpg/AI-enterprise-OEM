import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, resolve, sep } from 'node:path'
import type { ProjectState } from '../types.js'
import { purgeProjectArtifacts } from '../assets/artifact-bindings.js'
import { cloudAssetsWarning, demandsCloudArtifacts } from '../library/artifact-sync.js'
import { jobSummary } from '../jobs-adapters.js'
import { probeMediaGateway } from '../media/backend.js'
import {
  promptPresetPayload,
  resetPromptPreset,
  savePromptPreset as applyPromptPreset,
  type PromptPresetPayload,
} from '../story/prompt-presets.js'
import {
  createProject,
  exportProject as exportProjectToDir,
  listProjects,
  loadCanvasDocument,
  loadConfigs,
  loadProject,
  projectDir,
  projectSummary,
  readSource,
  removeProject,
  saveCanvasDocument,
  saveConfigs,
  saveProject,
  writeSource,
} from '../store.js'
import { AppService, RATIOS, asText } from './deps.js'

const MAX_SOURCE_BYTES = 8 * 1024 * 1024

/** 可导入的小说文件类型：只接受纯文本/Markdown，二进制与脚本一律拒绝。 */
const SOURCE_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.text'])

/** 凭据与配置目录（含隐藏目录）：上传与导入都不得读取。 */
const SENSITIVE_SEGMENTS = new Set([
  '.ssh',
  '.dsh',
  '.aws',
  '.gnupg',
  '.config',
  '.env',
  '.netrc',
  'credentials',
  'id_rsa',
  'id_ed25519',
])

/** 绝对路径、盘符或 UNC 前缀：项目内相对路径策略只接受真正相对的路径。 */
export function isAbsolutePathLike(value: string): boolean {
  return isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || /^[\\/]{2}/.test(value)
}

/** 路径里命中的敏感目录/文件名（小写、取最后一段），没有则返回 undefined。 */
export function sensitiveSegmentOf(value: string): string | undefined {
  const segments = value.split(/[\\/]+/).map(segment => segment.trim().toLowerCase())
  return segments.reverse().find(segment => SENSITIVE_SEGMENTS.has(segment))
}

/**
 * TOS 上传源：只接受项目工作区内的相对路径。
 *
 * `path` 只是 `relative` 的兼容别名：绝对路径、盘符、UNC 与 `..` 段一律拒绝，
 * 敏感目录同样拒绝。返回统一用 `/` 分隔，便于拼对象 key。
 * @param input - 工具/HTTP 请求体。
 */
export function tosUploadRelative(input: { relative?: unknown; path?: unknown }): string {
  const relative = asText(input.relative).trim()
  const alias = asText(input.path).trim()
  const source = relative || alias
  if (!source) throw new Error('请提供 relative（项目内相对路径，例如 ep001/videos/beat_001.mp4）；不支持读取本机任意文件')
  if (isAbsolutePathLike(source)) {
    throw new Error(`不接受本机绝对路径「${source}」：上传只读取项目工作区内的文件，请传 projectId + relative`)
  }
  const sensitive = sensitiveSegmentOf(source)
  if (sensitive) throw new Error(`拒绝上传敏感路径「${sensitive}」：只允许项目素材，凭据与配置目录不可上传`)
  if (source.split(/[\\/]+/).includes('..')) throw new Error('不接受 .. 路径段：请传项目内相对路径，例如 ep001/videos/beat_001.mp4')
  return source.replace(/\\/g, '/').replace(/^\/+/, '')
}

/** Project 上下文：项目生命周期、源文、风格、画布与提示词预设的持久化出口。 */
export class ProjectService extends AppService {
  async projects(): Promise<Array<Record<string, unknown>>> {
    return (await listProjects(this.workspaceDir)).map(projectSummary)
  }

  /**
   * 项目详情：任务摘要的归属只读提交时登记的显式元数据（`JobProjects`），标签仅作展示。
   *
   * 未登记的任务不猜测项目：它仍在全局任务列表可见，但不会因标签文本被挂到本详情；
   * 返回字段与改造前一致（id/projectId/projectIdKnown/label/status…）。
   * @param id - 项目 id。
   */
  async projectDetail(id: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const jobProjects = this.deps.jobProjects
    const canvas = await loadCanvasDocument(this.workspaceDir, project.id)
    return {
      project: projectSummary(project),
      detail: project,
      canvas: canvas.positions,
      // null 表示旧项目/从未编辑过连线，面板沿用内置主链默认边。
      canvasEdges: canvas.edges,
      configs: await loadConfigs(this.workspaceDir, project.id),
      jobs: this.jobs?.list()
        .filter(job => jobProjects.projectIdOf(job.id) === project.id)
        .map(job => jobSummary(jobProjects.view(job))) ?? [],
      media: await probeMediaGateway(this.ctx),
    }
  }

  async create(input: Record<string, unknown>): Promise<ProjectState> {
    // 本地优先：项目状态、源文、画布与配置都落在本机工作区，云资产缺失不阻断创建。
    // 用户显式要求云资产（云同步开启 + 云端通道）而通道未就绪时只记一条警告；
    // 后续产物同步仍按各目标逐项报告失败原因，不把建项目绑在云端可用性上。
    const settings = this.currentSettings()
    if (demandsCloudArtifacts(settings)) {
      const warning = await cloudAssetsWarning(this.ctx, settings).catch(() => undefined)
      if (warning !== undefined) this.ctx.logger.warn(warning)
    }
    const source = asText(input.source)
    const rawId = typeof input.projectId === 'string' ? input.projectId : typeof input.id === 'string' ? input.id : undefined
    const project = await createProject(this.workspaceDir, {
      ...(rawId ? { id: rawId } : {}),
      ...(typeof input.title === 'string' ? { title: input.title } : {}),
      source,
      aspectRatio: typeof input.aspectRatio === 'string' && input.aspectRatio ? input.aspectRatio : settings.aspectRatio,
      targetEpisodes: Number(input.targetEpisodes) || settings.targetEpisodes,
      targetBeats: Number(input.targetBeats) || settings.targetBeats,
    })
    return project
  }

  /**
   * 更新项目风格（画布 style 节点与「项目设置」的写入出口）。
   * 取值范围与创建项目 / 创作设置一致：画面比例取自 RATIOS，集数与每集节拍沿用设置里的上下限；
   * 未出现的字段保持原值，传空字符串表示不改动。
   * @param id - 项目 id。
   * @param input - 请求体：projectId / aspectRatio / targetEpisodes / targetBeats / genre。
   * @returns 摘要后的项目与保存后的风格。
   */
  async saveStyleOf(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const aspectRatio = asText(input.aspectRatio).trim()
    if (aspectRatio && !(RATIOS as readonly string[]).includes(aspectRatio)) {
      throw new Error(`aspectRatio 只能是 ${RATIOS.join(' / ')}`)
    }
    const episodes = asText(input.targetEpisodes).trim()
    const beats = asText(input.targetBeats).trim()
    if (episodes) {
      const value = Number(episodes)
      if (!Number.isInteger(value) || value < 1 || value > 200) throw new Error('targetEpisodes 只能是 1–200 的整数')
      if (value !== project.style.targetEpisodes) project.style.targetEpisodes = value
    }
    if (beats) {
      const value = Number(beats)
      if (!Number.isInteger(value) || value < 4 || value > 80) throw new Error('targetBeats 只能是 4–80 的整数')
      if (value !== project.style.targetBeats) project.style.targetBeats = value
    }
    if (aspectRatio && aspectRatio !== project.style.aspectRatio) project.style.aspectRatio = aspectRatio
    if (typeof input.genre === 'string') project.style.genre = input.genre.trim().slice(0, 40)
    project.updatedAt = new Date().toISOString()
    await saveProject(this.workspaceDir, project)
    return { project: projectSummary(project), style: { ...project.style } }
  }

  /**
   * 从本机导入小说：只接受文本/Markdown，经过 realpath 与敏感目录校验。
   *
   * 拒绝符号链接、非白名单扩展名与超过上限的文件；用户挑选的普通小说文件照常导入。
   * @param input - 请求体：path 为小说文件路径，title 可选。
   */
  async importFromPath(input: Record<string, unknown>): Promise<ProjectState> {
    const raw = asText(input.path).trim()
    if (!raw) throw new Error(`请提供小说文件路径（只支持 ${[...SOURCE_EXTENSIONS].join(' / ')} 文本文件）`)
    const requested = isAbsolutePathLike(raw) ? raw : resolve(raw)
    const requestedSensitive = sensitiveSegmentOf(requested)
    if (requestedSensitive) throw new Error(`拒绝导入敏感路径「${requestedSensitive}」：请选择普通文本小说文件，凭据与配置目录不可导入`)
    const link = await lstat(requested).catch(() => null)
    if (link === null) throw new Error(`文件不存在：${requested}`)
    if (link.isSymbolicLink()) throw new Error('不接受符号链接：请直接选择小说文件本身')
    const path = await realpath(requested).catch(() => '')
    if (!path) throw new Error(`文件不存在：${requested}`)
    // realpath 可能把中间的链接展开到敏感目录，按真实路径再校验一次。
    const canonicalSensitive = sensitiveSegmentOf(path)
    if (canonicalSensitive) throw new Error(`拒绝导入敏感路径「${canonicalSensitive}」：请选择普通文本小说文件，凭据与配置目录不可导入`)
    const ext = extname(path).toLowerCase()
    if (!SOURCE_EXTENSIONS.has(ext)) {
      throw new Error(`只支持 ${[...SOURCE_EXTENSIONS].join(' / ')} 文本小说，不支持：${ext || '无扩展名文件'}`)
    }
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) throw new Error(`不是可读取的文件：${path}`)
    if (info.size > MAX_SOURCE_BYTES) throw new Error(`文件超过 ${Math.round(MAX_SOURCE_BYTES / 1024 / 1024)}MB，请先拆分`)
    const source = await readFile(path, 'utf8')
    const title = typeof input.title === 'string' && input.title.trim() ? input.title : path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || '未命名项目'
    return this.deps.host.create({ ...input, title, source })
  }

  async deleteProject(id: string, confirm: boolean): Promise<Record<string, unknown>> {
    if (!confirm) throw new Error('删除项目需要显式传 confirm=true')
    const project = await loadProject(this.workspaceDir, id)
    // 先停掉该项目在途任务。归属只认提交时登记的显式元数据（JobProjects），
    // 标签只是展示文本，反解会误挂到别的项目。
    const jobs = this.jobs
    const owners = new Set([id.trim(), project.id].filter(Boolean))
    const refused: string[] = []
    if (jobs !== null) {
      const inFlight = jobs.list().filter((job) => {
        if (job.status !== 'running' && job.status !== 'stopping') return false
        const owner = this.deps.jobProjects.projectIdOf(job.id)
        return owner !== undefined && owners.has(owner)
      })
      for (const job of inFlight) {
        try {
          jobs.kill(job.id, undefined, '删除项目')
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          refused.push(`${job.label}（${detail}）`)
        }
      }
    }
    if (refused.length > 0) {
      throw new Error(`有 ${refused.length} 个在途任务未能停止：${refused.join('、')}。请到任务管理面板手动停止后重试，或等任务结束后再删除项目`)
    }
    // 产物不可变，只有删除项目走批量清理：先 purge 产物目录，再删项目目录。
    const artifacts = await purgeProjectArtifacts(this.workspaceDir, id)
    await removeProject(this.workspaceDir, id)
    return { ok: true, id, artifacts }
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
    const canvas = await loadCanvasDocument(this.workspaceDir, id)
    return { projectId: id, positions: canvas.positions, edges: canvas.edges }
  }

  /**
   * 保存画布：`edges` 缺省时保留磁盘上的连线；`null` 表示回到默认主链；数组整体覆盖。
   * @param edges - 面板请求里的 `edges` 字段。
   */
  async saveCanvasOf(id: string, positions: unknown, layoutVersion?: unknown, edges?: unknown): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const saved = await saveCanvasDocument(this.workspaceDir, id, positions, edges)
    const version = Number(layoutVersion)
    if (Number.isFinite(version) && version >= 2 && project.canvasLayoutVersion !== version) {
      project.canvasLayoutVersion = version
      await saveProject(this.workspaceDir, project)
    }
    return { projectId: id, positions: saved.positions, edges: saved.edges }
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

  async mediaFilePath(id: string, rel: string): Promise<string> {
    await loadProject(this.workspaceDir, id)
    const root = await realpath(projectDir(this.workspaceDir, id))
    const abs = await realpath(resolve(root, rel)).catch(() => '')
    if (!abs || (abs !== root && !abs.startsWith(root + sep))) throw new Error('媒体路径越界或文件不存在')
    const info = await stat(abs).catch(() => null)
    if (!info?.isFile()) throw new Error('媒体文件不存在')
    return abs
  }

  async exportProject(id: string): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    const result = await exportProjectToDir(this.workspaceDir, project)
    project.stages.export = 'done'
    await saveProject(this.workspaceDir, project)
    return result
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
}
