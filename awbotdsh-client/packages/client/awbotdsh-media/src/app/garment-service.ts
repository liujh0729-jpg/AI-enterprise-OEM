/**
 * 3D 服装设计（Garment）应用服务：款式文档管理、版型模板、布料模拟与导出。
 *
 * 能力全部内置：
 * - 版型 / 缝合 / 面料 / 人体 / 试衣摆位由 `src/garment/patterns.ts` 与 `geometry.ts` 定义；
 * - 布料模拟由 `src/garment/simulation.ts` 的 PBD 解算器完成；
 * - 导出（GLB / GLTF / OBJ / STL / DXF / 版型 JSON）由 `src/garment/exporters.ts` 生成；
 * - 3D 快照与预览视频由浏览器端 three.js 渲染后上传，本服务原子落盘并登记产物。
 *
 * 不依赖任何外部 Style3D / UE 安装；款式文档与产物落在项目 `garment/` 目录下。
 */
import { randomUUID } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type {
  GarmentArtifact,
  GarmentDocument,
  GarmentEnvReport,
  GarmentExportFormat,
  GarmentPropModel,
  GarmentSimulateInput,
  GarmentSimulateSummary,
  GarmentStageProp,
  GarmentSummary,
} from '../contract/garment.js'
import {
  garmentArtifactsDir,
  listGarments as listGarmentFiles,
  loadGarment as loadGarmentFile,
  removeGarment as removeGarmentFile,
  saveGarment as saveGarmentFile,
} from '../library/garment.js'
import { buildDefaultGarmentDocument, findTemplate, GARMENT_TEMPLATES, DEFAULT_TEMPLATE_ID } from '../garment/patterns.js'
import { buildDxf, buildGlb, buildGltf, buildObj, buildPatternJson, buildStl, type ExportedFile } from '../garment/exporters.js'
import type { Generate3dInput, Generate3dResult, Model3dCatalog } from '../contract/model3d.js'
import { createSimState, stepSimulation } from '../garment/simulation.js'
import { generateModel3d, readModel3dCatalog } from '../models/model3d.js'
import { AppService } from './deps.js'
import { loadProject, projectDir } from '../store.js'

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** 浏览器端渲染后上传的媒体类型（快照 / 预览视频）。 */
const UPLOAD_TYPES: Record<'snapshot' | 'previewVideo', { mime: string; ext: string }> = {
  snapshot: { mime: 'image/png', ext: 'png' },
  previewVideo: { mime: 'video/mp4', ext: 'mp4' },
}

/** 导入的 3D 模型格式。 */
const MODEL_IMPORT_FORMATS: readonly GarmentPropModel['format'][] = ['glb', 'gltf', 'fbx']
/** 导入模型的最大字节数（原始二进制，base64 解码后）。 */
const MAX_IMPORTED_MODEL_BYTES = 32 * 1024 * 1024

/** 项目内媒体的相对 URL。 */
function projectMediaUrl(projectId: string, file: string): string {
  return `/drama-media/${encodeURIComponent(projectId)}/${file}`
}

/** 3D 服装设计应用服务。 */
export class GarmentService extends AppService {
  /** 图片生成 3D 可用的模型目录（DSH 模型网关里的模型 + 当前默认）。 */
  async model3dCatalog(): Promise<Model3dCatalog> {
    return readModel3dCatalog(this.ctx, this.currentSettings())
  }

