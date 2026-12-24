/**
 * Stage 应用服务：3D 导演台的列表、读取、保存、新建与删除。
 *
 * 只做用例编排与入参校验；持久化在 `stage-store` 适配器，文档规则在
 * `stage/domain`。项目必须存在才能建导演台（与白模素材同一前提）。
 */

import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, sep } from 'node:path'
import { STAGE_SCHEMA_VERSION } from '../contract/stage.ts'
import type { StageDocument, StageId, StageShot } from '../contract/stage.ts'
import { emptyStageDocument, normalizeStageDocument } from '../stage/domain/normalize.ts'
import { addShot, deleteShot, duplicateShot } from '../stage/domain/shots.ts'
import { addActor, addModelActor, updateActor } from '../stage/domain/scene.ts'
import { captureCameraKeyframe, applyTimeline } from '../stage/domain/keyframes.ts'
import { loadStage, listStages, removeStage, saveStage } from '../stage/adapters/stage-store.ts'
import { convertBlendToGlb, detectBlender } from '../stage/adapters/blender-cli.ts'
import { whiteModelRegisterLocal } from '../library/white-model.ts'
import type { WhiteModelAsset } from '../types.ts'
import type { Generate3dInput, Generate3dResult } from '../contract/model3d.ts'
import { generateModel3d, readModel3dCatalog } from '../models/model3d.ts'
import type { Model3dCatalog } from '../contract/model3d.ts'
import type { StageActor } from '../contract/stage.ts'
import { AppService } from './deps.ts'
import { loadProject, projectDir } from '../store.js'

/** 导演台导出文件的相对目录（项目内）。 */
const STAGE_RENDER_DIR = 'stage/render'

/** 导出入参：base64 视频/图片与元数据。 */
export interface StageExportInput {
  readonly projectId: string
  readonly stageId: string
  readonly shotId?: string
  readonly mime: string
  readonly base64: string
  readonly frames?: number
  readonly fps?: number
  readonly codec?: string
}

const MIME_EXT: Readonly<Record<string, string>> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'application/zip': 'zip',
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function newStageId(): StageId {
  return `stage_${Date.now().toString(36)}${randomUUID().slice(0, 6).replace(/-/gu, '')}`
}

/** Stage 上下文：导演台文档的用例入口。 */
export class StageService extends AppService {
  /** 图片生成 3D 可用的模型目录（DSH 模型网关里的模型 + 当前默认）。 */
  async model3dCatalog(): Promise<Model3dCatalog> {
    return readModel3dCatalog(this.ctx, this.currentSettings())
  }

  /**
   * 上传图片生成 3D 模型并加入导演台活动镜头（模型 actor）。
   *
   * @param input - 输入图片、可选提示词、显式模型与目标导演台。
   * @returns 生成结果；成功时额外带更新后的导演台文档与新增的 actor。
   */
  async generate3d(
    input: Generate3dInput & { readonly stageId: string },
  ): Promise<Generate3dResult & { readonly stage?: StageDocument; readonly actor?: StageActor }> {
    const projectId = text(input.projectId)
    const stageId = text(input.stageId)
    if (!projectId) throw new Error('请提供项目 id')
    if (!stageId) throw new Error('请提供导演台 id')
    const document = await this.getStage(projectId, stageId)
    const generated = await generateModel3d(this.ctx, this.currentSettings(), {
      projectId,
      imageBase64: input.imageBase64,
      ...(input.mime ? { mime: input.mime } : {}),
      ...(input.prompt ? { prompt: input.prompt } : {}),
      ...(input.model ? { model: input.model } : {}),
    }, this.workspaceDir)
    if (!generated.ok || !generated.artifact) return generated
    const baseName = (input.prompt ?? '').trim().slice(0, 40) || '图片生成模型'
    const { document: nextDocument, actor } = addModelActor(document, baseName, generated.artifact.file)
    const saved = await saveStage(this.workspaceDir, nextDocument)
    return { ...generated, stage: saved, actor }
  }

  /** 列出项目的全部导演台（索引视图）。 */
  async listStages(projectId: string): Promise<Record<string, unknown>> {
    const id = text(projectId)
    if (!id) throw new Error('请提供项目 id')
    await loadProject(this.workspaceDir, id)
    const { entries, broken } = await listStages(this.workspaceDir, id)
    return { stages: entries, broken }
  }

  /** 读取单个导演台文档。 */
  async getStage(projectId: string, stageId: string): Promise<StageDocument> {
    const project = text(projectId)
    const id = text(stageId)
    if (!project || !id) throw new Error('请提供项目与导演台 id')
    await loadProject(this.workspaceDir, project)
    const document = await loadStage(this.workspaceDir, project, id)
    if (!document) throw new Error(`导演台 ${id} 不存在`)
    return document
  }

