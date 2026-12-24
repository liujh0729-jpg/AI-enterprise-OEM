/**
 * 3D 导演台的浏览器侧接口：导演台文档的读写（路径见 `paths.ts` 的 stage 段）。
 *
 * 唯一网络出口是 `../http.js`；本文件只拼路径、校验响应形状。
 */
import type { StageDocument } from '../../contract/stage.js'
import { getJson, isRecord, postJson } from '../http.js'
import { API_PATHS } from './paths.js'

export interface StageSummary {
  readonly id: string
  readonly title: string
  readonly updatedAt: string
  readonly shotCount: number
}

export interface StageListResult {
  readonly stages: StageSummary[]
  /** 文件损坏、被跳过的导演台 id。 */
  readonly broken: string[]
}

function stageSummaryOf(value: unknown): StageSummary | null {
  if (!isRecord(value)) return null
  const id = typeof value.id === 'string' ? value.id : ''
  if (id === '') return null
  return {
    id,
    title: typeof value.title === 'string' ? value.title : id,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
    shotCount: typeof value.shotCount === 'number' ? value.shotCount : 0,
  }
}

export async function fetchStageList(projectId: string): Promise<StageListResult> {
  const data = await getJson<Record<string, unknown>>(API_PATHS.stage.list(projectId))
  const rows = Array.isArray(data.stages) ? data.stages : []
  return {
    stages: rows.map(stageSummaryOf).filter((row): row is StageSummary => row !== null),
    broken: Array.isArray(data.broken) ? data.broken.filter((id): id is string => typeof id === 'string') : [],
  }
}

export function fetchStage(projectId: string, stageId: string): Promise<StageDocument> {
  return getJson<StageDocument>(API_PATHS.stage.get(projectId, stageId))
}

export async function createStage(projectId: string, title: string): Promise<StageDocument> {
  const data = await postJson<{ stage?: StageDocument }>(API_PATHS.stage.create, { projectId, title })
  if (data.stage === undefined) throw new Error('创建导演台失败：返回结果缺少文档')
  return data.stage
}

export async function saveStage(document: StageDocument): Promise<StageDocument> {
  const data = await postJson<{ stage?: StageDocument }>(API_PATHS.stage.save, { document })
  if (data.stage === undefined) throw new Error('保存导演台失败：返回结果缺少文档')
  return data.stage
}

export async function deleteStage(projectId: string, stageId: string): Promise<void> {
  await postJson(API_PATHS.stage.remove, { projectId, stageId, confirm: true })
}

export interface StageExportUpload {
  readonly projectId: string
  readonly stageId: string
  readonly shotId?: string
  readonly mime: string
  readonly base64: string
  readonly frames?: number
  readonly fps?: number
  readonly codec?: string
}

export interface StageExportResult {
  /** 项目内相对路径。 */
  readonly file: string
  /** `/drama-media/...` 预览地址。 */
  readonly url: string
}

/** 把渲染好的导出文件交给宿主：写入项目目录并登记为白模素材。 */
export async function uploadStageExport(input: StageExportUpload): Promise<StageExportResult> {
  return postJson<StageExportResult>(API_PATHS.stage.export, input)
}

/** 图片生成 3D 的结果：成功时带更新后的导演台文档与新增 actor。 */
export interface StageGenerate3dResult {
  readonly ok: boolean
  readonly model: { readonly provider: string; readonly model: string }
  readonly artifact?: { readonly file: string; readonly url: string; readonly format: string; readonly bytes: number }
  readonly text?: string
  readonly error?: string
  readonly stage?: StageDocument
  readonly actor?: { readonly id: string; readonly name: string }
}

/** 上传图片生成 3D 模型并加入导演台活动镜头。 */
export async function generateStage3d(input: {
  readonly projectId: string
  readonly stageId: string
  readonly imageBase64: string
  readonly mime?: string
  readonly prompt?: string
  readonly model?: string
}): Promise<StageGenerate3dResult> {
  const data = await postJson<unknown>(API_PATHS.stage.generate3d, input)
  if (data === null || typeof data !== 'object' || typeof (data as { ok?: unknown }).ok !== 'boolean') {
    throw new Error('生成 3D 失败：返回结果缺少 ok 字段，请确认宿主已更新后重试')
  }
  return data as StageGenerate3dResult
}

/** Blender 是否可用（与环境检测同一套解析）。 */
export async function fetchBlenderStatus(): Promise<{ available: boolean; version?: string }> {
  const data = await getJson<{ available?: unknown; version?: unknown }>(API_PATHS.stage.blender)
  return {
    available: data.available === true,
    ...(typeof data.version === 'string' ? { version: data.version } : {}),
  }
}

/**
 * 把本机 `.blend` 转成 GLB 写入项目，返回项目内相对路径与耗时。
 * @param projectId - 项目 id。
 * @param path - `.blend` 文件的本机绝对路径。
 */
export async function importBlend(projectId: string, path: string): Promise<{ file: string; elapsedMs: number }> {
  return postJson<{ file: string; elapsedMs: number }>(API_PATHS.stage.importBlend, { projectId, path })
}

/** Blob → base64（不带 data URL 前缀），分块避免超长参数栈。 */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}
