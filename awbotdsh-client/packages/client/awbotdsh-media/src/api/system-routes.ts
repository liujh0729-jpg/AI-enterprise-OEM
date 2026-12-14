/**
 * 系统域：面板文档、静态文件、画布节点脚本，以及 `/api/drama` 上的
 * 全局状态、用户设置与火山 MediaKit 凭据动作。
 */
import type { ApiContext, DramaHandler } from './http.js'

export function registerSystemRoutes(api: ApiContext): void {
  const { send } = api

  const panel: DramaHandler = async (req, res, peer) => {
    if (!api.guardOwner(res, peer)) return
    if (!api.guardRead(req, res)) return
    await api.host.sendPanel(res, req.method === 'HEAD')
  }

  api.route({ kind: 'exact', path: '/drama', auth: 'required', handler: panel })
  api.route({ kind: 'exact', path: '/drama/settings', auth: 'required', handler: panel })

  for (const name of api.host.staticFiles) {
    api.route({
      kind: 'exact',
      path: `/drama/${name}`,
      auth: 'required',
      handler: async (req, res, peer) => {
        if (!api.guardOwner(res, peer)) return
        if (!api.guardRead(req, res)) return
        if (!await api.host.sendStatic(res, name, req.method === 'HEAD')) { send(res, 404, { error: '资源不存在' }); return }
      },
    })
  }

  api.route({
    kind: 'exact',
    path: '/drama/nodes/manifest',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (!api.guardOwner(res, peer)) return
      if (!api.guardRead(req, res)) return
      send(res, 200, { files: await api.nodeScriptNames() })
    },
  })

  api.route({
    kind: 'prefix',
    path: '/drama/nodes',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (!api.guardOwner(res, peer)) return
      if (!api.guardRead(req, res)) return
      const url = new URL(req.url || '/', 'http://local')
      const raw = url.pathname.slice('/drama/nodes/'.length)
      let name = ''
      try {
        name = decodeURIComponent(raw)
      } catch {
        send(res, 404, { error: '节点脚本不存在' })
        return
      }
      if (!await api.serveNodeScript(res, name, req.method === 'HEAD')) send(res, 404, { error: '节点脚本不存在' })
    },
  })

  api.get('', async (_req, res) => { send(res, 200, await api.service.state()) })
  api.get('state', async (_req, res) => { send(res, 200, await api.service.state()) })
  api.postJson('settings', async (_req, res, _url, body) => { send(res, 200, { settings: await api.service.updateSettings(body) }) })
  api.postJson('saveMediaKit', async (_req, res, _url, body) => { send(res, 200, { mediakit: await api.service.saveMediaKit(body) }) })
  api.postJson('clearMediaKit', async (_req, res) => { send(res, 200, { mediakit: await api.service.clearMediaKit() }) })
}
