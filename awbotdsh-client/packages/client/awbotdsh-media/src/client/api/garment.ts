/**
 * 3D 服装设计的浏览器侧接口（薄 SDK）：只拼路径、发请求、校验响应形状。
 *
 * 唯一网络出口是 `../http.ts`；类型全部来自共享契约 `src/contract/garment.ts`。
 * 每个方法在形状不符时抛出可操作的中文错误（原因 + 下一步）。
 */
import type {
  GarmentArtifact,
  GarmentDocument,
  GarmentEnvReport,
  GarmentExportFormat,
  GarmentSimulateSummary,
  GarmentStageProp,
  GarmentSummary,
} from '../../contract/garment.js'
import type { Generate3dResult, Model3dCatalog } from '../../contract/model3d.js'
import { getJson, isRecord, postJson } from '../http.js'
import { API_PATHS } from './paths.js'

/** 版型模板摘要。 */
export interface GarmentTemplateInfo {
  readonly id: string
  readonly name: string
  readonly nameEn: string
  readonly pieceCount: number
}

/** 产物字段：缺 `file`/`url` 视为畸形，返回 null。 */
function artifactOf(value: unknown): GarmentArtifact | null {
  if (!isRecord(value)) return null
  const file = typeof value.file === 'string' ? value.file : ''
  const url = typeof value.url === 'string' ? value.url : ''
  if (file === '' || url === '') return null
  const format = typeof value.format === 'string' ? value.format as GarmentExportFormat : 'snapshot'
  return {
    file,
    url,
    format,
    source: typeof value.source === 'string' ? value.source : format,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    ...(typeof value.bytes === 'number' ? { bytes: value.bytes } : {}),
  }
}

/** 款式索引项：缺 id 视为畸形。 */
function summaryOf(value: unknown): GarmentSummary | null {
  if (!isRecord(value)) return null
  const id = typeof value.id === 'string' ? value.id : ''
  if (id === '') return null
  return {
    id,
    title: typeof value.title === 'string' && value.title !== '' ? value.title : id,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
    artifactCount: typeof value.artifactCount === 'number' ? value.artifactCount : 0,
    ...(typeof value.pieceCount === 'number' ? { pieceCount: value.pieceCount } : {}),
  }
}

/** 完整文档：缺 id 视为畸形。 */
function documentOf(value: unknown): GarmentDocument | null {
  if (!isRecord(value)) return null
  const id = typeof value.id === 'string' ? value.id : ''
  if (id === '') return null
  return value as unknown as GarmentDocument
}

/** 读取环境报告（内置引擎始终就绪）。 */
export async function fetchGarmentEnv(): Promise<GarmentEnvReport> {
  const data = await getJson<GarmentEnvReport>(API_PATHS.garment.env)
  if (!isRecord(data) || typeof data.ready !== 'boolean') {
    throw new Error('检测 3D 服装设计环境失败：返回结果缺少环境报告，请确认宿主已更新后重试')
  }
  return data
}

/** 读取内置版型模板列表。 */
export async function fetchGarmentTemplates(): Promise<GarmentTemplateInfo[]> {
  const data = await getJson<{ templates?: unknown }>(API_PATHS.garment.templates)
  if (!isRecord(data) || !Array.isArray(data.templates)) {
    throw new Error('读取版型模板失败：返回结果缺少 templates 数组')
  }
  return data.templates.filter(isRecord).map(item => ({
    id: typeof item.id === 'string' ? item.id : '',
    name: typeof item.name === 'string' ? item.name : '',
    nameEn: typeof item.nameEn === 'string' ? item.nameEn : '',
    pieceCount: typeof item.pieceCount === 'number' ? item.pieceCount : 0,
  })).filter(item => item.id !== '')
}

/** 读取图片生成 3D 的模型目录（DSH 模型网关里的模型 + 当前默认）。 */
export async function fetchModel3dCatalog(): Promise<Model3dCatalog> {
  const data = await getJson<unknown>(API_PATHS.garment.model3dCatalog)
  if (!isRecord(data) || !Array.isArray(data.options)) {
    throw new Error('读取 3D 模型目录失败：返回结果缺少 options 数组')
  }
  const defaultModel = isRecord(data.defaultModel) && typeof data.defaultModel.model === 'string'
    ? { provider: typeof data.defaultModel.provider === 'string' ? data.defaultModel.provider : '', model: data.defaultModel.model }
    : undefined
  const options = data.options.filter(isRecord).map(item => ({
    id: typeof item.id === 'string' ? item.id : '',
    label: typeof item.label === 'string' ? item.label : '',
    provider: typeof item.provider === 'string' ? item.provider : '',
    isDefault: item.isDefault === true,
  })).filter(item => item.id !== '')
  return {
    ...(defaultModel === undefined ? {} : { defaultModel }),
    options,
  }
}

/** 图片生成 3D 的结果：成功时带生成出的款式文档。 */
export interface GarmentGenerate3dResult extends Generate3dResult {
  readonly garment?: GarmentDocument
}

/** 上传图片生成 3D 模型并登记到款式（不传 garmentId 时新建款式）。 */
export async function generateGarment3d(input: {
  readonly projectId: string
  readonly garmentId?: string
  readonly imageBase64: string
  readonly mime?: string
  readonly prompt?: string
  readonly model?: string
}): Promise<GarmentGenerate3dResult> {
  const body: Record<string, unknown> = {
    projectId: input.projectId,
    imageBase64: input.imageBase64,
  }
  if (input.garmentId !== undefined && input.garmentId !== '') body.garmentId = input.garmentId
  if (input.mime !== undefined && input.mime !== '') body.mime = input.mime
  if (input.prompt !== undefined && input.prompt !== '') body.prompt = input.prompt
  if (input.model !== undefined && input.model !== '') body.model = input.model
  const data = await postJson<unknown>(API_PATHS.garment.generate3d, body)
  if (!isRecord(data) || typeof data.ok !== 'boolean') {
    throw new Error('生成 3D 失败：返回结果缺少 ok 字段，请确认宿主已更新后重试')
  }
  return data as unknown as GarmentGenerate3dResult
}

