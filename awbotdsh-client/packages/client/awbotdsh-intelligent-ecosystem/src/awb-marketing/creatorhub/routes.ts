/**
 * 自媒体运营的接口分发：挂在营销面板同一个 `/api/marketing` 前缀下，
 * 动作统一使用 `creator/` 前缀，避免与既有营销接口冲突。
 *
 * 只做参数解析与错误收口；业务在 service.ts，素材在 materials.ts。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { CreatorService } from './service.ts'
import type { MaterialQuery, PublishQuery } from './types.ts'

type Send = (res: ServerResponse, status: number, body: unknown) => void
type ReadBody = (req: IncomingMessage) => Promise<Record<string, unknown>>

/** 把 URL 查询串转成 service 可用的材质筛选条件。 */
function queryOf (url: URL): MaterialQuery {
  const query: MaterialQuery = {
    page: Number(url.searchParams.get('page') || 1),
    pageSize: Number(url.searchParams.get('pageSize') || 10),
  }
  const assign = (name: 'source' | 'kind' | 'from' | 'to' | 'keyword'): void => {
    const value = url.searchParams.get(name)?.trim()
    if (value) query[name] = value
  }
  for (const name of ['source', 'kind', 'from', 'to', 'keyword'] as const) assign(name)
  return query
}

/** 把 URL 查询串转成发布台账的筛选条件。 */
function publishQueryOf (url: URL): PublishQuery {
  const query: PublishQuery = {
    page: Number(url.searchParams.get('page') || 1),
    pageSize: Number(url.searchParams.get('pageSize') || 10),
  }
  for (const name of ['status', 'platform', 'keyword'] as const) {
    const value = url.searchParams.get(name)?.trim()
    if (value) query[name] = value
  }
  return query
}

/** 素材原文件的下载 / 预览响应：文件名只来自登记信息。 */
function sendFile (res: ServerResponse, bytes: Buffer, mime: string, name: string): void {
  res.writeHead(200, {
    'content-type': mime,
    'content-length': String(bytes.length),
    'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(bytes)
}

/**
 * 处理一条 `creator/*` 动作。
 * @param req - 原始请求（只有 POST 才读 body）。
 * @param res - 响应，供原文件下载直接写字节。
 * @param url - 已解析的请求地址。
 * @param action - 去掉 `creator/` 之后的动作名。
 * @param creator - 自媒体运营服务。
 * @param readBody - 与营销接口共用的 JSON 读取函数。
 * @param send - 与营销接口共用的 JSON 响应函数。
 * @returns 是否已处理；false 表示不是本域动作。
 */
export async function handleCreator (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  action: string,
  creator: CreatorService,
  readBody: ReadBody,
  send: Send,
): Promise<boolean> {
  const method = req.method ?? 'GET'
  if (method !== 'GET' && method !== 'POST') {
    send(res, 405, { error: '不支持的方法' })
    return true
  }
  const body = method === 'POST' ? await readBody(req) : {}
  if (method === 'GET') {
    if (action === 'state') { send(res, 200, await creator.state()); return true }
    if (action === 'materials') { send(res, 200, await creator.materials(queryOf(url))); return true }
    if (action === 'material') { send(res, 200, await creator.material(Number(url.searchParams.get('id') || 0))); return true }
    if (action === 'file') {
      const file = await creator.materialFile(Number(url.searchParams.get('id') || 0))
      sendFile(res, file.bytes, file.mime, file.name)
      return true
    }
    if (action === 'assets') {
      send(res, 200, { items: await creator.assets(Number(url.searchParams.get('materialId') || 0)) })
      return true
    }
    if (action === 'records') { send(res, 200, await creator.records(publishQueryOf(url))); return true }
    if (action === 'record') { send(res, 200, await creator.record(Number(url.searchParams.get('id') || 0))); return true }
    return false
  }
  if (action === 'register') { send(res, 200, await creator.register(body)); return true }
  if (action === 'text') {
    send(res, 200, await creator.saveText(Number(body.id || 0), typeof body.text === 'string' ? body.text : ''))
    return true
  }
  if (action === 'delete') { send(res, 200, await creator.remove(Number(body.id || 0))); return true }
  if (action === 'extract') { send(res, 200, await creator.extract(Number(body.id || 0))); return true }
  if (action === 'analyze') { send(res, 200, await creator.analyze(body)); return true }
  if (action === 'asset/save') { send(res, 200, await creator.saveAsset(body)); return true }
  if (action === 'asset/update') {
    send(res, 200, await creator.updateAsset(Number(body.id || 0), body))
    return true
  }
  if (action === 'asset/delete') { send(res, 200, await creator.removeAsset(Number(body.id || 0))); return true }
  if (action === 'export') { send(res, 200, await creator.export(body)); return true }
  if (action === 'record/create') { send(res, 200, await creator.createRecord(body)); return true }
  if (action === 'record/update') { send(res, 200, await creator.updateRecord(Number(body.id || 0), body)); return true }
  if (action === 'record/delete') { send(res, 200, await creator.removeRecord(Number(body.id || 0))); return true }
  if (action === 'record/draft') { send(res, 200, await creator.draftFromAsset(body)); return true }
  if (action === 'record/export') { send(res, 200, await creator.exportRecords(body)); return true }
  return false
}
