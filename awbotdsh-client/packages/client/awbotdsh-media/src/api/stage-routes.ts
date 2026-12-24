/**
 * Stage 域路由：3D 导演台文档在 `/api/drama` 上的动作。
 *
 * GET  `stage-list?id=`、`stage?id=&stageId=`、`stage-blender`
 * POST `stage-create {projectId,title?}`、`stage-save {document}`、`stage-delete {projectId,stageId,confirm}`、
 *      `stage-export {projectId,stageId,shotId?,mime,base64,frames?,fps?,codec?}`、
 *      `stage-import-blend {projectId,path,blenderBin?}`、
 *      `stage-generate3d {projectId,stageId,imageBase64,mime?,prompt?,model?}`
 */
import type { ApiContext } from './http.js'

export function registerStageRoutes(api: ApiContext): void {
  const { send, service } = api
  const text = (value: unknown): string => api.text(value)

  api.get('stage-list', async (_req, res, url) => { send(res, 200, await service.stageList(url.searchParams.get('id') || '')) })
  api.get('stage', async (_req, res, url) => { send(res, 200, await service.stageOf(
    url.searchParams.get('id') || '',
    url.searchParams.get('stageId') || '',
  )) })
  api.get('stage-blender', async (_req, res) => { send(res, 200, await service.blenderStatus()) })

  api.postJson('stage-create', async (_req, res, _url, body) => { send(res, 200, { stage: await service.createStage(text(body.projectId), text(body.title)) }) })
  api.postJson('stage-save', async (_req, res, _url, body) => { send(res, 200, { stage: await service.saveStage(body.document) }) })
  api.postJson('stage-delete', async (_req, res, _url, body) => { send(res, 200, await service.deleteStage(
    text(body.projectId),
    text(body.stageId),
    body.confirm === true,
  )) })
  api.postJson('stage-export', async (_req, res, _url, body) => { send(res, 200, await service.exportStage({
    projectId: text(body.projectId),
    stageId: text(body.stageId),
    ...(text(body.shotId) ? { shotId: text(body.shotId) } : {}),
    mime: text(body.mime),
    base64: typeof body.base64 === 'string' ? body.base64 : '',
    ...(typeof body.frames === 'number' ? { frames: body.frames } : {}),
    ...(typeof body.fps === 'number' ? { fps: body.fps } : {}),
    ...(text(body.codec) ? { codec: text(body.codec) } : {}),
  })) })
  api.postJson('stage-generate3d', async (_req, res, _url, body) => { send(res, 200, await service.stageGenerate3d({
    projectId: text(body.projectId),
    stageId: text(body.stageId),
    imageBase64: text(body.imageBase64),
    ...(text(body.mime) ? { mime: text(body.mime) } : {}),
    ...(text(body.prompt) ? { prompt: text(body.prompt) } : {}),
    ...(text(body.model) ? { model: text(body.model) } : {}),
  })) })
  api.postJson('stage-import-blend', async (_req, res, _url, body) => { send(res, 200, await service.importBlend(
    text(body.projectId),
    text(body.path),
    text(body.blenderBin) || undefined,
  )) })
}
