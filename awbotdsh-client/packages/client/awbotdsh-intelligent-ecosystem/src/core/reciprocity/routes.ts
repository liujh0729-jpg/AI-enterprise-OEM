/**
 * 互惠准入的宿主路由：只有小世界管理员能查看与开关。
 * GET 返回 status；POST 支持 enable / disable。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/reciprocity/routes
 */
import type { ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { ReciprocityService } from './service.ts'
import { appendAudit } from '../audit.ts'

const PATH = '/api/awbotdsh/ecosystem/reciprocity'

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

export interface ReciprocityLedgerPort {
  summary(): unknown
}

export function registerReciprocityRoutes(
  ctx: Context,
  service: ReciprocityService,
  auditFile?: string,
  ledger?: ReciprocityLedgerPort,
): void {
  const route: WebRoute = {
    kind: 'exact',
    path: PATH,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (peer?.principal.kind !== 'owner') {
        send(res, 403, { error: '仅小世界管理员可管理 P2P 网络', code: 'reciprocity.forbidden' })
        return
      }
      try {
        if (req.method === 'GET') {
          send(res, 200, { status: await service.status(), ledger: ledger?.summary() ?? null })
          return
        }
        if (req.method !== 'POST') {
          send(res, 405, { error: '不支持的方法', code: 'reciprocity.method' })
          return
        }
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
        if (body.action === 'enable') {
          await service.enable()
          await appendAudit(auditFile, { action: 'p2p-enable' }).catch(() => undefined)
          send(res, 200, { status: await service.status() })
          return
        }
        if (body.action === 'disable') {
          await service.disable()
          await appendAudit(auditFile, { action: 'p2p-disable' }).catch(() => undefined)
          send(res, 200, { status: await service.status() })
          return
        }
        send(res, 400, { error: '未知操作', code: 'reciprocity.action' })
      } catch (error) {
        send(res, 400, {
          error: error instanceof Error ? error.message : '互惠操作失败',
          code: 'reciprocity.failed',
        })
      }
    },
  }
  ctx.effect(() => ctx.webServer.register(route))
}
