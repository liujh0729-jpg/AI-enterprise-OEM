/**
 * 项目域：项目生命周期、源文、画布位置、节点配置、Beat 文案与提示词预设。
 * 全部落在 `/api/drama` 的 project/canvas/story 动作上。
 */
import type { ApiContext } from './http.js'

export function registerProjectRoutes(api: ApiContext): void {
  const { send, service } = api
  // text 在接口上是方法签名：单独取别名会丢掉接收者，这里包一层保持调用点不变。
  const text = (value: unknown): string => api.text(value)

  api.get('project', async (_req, res, url) => { send(res, 200, await service.projectDetail(url.searchParams.get('id') || '')) })
  api.get('source', async (_req, res, url) => { send(res, 200, await service.sourceOf(url.searchParams.get('id') || '')) })
  api.get('canvas', async (_req, res, url) => { send(res, 200, await service.canvasOf(url.searchParams.get('id') || '')) })
  api.get('configs', async (_req, res, url) => { send(res, 200, await service.configsOf(url.searchParams.get('id') || '')) })
  api.get('beat-context', async (_req, res, url) => { send(res, 200, await service.beatContextOf(
    url.searchParams.get('id') || '',
    url.searchParams.get('episode') || '',
    url.searchParams.get('beat') || '',
  )) })
  api.get('prompt-presets', async (_req, res, url) => { send(res, 200, await service.promptPresets(url.searchParams.get('id') || '')) })

  api.postJson('prompt-presets', async (_req, res, _url, body) => { send(res, 200, await service.savePromptPreset(
    text(body.projectId),
    body.key,
    body.value,
    body.reset === true,
  )) })
  api.postJson('create', async (_req, res, _url, body) => { send(res, 200, { project: await service.create(body) }) })
  api.postJson('style', async (_req, res, _url, body) => { send(res, 200, await service.saveStyleOf(text(body.projectId), body)) })
  api.postJson('import', async (_req, res, _url, body) => { send(res, 200, { project: await service.importFromPath(body) }) })
  api.postJson('saveSource', async (_req, res, _url, body) => { send(res, 200, await service.saveSourceOf(text(body.projectId), text(body.text))) })
  api.postJson('canvas', async (_req, res, _url, body) => { send(res, 200, body.edges === undefined
    ? await service.saveCanvasOf(text(body.projectId), body.positions, body.layoutVersion)
    : await service.saveCanvasOf(text(body.projectId), body.positions, body.layoutVersion, body.edges)) })
  api.postJson('configs', async (_req, res, _url, body) => { send(res, 200, await service.saveConfigsOf(text(body.projectId), body.configs)) })
  api.postJson('beat-context', async (_req, res, _url, body) => { send(res, 200, await service.saveBeatContextOf(text(body.projectId), body)) })
  api.postJson('beats/patch', async (_req, res, _url, body) => { send(res, 200, await service.patchBeatsOf(text(body.projectId), body)) })
  api.postJson('beats/reorder', async (_req, res, _url, body) => { send(res, 200, await service.reorderBeatsOf(text(body.projectId), body)) })
  api.postJson('export', async (_req, res, _url, body) => { send(res, 200, await service.exportProject(text(body.projectId))) })
  api.postJson('delete', async (_req, res, _url, body) => { send(res, 200, await service.deleteProject(text(body.projectId), body.confirm === true)) })
}