  /** 新建导演台：空文档（一个默认镜头），可带标题。 */
  async createStage(projectId: string, title: string): Promise<StageDocument> {
    const project = text(projectId)
    if (!project) throw new Error('请提供项目 id')
    await loadProject(this.workspaceDir, project)
    const document = emptyStageDocument(project as StageDocument['projectId'], newStageId())
    const named: StageDocument = title ? { ...document, title: title.slice(0, 40) } : document
    return saveStage(this.workspaceDir, named)
  }

  /**
   * 保存导演台文档：经规范化后落盘。
   *
   * `schemaVersion` 由服务端写入，不信任客户端传值；结构不可用时拒绝。
   */
  async saveStage(input: unknown): Promise<StageDocument> {
    const normalized = normalizeStageDocument(input)
    if (!normalized) throw new Error('导演台文档结构不可用：需要 id、projectId 与至少一个镜头')
    await loadProject(this.workspaceDir, normalized.projectId)
    const document: StageDocument = {
      ...normalized,
      schemaVersion: STAGE_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    }
    return saveStage(this.workspaceDir, document)
  }

  /** 删除导演台；确认标志与项目删除一致。 */
  async deleteStage(projectId: string, stageId: string, confirm: boolean): Promise<Record<string, unknown>> {
    const project = text(projectId)
    const id = text(stageId)
    if (!project || !id) throw new Error('请提供项目与导演台 id')
    if (!confirm) throw new Error('删除导演台需要确认：请传 confirm=true')
    await loadProject(this.workspaceDir, project)
    await removeStage(this.workspaceDir, project, id)
    return { deleted: id }
  }

  /**
   * Agent 的增量编辑入口：读文档 → 领域操作 → 落盘。
   *
   * action 与领域函数的对应：
   * - add-shot / duplicate-shot / delete-shot：镜头管理；
   * - add-actor：给活动镜头加白模人物（actorType=humanoid）或几何体；
   * - camera-key：按活动镜头当前相机在 frame 记录相机关键帧；
   * - set-timeline：修改 fps / 时长；容不下最后关键帧时返回错误而不是静默截断。
   */
  async editStage(projectId: string, stageId: string, action: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const document = await this.getStage(projectId, stageId)
    const active = (item: StageDocument): StageShot => {
      const found = item.shots.find(shot => shot.id === item.activeShotId) ?? item.shots[0]
      if (!found) throw new Error('导演台必须至少有一个镜头')
      return found
    }
    let next: StageDocument
    switch (action) {
      case 'add-shot':
      case 'duplicate-shot':
      case 'delete-shot': {
        const operation = action === 'add-shot' ? addShot(document) : action === 'duplicate-shot' ? duplicateShot(document, document.activeShotId) : deleteShot(document, document.activeShotId)
        if (!operation.ok) throw new Error(operation.reason === 'max-shots' ? '每个导演台最多 30 个镜头' : operation.reason === 'last-shot' ? '至少保留一个镜头' : '镜头不存在')
        next = operation.document
        break
      }
      case 'add-actor': {
        const kind = input.actorType === 'primitive' ? 'primitive' : 'humanoid'
        next = addActor(document, kind)
        break
      }
      case 'camera-key': {
        const shot = active(document)
        const frame = Math.max(0, Math.round(Number(input.frame) || 0))
        const updated = captureCameraKeyframe(shot, frame, shot.camera)
        next = { ...document, shots: document.shots.map(item => (item.id === shot.id ? updated : item)) }
        break
      }
      case 'set-timeline': {
        const shot = active(document)
        const result = applyTimeline(shot, {
          ...(typeof input.fps === 'number' ? { fps: input.fps } : {}),
          ...(typeof input.durationSeconds === 'number' ? { durationSeconds: input.durationSeconds } : {}),
          ...(typeof input.loopPlayback === 'boolean' ? { loopPlayback: input.loopPlayback } : {}),
        })
        if (!result.ok) throw new Error(`时长容不下最后一个关键帧：至少需要 ${result.requiredSeconds} 秒`)
        next = { ...document, shots: document.shots.map(item => (item.id === shot.id ? result.shot : item)) }
        break
      }
      case 'rename-actor': {
        next = updateActor(document, text(input.actorId), { name: text(input.name) || '未命名' })
        break
      }
      default:
        throw new Error(`未知的导演台操作：${action}`)
    }
    return { stage: await saveStage(this.workspaceDir, next) }
  }

