/**
 * 模型域：宿主模型目录、能力目录与媒体选择器目录。全部是 `/api/drama` 上的只读动作。
 */
import type { ApiContext } from './http.js'

export function registerModelRoutes(api: ApiContext): void {
  const { send, service } = api

  api.get('models', async (_req, res) => { send(res, 200, await service.modelCatalog()) })
  api.get('model-catalog', async (_req, res) => { send(res, 200, await service.capabilityCatalog()) })
  api.get('media-models', async (_req, res) => { send(res, 200, await service.mediaModels()) })
}
