/**
 * 素材域：项目内媒体与外链文件的原始响应、素材库、节点产物，
 * 以及云端资产来源（数字资产管理 / 对象存储）配置。全部落在 `/api/drama` 与 `/drama-media`、`/drama-asset` 上。
 *
 * `tos` 相关路由只回显/保存对象存储字段：数字资产管理是资产主通道，
 * TOS 仅在用户于其中显式选择为对象存储来源时生效；`tos-upload` 优先走平台数字资产。
 */
import type { IncomingMessage } from 'node:http'
import type { ApiContext } from './http.js'
import { verifyAssetToken } from '../assets/link.js'

export function registerAssetRoutes(api: ApiContext): void {
  const { send, service } = api
  // text 在接口上是方法签名：单独取别名会丢掉接收者，这里包一层保持调用点不变。
  const text = (value: unknown): string => api.text(value)

  api.route({
    kind: 'prefix',
    path: '/drama-media',
    auth: 'required',
    handler: async (req, res, peer) => {
      try {
        if (!api.guardOwner(res, peer)) return
        if (!api.guardRead(req, res)) return
        const url = new URL(req.url || '/', 'http://local')
        const parts = url.pathname.slice('/drama-media/'.length).split('/').filter(Boolean).map(part => decodeURIComponent(part))
        const projectId = parts.shift() || ''
        const rel = parts.join('/')
        if (!projectId || !rel) { send(res, 404, { error: '媒体文件不存在' }); return }
        const file = await service.mediaFilePath(projectId, rel)
        await api.serveStoredFile(req, res, file, 'private, max-age=60')
      } catch (error) {
        if (res.headersSent) {
          res.destroy()
          return
        }
        send(res, 404, { error: error instanceof Error ? error.message : '媒体文件不存在' })
      }
    },
  })

  api.route({
    kind: 'prefix',
    path: '/drama-asset',
    auth: 'anonymous',
    handler: async (req, res) => {
      try {
        if (!api.guardRead(req, res)) return
        const url = new URL(req.url || '/', 'http://local')
        const token = decodeURIComponent(url.pathname.slice('/drama-asset/'.length))
        const link = await verifyAssetToken(token)
        const file = await service.mediaFilePath(link.projectId, link.relative)
        await api.serveStoredFile(req, res, file, 'public, max-age=60')
      } catch (error) {
        if (res.headersSent) {
          res.destroy()
          return
        }
        send(res, 403, { error: error instanceof Error ? error.message : '资产外链无效' })
      }
    },
  })

  api.get('node-asset/list', async (_req, res, url) => { send(res, 200, await service.listNodeAssetsOf(
    url.searchParams.get('id') || '',
    url.searchParams.get('nodeId') || '',
  )) })
  api.get('assets', async (_req, res, url) => { send(res, 200, await service.assetsOf(url.searchParams.get('id') || '')) })
  api.get('white-model/list', async (_req, res, url) => { send(res, 200, await service.listWhiteModels(url.searchParams.get('id') || '')) })
  api.get('tos', async (_req, res) => { send(res, 200, await service.tosStatus()) })
  api.get('asset-channel', async (_req, res) => { send(res, 200, await service.assetChannel()) })

  api.post('node-asset/upload', async (req, res, url) => {
    const header = req.headers['x-file-name']
    const rawName = Array.isArray(header) ? header[0] : header
    send(res, 200, await service.uploadNodeAssetOf(
      req,
      url.searchParams.get('projectId') || '',
      url.searchParams.get('nodeId') || '',
      rawName ? decodeURIComponent(rawName) : 'upload',
    ))
  })

  /** 上传动作共用 `x-file-name` 头与 `projectId` 查询参数；`asset-upload` 额外认 `folder`。 */
  const uploadName = (req: IncomingMessage): string => {
    const header = req.headers['x-file-name']
    const rawName = Array.isArray(header) ? header[0] : header
    return rawName ? decodeURIComponent(rawName) : 'upload'
  }
  api.post('asset-upload', async (req, res, url) => { send(res, 200, await service.uploadAsset(
    req,
    url.searchParams.get('projectId') || '',
    uploadName(req),
    url.searchParams.get('folder') || '',
  )) })
  api.post('reference-upload', async (req, res, url) => { send(res, 200, await service.uploadReference(
    req,
    url.searchParams.get('projectId') || '',
    uploadName(req),
  )) })

  api.postJson('node-asset/remove', async (_req, res, _url, body) => { send(res, 200, await service.removeNodeAssetOf(
    text(body.projectId),
    text(body.nodeId),
    text(body.id),
  )) })
  api.postJson('tos', async (_req, res, _url, body) => { send(res, 200, await service.saveTos(body)) })
  api.postJson('asset-channel', async (_req, res, _url, body) => { send(res, 200, await service.saveAssetChannel(body)) })
  api.postJson('asset-channel-test', async (_req, res) => { send(res, 200, await service.assetChannelTest()) })
  api.postJson('asset-folders', async (_req, res, _url, body) => { send(res, 200, { folder: await service.createAssetFolder(text(body.projectId), text(body.name)) }) })
  api.postJson('asset-folders/delete', async (_req, res, _url, body) => { send(res, 200, await service.deleteAssetFolder(text(body.projectId), text(body.id))) })
  api.postJson('asset-remove', async (_req, res, _url, body) => { send(res, 200, await service.removeAsset(text(body.projectId), text(body.id))) })
  api.postJson('white-model/import', async (_req, res, _url, body) => { send(res, 200, await service.importWhiteModel(text(body.projectId), body)) })
  api.postJson('white-model/remove', async (_req, res, _url, body) => { send(res, 200, await service.removeWhiteModel(text(body.projectId), text(body.id))) })
  api.postJson('asset-sync', async (_req, res, _url, body) => { send(res, 200, await service.syncAssets(text(body.projectId))) })
  api.postJson('asset-link', async (_req, res, _url, body) => { send(res, 200, await service.assetLink(body)) })
  api.postJson('tos-test', async (_req, res) => { send(res, 200, await service.tosTest()) })
  api.postJson('tos-upload', async (_req, res, _url, body) => { send(res, 200, await service.tosUpload(body)) })
}