  /**
   * Agent 场景规划：自然语言 → 镜头 DSL → 合并进导演台。
   *
   * 模型只输出一个 JSON 对象（actors / camera / timeline / 可选 prompt），
   * 经规范化校验后写入活动镜头；校验失败把错误回喂模型重试，最多两次。
   */
  async planStage(projectId: string, stageId: string, prompt: string): Promise<Record<string, unknown>> {
    const instruction = text(prompt)
    if (!instruction) throw new Error('请描述想要的场景，例如「两个人面对面站在车站，镜头从左向右环绕」')
    const document = await this.getStage(projectId, stageId)
    const system = [
      '你是 3D 预演场景规划器。只输出一个 JSON 对象，不要解释。',
      '字段（都可省略）：',
      '{ "actors": [ { "name": "人物A", "kind": "humanoid|primitive", "primitive": "box|sphere|cylinder|cone|plane",',
      '  "position": [x,y,z], "rotation": [x,y,z], "scale": [x,y,z], "color": "#rrggbb",',
      '  "pose": { "clip": "idle|walk|run", "phase": 0..1, "continuousMotion": true|false } } ],',
      '  "camera": { "position": [x,y,z], "rotation": [x,y,z], "focalLength": 18..120 },',
      '  "timeline": { "fps": 24|25|30, "durationSeconds": 1..60 } }',
      '坐标单位米，y 向上，人物脚底在 y=0；人物默认放在原点附近，镜头看向人物。',
    ].join('\n')
    let reply = ''
    let lastError = ''
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const user = attempt === 0
        ? instruction
        : `${instruction}\n\n上一次输出无效（${lastError}）。请重新输出完整 JSON。`
      reply = await this.llm.complete({ system, user, maxTokens: 4000, purpose: 'plan' })
      try {
        return await this.applyPlan(document, reply)
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
    throw new Error(`场景规划失败：模型输出无法校验。${lastError}`)
  }

  /** 解析模型输出并合并进活动镜头；结构不合法时抛出可回喂的错误。 */
  private async applyPlan(document: StageDocument, reply: string): Promise<Record<string, unknown>> {
    const { parseJsonReply } = await import('../llm.js')
    const plan = parseJsonReply(reply)
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('需要 JSON 对象')
    const patch = plan as { actors?: unknown; camera?: unknown; timeline?: unknown }
    let next = document
    if (Array.isArray(patch.actors)) {
      for (const raw of patch.actors.slice(0, 20)) {
        if (!raw || typeof raw !== 'object') continue
        const item = raw as Record<string, unknown>
        const kind = item.kind === 'primitive' ? 'primitive' : 'humanoid'
        next = addActor(next, kind)
        const shot = next.shots.find(entry => entry.id === next.activeShotId)
        const actor = shot?.actors[shot.actors.length - 1]
        if (!actor) continue
        const primitive = text(item.primitive)
        next = updateActor(next, actor.id, {
          name: text(item.name) || actor.name,
          ...(Array.isArray(item.position) ? { position: item.position.slice(0, 3).map(Number) as [number, number, number] } : {}),
          ...(Array.isArray(item.rotation) ? { rotation: item.rotation.slice(0, 3).map(Number) as [number, number, number] } : {}),
          ...(Array.isArray(item.scale) ? { scale: item.scale.slice(0, 3).map(Number) as [number, number, number] } : {}),
          ...(text(item.color) ? { color: text(item.color) } : {}),
          ...(kind === 'primitive' && (primitive === 'box' || primitive === 'sphere' || primitive === 'cylinder' || primitive === 'cone' || primitive === 'plane')
            ? { primitive }
            : {}),
        })
      }
    }
    if (patch.camera && typeof patch.camera === 'object') {
      const camera = patch.camera as Record<string, unknown>
      next = { ...next, shots: next.shots.map(entry => (entry.id === next.activeShotId ? {
        ...entry,
        camera: {
          ...entry.camera,
          ...(Array.isArray(camera.position) ? { position: camera.position.slice(0, 3).map(Number) as [number, number, number] } : {}),
          ...(Array.isArray(camera.rotation) ? { rotation: camera.rotation.slice(0, 3).map(Number) as [number, number, number] } : {}),
          ...(typeof camera.focalLength === 'number' ? { focalLength: camera.focalLength } : {}),
        },
      } : entry)) }
    }
    if (patch.timeline && typeof patch.timeline === 'object') {
      const timeline = patch.timeline as Record<string, unknown>
      next = { ...next, shots: next.shots.map(entry => (entry.id === next.activeShotId ? {
        ...entry,
        timeline: {
          ...entry.timeline,
          ...(typeof timeline.fps === 'number' ? { fps: timeline.fps } : {}),
          ...(typeof timeline.durationSeconds === 'number' ? { durationSeconds: timeline.durationSeconds } : {}),
        },
      } : entry)) }
    }
    const normalized = normalizeStageDocument(next)
    if (!normalized) throw new Error('规划结果合并后文档不可用')
    const saved = await saveStage(this.workspaceDir, normalized)
    return { stage: saved, planned: reply.slice(0, 2000) }
  }

  /** Blender 是否可用；解析顺序与环境检测一致（BLENDER_PATH → 安装目录 → PATH）。 */
  async blenderStatus(blenderBin?: string): Promise<{ available: boolean; version?: string }> {
    const version = await detectBlender(text(blenderBin))
    return version ? { available: true, version } : { available: false }
  }

  /**
   * 把 `.blend` 转成 GLB 并写入项目 `stage/models/`。
   *
   * 需要本机 Blender；失败时抛出带指引的错误，不静默回落。
   * @returns 项目内相对路径，供 three 的 GLTFLoader 通过 `/drama-media` 加载。
   */
  async importBlend(projectId: string, blendPath: string, blenderBin?: string): Promise<{ file: string; elapsedMs: number }> {
    const project = text(projectId)
    const source = text(blendPath)
    if (!project || !source) throw new Error('请提供项目 id 与 .blend 文件的本机绝对路径')
    await loadProject(this.workspaceDir, project)
    const { glb, elapsedMs } = await convertBlendToGlb(source, text(blenderBin))
    const relative = `stage/models/${Date.now().toString(36)}-${basename(source, extname(source))}.glb`
    const absolute = join(projectDir(this.workspaceDir, project), relative)
    await mkdir(dirname(absolute), { recursive: true })
    await writeFile(absolute, glb)
    return { file: relative, elapsedMs }
  }

  /**
   * 接收浏览器渲染好的导出文件：写入项目 `stage/render/`，并登记为白模素材。
   *
   * 二进制经 base64 传入（HTTP 层是 JSON）；大小上限与白模导入一致。
   * @returns 写入的相对路径与白模素材记录。
   */
  async exportStage(input: StageExportInput): Promise<{ file: string; url: string; asset: WhiteModelAsset }> {
    const projectId = text(input.projectId)
    const stageId = text(input.stageId)
    if (!projectId || !stageId) throw new Error('请提供项目与导演台 id')
    const extension = MIME_EXT[input.mime]
    if (!extension) throw new Error(`不支持的导出类型：${input.mime}`)
    await loadProject(this.workspaceDir, projectId)
    const document = await loadStage(this.workspaceDir, projectId, stageId)
    if (!document) throw new Error(`导演台 ${stageId} 不存在`)

    const buffer = Buffer.from(input.base64, 'base64')
    if (buffer.byteLength === 0) throw new Error('导出内容为空')
    if (buffer.byteLength > 2 * 1024 * 1024 * 1024) throw new Error('导出文件超过 2GB')
    // shotId 只接受该导演台里真实存在的镜头 id：它拼进文件名，不能是任意字符串。
    const shotId = text(input.shotId) || document.activeShotId
    if (!document.shots.some(shot => shot.id === shotId)) throw new Error(`镜头 ${shotId} 不属于导演台 ${stageId}`)
    // zip（PNG 序列）不是白模素材可登记的媒体：在写文件前拒绝，避免留下孤儿文件。
    if (extension !== 'mp4' && extension !== 'webm') {
      throw new Error(`导出类型 ${input.mime} 不能登记为白模素材：请改用 MP4/WebM，或只在浏览器下载`)
    }
    const relative = `${STAGE_RENDER_DIR}/${stageId}-${shotId}-${Date.now().toString(36)}.${extension}`
    const root = projectDir(this.workspaceDir, projectId)
    const absolute = join(root, relative)
    if (!absolute.startsWith(root + sep)) throw new Error('导出路径越界')
    await mkdir(join(root, STAGE_RENDER_DIR), { recursive: true })
    await writeFile(absolute, buffer)

    const meta = [
      `导演台导出：${document.title}`,
      input.frames ? `${input.frames} 帧` : '',
      input.fps ? `${input.fps}fps` : '',
      input.codec ? `编码 ${input.codec}` : '',
    ].filter(Boolean).join(' · ')
    const registered = await whiteModelRegisterLocal(this.workspaceDir, projectId, { file: relative, name: `${document.title}-${shotId}`, note: meta })
    const { sourcePath: _omitted, ...asset } = registered.asset
    return { file: relative, url: `/drama-media/${projectId}/${relative}`, asset }
  }
}