  /**
   * 上传图片生成 3D 模型（DSH 模型网关的「3D」分类模型）。
   *
   * - 带 garmentId：把生成的模型登记为该款式的参考模型与产物；
   * - 不带 garmentId：按连衣裙模板新建一个款式，并把生成的模型登记为参考模型与产物。
   *
   * @param input - 输入图片、可选提示词、可选显式模型与款式 id。
   * @returns 生成结果（成功时含 artifact 与 garment）。
   */
  async generate3d(
    input: Generate3dInput & { readonly garmentId?: string },
  ): Promise<Generate3dResult & { readonly garment?: GarmentDocument }> {
    const projectId = text(input.projectId).trim()
    if (!projectId) throw new Error('请提供项目 id')
    await loadProject(this.workspaceDir, projectId)
    const wantedId = text(input.garmentId).trim()
    let existing: GarmentDocument | undefined
    if (wantedId) {
      const loaded = await loadGarmentFile(this.workspaceDir, projectId, wantedId)
      if (!loaded) throw new Error(`款式 ${wantedId} 不存在`)
      existing = loaded
    }
    const generated = await generateModel3d(this.ctx, this.currentSettings(), {
      projectId,
      imageBase64: input.imageBase64,
      ...(input.mime ? { mime: input.mime } : {}),
      ...(input.prompt ? { prompt: input.prompt } : {}),
      ...(input.model ? { model: input.model } : {}),
    }, this.workspaceDir)
    if (!generated.ok || !generated.artifact) return generated
    // 生成成功：未指定款式时新建一个连衣裙款式；然后把模型登记为参考模型与产物。
    const base = existing ?? await this.createGarment(projectId, '图片生成款式', DEFAULT_TEMPLATE_ID)
    const artifact = {
      ...generated.artifact,
      format: 'glb' as const,
      source: '图片生成 3D',
      createdAt: new Date().toISOString(),
    }
    const saved = await saveGarmentFile(this.workspaceDir, {
      ...base,
      referenceModel: artifact,
      artifacts: [artifact, ...base.artifacts.filter(item => item.file !== artifact.file)].slice(0, 100),
    })
    return { ...generated, artifact, garment: saved }
  }

