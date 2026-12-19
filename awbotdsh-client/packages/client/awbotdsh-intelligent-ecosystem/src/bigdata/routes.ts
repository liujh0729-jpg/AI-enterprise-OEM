import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { failureMessage, isP2PError } from './errors.ts'
import type { BigDataService } from './service.ts'

const MAX_BODY = 256 * 1024
type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  req.setEncoding('utf8')
  let raw = ''
  for await (const chunk of req) {
    raw += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    if (Buffer.byteLength(raw) > MAX_BODY) throw new Error('请求内容超过 256KB')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw || '{}')
  } catch {
    throw Object.assign(new Error('请求 JSON 无效'), { code: 'BAD_REQUEST' })
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
}

/** 查询参数里的 limit：非数字或非有限值回落默认，避免 NaN 进 SQL。 */
function limitOf(url: URL, fallback: number): number {
  const parsed = Number(url.searchParams.get('limit'))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function ownerOnly(peer: Peer): boolean {
  return peer?.principal.kind === 'owner'
}

function errorBody(error: unknown): { status: 'error'; error_code: string; error_message: string; error: string; guidance: string } {
  if (isP2PError(error)) {
    return { status: 'error', error_code: error.code, error_message: error.message, error: error.message, guidance: error.guidance('zh') }
  }
  const message = failureMessage(error)
  return { status: 'error', error_code: 'BIGDATA_ERROR', error_message: message, error: message, guidance: '' }
}

/**
 * 面板路由：`/api/intelligent-work/bigdata/*`（宿主会话，宿主所有者）。
 * 原先给 OEM 后端用的配对密钥面已移除：节点身份自签、发现走 DHT，不再需要本机配对凭据。
 */
export function registerBigdataRoutes(ctx: Context, service: BigDataService): void {
  const api: WebRoute = {
    kind: 'prefix',
    path: '/api/intelligent-work/bigdata',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (!ownerOnly(peer)) {
        send(res, 403, { error: '仅宿主所有者可访问大数据' })
        return
      }
      const url = new URL(req.url ?? '/', 'http://local')
      const action = url.pathname.slice('/api/intelligent-work/bigdata'.length).replace(/^\/+/, '')
      try {
        if (req.method === 'GET') {
          if (action === '' || action === 'state') {  send(res, 200, service.status()); return }
          if (action === 'datasets') {  send(res, 200, service.datasets()); return }
          if (action === 'shards') {  send(res, 200, service.shardStatus()); return }
          if (action === 'network') {  send(res, 200, service.networkStats()); return }
          if (action === 'inbox') {  send(res, 200, service.inbox(limitOf(url, 50))); return }
          if (action === 'imports') {  send(res, 200, { rows: service.imports(limitOf(url, 20)) }); return }
          if (action === 'settings') {  send(res, 200, service.settings()); return }
          if (action === 'sync') {  send(res, 200, service.syncNow()); return }
          if (action === 'sync/last') {  send(res, 200, { report: service.status().last_sync }); return }
          if (action === 'traces') {
            send(res, 200, {
              traces: await service.traces({
                ...(url.searchParams.get('code') ? { code: url.searchParams.get('code') ?? '' } : {}),
                ...(url.searchParams.get('requester') ? { requester: url.searchParams.get('requester') ?? '' } : {}),
                limit: limitOf(url, 20),
              }),
            }); return
          }
          send(res, 404, { error: '接口不存在' })
          return
        }
        if (req.method !== 'POST') {
          send(res, 405, { error: '不支持的方法' })
          return
        }
        const body = await readBody(req)
        if (action === 'settings') {  send(res, 200, await service.updateSettings(body)); return }
        if (action === 'join') {  send(res, 200, await service.join()); return }
        if (action === 'leave') {  send(res, 200, await service.leave(body.mode === 'delete' ? 'delete' : 'keep')); return }
        if (action === 'query') {  send(res, 200, await service.query(body, 'owner')); return }
        if (action === 'report') {  send(res, 200, await service.report(body)); return }
        if (action === 'flush') {  send(res, 200, await service.flushIngest()); return }
        if (action === 'import') {  send(res, 200, service.recordImport(body as Parameters<typeof service.recordImport>[0])); return }
        if (action === 'sync') {  send(res, 200, await service.syncNow()); return }
        send(res, 404, { error: '接口不存在' })
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 'BAD_REQUEST') {
          send(res, 400, { error: error instanceof Error ? error.message : '请求 JSON 无效' })
          return
        }
        send(res, isP2PError(error) ? 400 : 500, errorBody(error))
      }
    },
  }

  ctx.effect(() => ctx.webServer.register(api))
}