/** 导入外部 3D 模型（GLB / GLTF / FBX）的结果：新舞台物件与保存后的款式文档。 */
export interface GarmentImportModelResult {
  readonly prop: GarmentStageProp
  readonly garment: GarmentDocument
}

/** 上传外部 3D 模型并登记为款式的舞台物件。 */
export async function importGarmentModel(input: {
  readonly projectId: string
  readonly garmentId: string
  readonly base64: string
  readonly format: 'glb' | 'gltf' | 'fbx'
  readonly name?: string
}): Promise<GarmentImportModelResult> {
  const body: Record<string, unknown> = {
    projectId: input.projectId,
    garmentId: input.garmentId,
    base64: input.base64,
    format: input.format,
  }
  if (input.name !== undefined && input.name !== '') body.name = input.name
  const data = await postJson<unknown>(API_PATHS.garment.importModel, body)
  if (!isRecord(data) || !isRecord(data.prop) || documentOf(data.garment) === null) {
    throw new Error('导入 3D 模型失败：返回结果缺少舞台物件或款式文档，请确认宿主已更新后重试')
  }
  return { prop: data.prop as unknown as GarmentStageProp, garment: data.garment as GarmentDocument }
}

/** 读取项目内的款式列表。 */
export async function fetchGarmentList(projectId: string): Promise<GarmentSummary[]> {
  const data = await getJson<{ garments?: unknown }>(API_PATHS.garment.list(projectId))
  if (!isRecord(data) || !Array.isArray(data.garments)) {
    throw new Error('读取款式列表失败：返回结果缺少 garments 数组，请确认项目已保存后重试')
  }
  return data.garments.map(summaryOf).filter((item): item is GarmentSummary => item !== null)
}

/** 读取一件款式的完整文档。 */
export async function fetchGarment(projectId: string, garmentId: string): Promise<GarmentDocument> {
  const data = await getJson<unknown>(API_PATHS.garment.get(projectId, garmentId))
  const document = documentOf(data)
  if (document === null) throw new Error('读取款式失败：返回结果缺少文档 id，请刷新款式列表后重试')
  return document
}

/** 新建一件款式（可按版型模板）。 */
export async function createGarment(projectId: string, title: string, templateId?: string): Promise<GarmentDocument> {
  const body: Record<string, unknown> = { projectId, title }
  if (templateId !== undefined && templateId !== '') body.templateId = templateId
  const data = await postJson<{ garment?: unknown }>(API_PATHS.garment.create, body)
  const document = isRecord(data) ? documentOf(data.garment) : null
  if (document === null) throw new Error('创建款式失败：返回结果缺少文档')
  return document
}

/** 保存款式文档。 */
export async function saveGarment(document: GarmentDocument): Promise<GarmentDocument> {
  const data = await postJson<{ garment?: unknown }>(API_PATHS.garment.save, { document })
  const saved = isRecord(data) ? documentOf(data.garment) : null
  if (saved === null) throw new Error('保存款式失败：返回结果缺少文档')
  return saved
}

/** 删除一件款式（`confirm` 由宿主二次校验）。 */
export async function deleteGarment(projectId: string, garmentId: string): Promise<string> {
  const data = await postJson<{ deleted?: unknown }>(API_PATHS.garment.remove, { projectId, garmentId, confirm: true })
  if (!isRecord(data) || typeof data.deleted !== 'string') {
    throw new Error('删除款式失败：返回结果缺少已删除的款式 id')
  }
  return data.deleted
}

/** 在宿主端跑布料模拟（PBD 解算）。 */
export async function simulateGarment(projectId: string, garmentId: string, frames?: number): Promise<GarmentSimulateSummary> {
  const body: Record<string, unknown> = { projectId, garmentId }
  if (frames !== undefined) body.frames = frames
  const data = await postJson<GarmentSimulateSummary>(API_PATHS.garment.simulate, body)
  if (!isRecord(data) || typeof data.ok !== 'boolean') {
    throw new Error('模拟失败：返回结果缺少 ok 字段')
  }
  return {
    ok: data.ok,
    frames: typeof data.frames === 'number' ? data.frames : 0,
    pieces: typeof data.pieces === 'number' ? data.pieces : 0,
    vertices: typeof data.vertices === 'number' ? data.vertices : 0,
  }
}

/** 导出请求参数。 */
export interface GarmentExportInput {
  readonly projectId: string
  readonly garmentId: string
  readonly format: GarmentExportFormat
  readonly frame?: number
  readonly base64?: string
  readonly text?: string
}

/** 导出模型/纸样/上传渲染快照与视频，返回产物记录。 */
export async function exportGarment(input: GarmentExportInput): Promise<GarmentArtifact> {
  const body: Record<string, unknown> = {
    projectId: input.projectId,
    garmentId: input.garmentId,
    format: input.format,
  }
  if (input.frame !== undefined) body.frame = input.frame
  if (input.base64 !== undefined && input.base64 !== '') body.base64 = input.base64
  if (input.text !== undefined && input.text !== '') body.text = input.text
  const data = await postJson<unknown>(API_PATHS.garment.export, body)
  const artifact = artifactOf(data)
  if (artifact === null) throw new Error('导出失败：返回结果缺少产物文件或预览地址')
  return artifact
}