  /**
   * 导入外部 3D 模型（GLB / GLTF / FBX）到款式：文件写入 `garment/<garmentId>/model-<stamp>.<ext>`，
   * 并在款式文档的 `stageProps` 里追加一个 `kind: 'model'` 的舞台物件。
   *
   * @param input - 项目 id、款式 id、模型 base64、格式与可选显示名。
   * @returns 新物件的模型引用与保存后的款式文档。
   */
  async importGarmentModel(input: {
    readonly projectId: string
    readonly garmentId: string
    readonly base64: string
    readonly format: string
    readonly name?: string
  }): Promise<{ readonly prop: GarmentStageProp; readonly garment: GarmentDocument }> {
    const projectId = text(input.projectId).trim()
    const garmentId = text(input.garmentId).trim()
    if (!projectId) throw new Error('请提供项目 id')
    if (!garmentId) throw new Error('请提供款式 id')
    const format = MODEL_IMPORT_FORMATS.find(candidate => candidate === text(input.format).trim().toLowerCase())
    if (format === undefined) {
      throw new Error(`不支持的模型格式：${text(input.format) || '（空）'}。只支持 GLB、GLTF 或 FBX`)
    }
    const document = await this.getGarment(projectId, garmentId)
    const rawBase64 = text(input.base64).trim().replace(/^data:[^,]+,/u, '').replace(/\s+/gu, '')
    if (!rawBase64) throw new Error('导入的模型内容为空：请重新选择文件')
    if (!/^[A-Za-z0-9+/]+=*$/u.test(rawBase64)) throw new Error('导入的模型不是合法 base64：请重新选择文件')
    const bytes = Buffer.from(rawBase64, 'base64')
    if (bytes.length === 0) throw new Error('导入的模型内容为空：请重新选择文件')
    if (bytes.length > MAX_IMPORTED_MODEL_BYTES) {
      throw new Error(`模型超过 ${Math.round(MAX_IMPORTED_MODEL_BYTES / 1024 / 1024)}MB 上限，请压缩或简化模型后再导入`)
    }
    const root = projectDir(this.workspaceDir, projectId)
    const dir = garmentArtifactsDir(this.workspaceDir, projectId, garmentId)
    await mkdir(dir, { recursive: true })
    const stamp = Date.now().toString(36)
    const target = join(dir, `model-${stamp}.${format}`)
    if (!target.startsWith(root + sep)) throw new Error('导入路径越界')
    await writeFile(target, bytes)
    const relative = target.slice(root.length + 1).replace(/\\/g, '/')
    const model: GarmentPropModel = {
      file: relative,
      url: projectMediaUrl(projectId, relative),
      format,
    }
    const baseName = text(input.name).trim().replace(/\.[^.]+$/u, '').slice(0, 60)
    const prop: GarmentStageProp = {
      id: `prop_${stamp}${randomUUID().slice(0, 4).replace(/-/gu, '')}`,
      name: baseName || `模型 ${format.toUpperCase()}`,
      kind: 'model',
      color: '#ddd8cc',
      position: [0.55, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      visible: true,
      model,
    }
    const saved = await saveGarmentFile(this.workspaceDir, {
      ...document,
      stageProps: [...(document.stageProps ?? []), prop].slice(0, 200),
    })
    return { prop, garment: saved }
  }

  /** 环境报告：内置引擎始终就绪，无需外部软件。 */
  envReport(): Promise<GarmentEnvReport> {
    return Promise.resolve({
      checkedAt: new Date().toISOString(),
      engineReady: true,
      viewportReady: true,
      simulationReady: true,
      detail: '',
      ready: true,
    })
  }

  /** 内置版型模板列表。 */
  templates(): Array<{ id: string; name: string; nameEn: string; pieceCount: number }> {
    return GARMENT_TEMPLATES.map(template => ({
      id: template.id,
      name: template.name,
      nameEn: template.nameEn,
      pieceCount: template.pieces.length,
    }))
  }

  /** 列出项目的全部款式。 */
  async listGarments(projectId: string): Promise<{ garments: GarmentSummary[]; broken: string[] }> {
    const id = text(projectId).trim()
    if (!id) throw new Error('请提供项目 id')
    await loadProject(this.workspaceDir, id)
    return listGarmentFiles(this.workspaceDir, id)
  }

  /** 读取单个款式文档。 */
  async getGarment(projectId: string, garmentId: string): Promise<GarmentDocument> {
    const project = text(projectId).trim()
    const id = text(garmentId).trim()
    if (!project || !id) throw new Error('请提供项目与款式 id')
    await loadProject(this.workspaceDir, project)
    const document = await loadGarmentFile(this.workspaceDir, project, id)
    if (!document) throw new Error(`款式 ${id} 不存在`)
    return document
  }

  /** 新建款式：按模板生成可直接 3D 试衣的初始文档。 */
  async createGarment(projectId: string, title: string, templateId = ''): Promise<GarmentDocument> {
    const project = text(projectId).trim()
    if (!project) throw new Error('请提供项目 id')
    await loadProject(this.workspaceDir, project)
    const wanted = text(templateId).trim()
    if (wanted && !findTemplate(wanted)) throw new Error(`未知的版型模板：${wanted}`)
    const id = `garment_${Date.now().toString(36)}${randomUUID().slice(0, 6).replace(/-/gu, '')}`
    const named = text(title).trim().slice(0, 80) || '未命名服装'
    const document = buildDefaultGarmentDocument({
      id,
      projectId: project,
      title: named,
      now: new Date().toISOString(),
      templateId: wanted || DEFAULT_TEMPLATE_ID,
    })
    return saveGarmentFile(this.workspaceDir, document)
  }

  /** 保存款式文档。 */
  async saveGarment(documentInput: unknown): Promise<GarmentDocument> {
    if (typeof documentInput !== 'object' || documentInput === null) throw new Error('款式文档结构不可用：需要 id 与 projectId')
    const raw = documentInput as Record<string, unknown>
    const projectId = text(raw.projectId).trim()
    if (!projectId) throw new Error('款式文档缺少 projectId')
    await loadProject(this.workspaceDir, projectId)
    return saveGarmentFile(this.workspaceDir, documentInput as GarmentDocument)
  }

  /** 删除款式（需 confirm）。 */
  async deleteGarment(projectId: string, garmentId: string, confirm: boolean): Promise<{ deleted: string }> {
    const project = text(projectId).trim()
    const id = text(garmentId).trim()
    if (!project || !id) throw new Error('请提供项目与款式 id')
    if (!confirm) throw new Error('删除款式需要确认：请传 confirm=true')
    await loadProject(this.workspaceDir, project)
    await removeGarmentFile(this.workspaceDir, project, id)
    return { deleted: id }
  }

  /**
   * 宿主端布料模拟：对款式跑 `frames` 帧 PBD 解算，返回平均位移与顶点摘要。
   * 浏览器端做实时预览与逐帧渲染，本方法供工具/无界面环境使用。
   */
  async simulateGarment(input: GarmentSimulateInput): Promise<GarmentSimulateSummary> {
    const document = await this.getGarment(input.projectId, input.garmentId)
    const frames = Math.max(1, Math.min(600, Math.round(input.frames ?? 60)))
    let state = createSimState(document)
    for (let i = 0; i < frames; i += 1) state = stepSimulation(state)
    const vertices = state.pieces.reduce((sum, piece) => sum + piece.positions.length / 3, 0)
    return { ok: true, frames, pieces: state.pieces.length, vertices }
  }

  /**
   * 导出：宿主端生成模型/纸样文件；浏览器端渲染的快照与视频通过 base64 上传。
   * 产物写入 `garment/<garmentId>/` 并登记到款式文档。
   */
  async exportGarment(input: {
    projectId: string
    garmentId: string
    format: GarmentExportFormat
    frame?: number
    base64?: string
    text?: string
  }): Promise<GarmentArtifact> {
    const projectId = text(input.projectId).trim()
    const garmentId = text(input.garmentId).trim()
    if (!projectId) throw new Error('请提供项目 id')
    if (!garmentId) throw new Error('请提供款式 id')
    const document = await this.getGarment(projectId, garmentId)
    const root = projectDir(this.workspaceDir, projectId)
    const dir = garmentArtifactsDir(this.workspaceDir, projectId, garmentId)
    await mkdir(dir, { recursive: true })
    const stamp = Date.now().toString(36)

    let file: ExportedFile
    switch (input.format) {
      case 'glb':
        file = buildGlb(document, input.frame ?? 0)
        break
      case 'gltf':
        file = buildGltf(document, input.frame ?? 0)
        break
      case 'obj':
        file = buildObj(document, input.frame ?? 0)
        break
      case 'stl':
        file = buildStl(document, input.frame ?? 0)
        break
      case 'dxf':
        file = buildDxf(document)
        break
      case 'patternJson':
        file = buildPatternJson(document)
        break
      case 'snapshot':
      case 'previewVideo': {
        const upload = UPLOAD_TYPES[input.format]
        const base64 = text(input.base64).trim()
        if (!base64) {
          throw new Error(`导出 ${input.format} 需要先由 3D 视口渲染：请在 3D 服装设计工作台里点击导出`)
        }
        const data = Buffer.from(base64.replace(/^data:[^,]+,/u, ''), 'base64')
        if (data.length === 0) throw new Error('上传的渲染内容为空：请重新渲染后再导出')
        file = { bytes: new Uint8Array(data), mime: upload.mime, extension: upload.ext }
        break
      }
      default:
        throw new Error(`不支持的导出格式：${String(input.format)}`)
    }

    const target = join(dir, `${input.format}-${stamp}.${file.extension}`)
    if (!target.startsWith(root + sep)) throw new Error('导出路径越界')
    await writeFile(target, file.bytes)
    const info = await stat(target).catch(() => null)
    const relative = target.slice(root.length + 1).replace(/\\/g, '/')
    const artifact: GarmentArtifact = {
      file: relative,
      url: projectMediaUrl(projectId, relative),
      format: input.format,
      source: input.format === 'snapshot'
        ? '3D 快照'
        : input.format === 'previewVideo'
          ? '布料模拟预览'
          : input.format === 'patternJson'
            ? '版型 JSON'
            : `导出 ${input.format.toUpperCase()}`,
      createdAt: new Date().toISOString(),
      ...(info === null ? {} : { bytes: info.size }),
    }
    await saveGarmentFile(this.workspaceDir, {
      ...document,
      artifacts: [artifact, ...document.artifacts.filter(item => item.file !== artifact.file)].slice(0, 100),
    })
    return artifact
  }
}
