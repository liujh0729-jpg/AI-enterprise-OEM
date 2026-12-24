/**
 * 3D 服装设计（Garment）路由：工作台在 `/api/drama` 上的动作。
 *
 * GET  `garment-env`、`garment-list?id=`、`garment?id=&garmentId=`、`garment-templates`、`model3d-catalog`
 * POST `garment-create {projectId,title?,templateId?}`、`garment-save {document}`、`garment-delete {projectId,garmentId,confirm}`、
 *      `garment-simulate {projectId,garmentId,frames?}`、
 *      `garment-export {projectId,garmentId,format,frame?,base64?,text?}`、
 *      `garment-generate3d {projectId,garmentId?,imageBase64,mime?,prompt?,model?}`、
 *      `garment-import-model {projectId,garmentId,base64,format,name?}`
 */
import { readJsonBody } from '@aipdd/dsh-awbotdsh-host-kit'
import type { GarmentExportFormat } from '../contract/garment.js'
import type { ApiContext } from './http.js'

const EXPORT_FORMATS: readonly GarmentExportFormat[] = ['glb', 'gltf', 'obj', 'stl', 'snapshot', 'dxf', 'patternJson', 'previewVideo']

/** 导入 3D 模型的 JSON 请求体上限（base64 编码后的体积约为原始文件的 4/3）。 */
const IMPORT_MODEL_MAX_BODY = 48 * 1024 * 1024

export function registerGarmentRoutes(api: ApiContext): void {
  const { send, service } = api
  const text = (value: unknown): string => api.text(value)

  api.get('garment-env', async (_req, res) => { send(res, 200, await service.garmentEnv()) })
  api.get('garment-list', async (_req, res, url) => { send(res, 200, await service.garmentList(url.searchParams.get('id') || '')) })
  api.get('garment', async (_req, res, url) => { send(res, 200, await service.garmentOf(
    url.searchParams.get('id') || '',
    url.searchParams.get('garmentId') || '',
  )) })
  api.get('garment-templates', (_req, res) => { send(res, 200, { templates: service.garmentTemplates() }) })
  api.get('model3d-catalog', async (_req, res) => { send(res, 200, await service.model3dCatalog()) })

  api.postJson('garment-create', async (_req, res, _url, body) => { send(res, 200, { garment: await service.createGarment(text(body.projectId), text(body.title), text(body.templateId)) }) })
  api.postJson('garment-save', async (_req, res, _url, body) => { send(res, 200, { garment: await service.saveGarment(body.document) }) })
  api.postJson('garment-delete', async (_req, res, _url, body) => { send(res, 200, await service.deleteGarment(
    text(body.projectId),
    text(body.garmentId),
    body.confirm === true,
  )) })
  api.postJson('garment-export', async (_req, res, _url, body) => {
    const rawFormat = text(body.format)
    const format = EXPORT_FORMATS.find(candidate => candidate === rawFormat)
    if (format === undefined) throw new Error(`不支持的导出格式：${rawFormat || '（空）'}`)
    const frame = typeof body.frame === 'number' && Number.isFinite(body.frame) ? body.frame : undefined
    send(res, 200, await service.exportGarment({
      projectId: text(body.projectId),
      garmentId: text(body.garmentId),
      format,
      ...(frame === undefined ? {} : { frame }),
      ...(text(body.base64) ? { base64: text(body.base64) } : {}),
      ...(text(body.text) ? { text: text(body.text) } : {}),
    }))
  })
  api.postJson('garment-generate3d', async (_req, res, _url, body) => {
    send(res, 200, await service.garmentGenerate3d({
      projectId: text(body.projectId),
      ...(text(body.garmentId) ? { garmentId: text(body.garmentId) } : {}),
      imageBase64: text(body.imageBase64),
      ...(text(body.mime) ? { mime: text(body.mime) } : {}),
      ...(text(body.prompt) ? { prompt: text(body.prompt) } : {}),
      ...(text(body.model) ? { model: text(body.model) } : {}),
    }))
  })
  // 原始上传路径：模型 base64 可能超过默认 12MB JSON 上限，单独用更大的上限读取。
  api.post('garment-import-model', async (req, res) => {
    const body = await readJsonBody(req, IMPORT_MODEL_MAX_BODY)
    send(res, 200, await service.garmentImportModel({
      projectId: text(body.projectId),
      garmentId: text(body.garmentId),
      base64: text(body.base64),
      format: text(body.format),
      ...(text(body.name) ? { name: text(body.name) } : {}),
    }))
  })
  api.postJson('garment-simulate', async (_req, res, _url, body) => {
    const frames = typeof body.frames === 'number' && Number.isFinite(body.frames) ? body.frames : undefined
    send(res, 200, await service.simulateGarment({
      projectId: text(body.projectId),
      garmentId: text(body.garmentId),
      ...(frames === undefined ? {} : { frames }),
    }))
  })
}
