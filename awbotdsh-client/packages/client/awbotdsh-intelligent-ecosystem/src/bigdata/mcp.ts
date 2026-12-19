import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { failureMessage, isP2PError } from './errors.ts'
import type { BigDataService } from './service.ts'

const MAX_BODY = 256 * 1024

const TOOLS = [
  {
    name: 'bigdata_datasets',
    description: 'List shared big-data datasets with columns, filters, shard coverage and local watermarks.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'bigdata_query',
    description: 'Query a joined shared dataset. Requires local shard storage and seeding duty; filters must be whitelisted by the dataset.',
    inputSchema: {
      type: 'object',
      properties: {
        dataset: { type: 'string', description: 'Dataset key.' },
        filters: { type: 'object', description: 'Whitelisted filter fields.' },
        limit: { type: 'number', minimum: 1, maximum: 2000 },
        scene: { type: 'string', description: 'Purpose declaration; required for network-side queries.' },
      },
      // MCP 调用方不是 owner/tool，service 对非本机请求强制要求 scene（service.ts normalizeQuery）。
      required: ['dataset', 'scene'],
    },
  },
  {
    name: 'bigdata_shard_status',
    description: 'Local shard holdings, declarations, download queue, integrity checks and entitlements.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'bigdata_report',
    description: 'Contribute one record into the local inbox. Provenance is mandatory; upload only happens when contribution is enabled.',
    inputSchema: {
      type: 'object',
      properties: {
        dataset: { type: 'string' },
        payload: { type: 'object' },
        op: { type: 'string', enum: ['insert', 'upsert'] },
        natural_key: { type: 'string' },
        provenance: { type: 'object' },
      },
      required: ['dataset', 'payload', 'provenance'],
    },
  },
  {
    name: 'bigdata_network_stats',
    description: 'Aggregate network size per dataset with today service stats; no peer identities.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
] as const

async function readBody(req: IncomingMessage): Promise<string> {
  req.setEncoding('utf8')
  let raw = ''
  for await (const chunk of req) {
    raw += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    if (Buffer.byteLength(raw) > MAX_BODY) throw new Error('请求体超过 256KB')
  }
  return raw
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(body))
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * MCP 服务面（Streamable HTTP，仅 loopback 的宿主路由）：薄封装 service，不实现第二套权限。
 * 调用方带本机节点的自签令牌（Bearer）；闸门拒绝以 tool error 形式返回，附可行动指引。
 */
export function registerBigdataMcp(ctx: Context, service: BigDataService): void {
  const route: WebRoute = {
    kind: 'exact',
    path: '/intelligent-work/mcp',
    auth: 'required',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        send(res, 405, { error: '仅支持 POST' })
        return
      }
      const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]?.trim() ?? ''
      if (!service.acceptsToken(bearer)) {
        send(res, 401, { status: 'error', error_code: 'P2P_NO_LICENSE', error_message: '缺少或无效的节点令牌' })
        return
      }
      let message: Record<string, unknown>
      try {
        message = recordOf(JSON.parse(await readBody(req)))
      } catch (error) {
        send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: failureMessage(error) } })
        return
      }
      const id = message.id ?? null
      const method = typeof message.method === 'string' ? message.method : ''
      const params = recordOf(message.params)
      if (method === 'initialize') {
        send(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'awbotdsh-insight-bigdata', version: '0.1.0' },
          },
        })
        return
      }
      if (method.startsWith('notifications/')) {
        res.writeHead(202)
        res.end()
        return
      }
      if (method === 'ping') {
        send(res, 200, { jsonrpc: '2.0', id, result: {} })
        return
      }
      if (method === 'tools/list') {
        send(res, 200, { jsonrpc: '2.0', id, result: { tools: TOOLS } })
        return
      }
      if (method === 'tools/call') {
        const name = typeof params.name === 'string' ? params.name : ''
        const args = recordOf(params.arguments)
        const result = await callTool(service, name, args)
        send(res, 200, { jsonrpc: '2.0', id, result })
        return
      }
      send(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `未知方法：${method}` } })
    },
  }
  ctx.effect(() => ctx.webServer.register(route))
}

async function callTool(service: BigDataService, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    const value = await dispatch(service, name, args)
    return { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false }
  } catch (error) {
    const payload = isP2PError(error)
      ? { error_code: error.code, error_message: error.message, guidance: error.guidance('en') }
      : { error_code: 'BIGDATA_ERROR', error_message: failureMessage(error), guidance: '请到「应用基础设置 → P2P 设置」查看状态并同步后重试。' }
    return { content: [{ type: 'text', text: JSON.stringify(payload) }], isError: true }
  }
}

async function dispatch(service: BigDataService, name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'bigdata_datasets':
      return service.datasets()
    case 'bigdata_query':
      return service.query({ dataset: args.dataset, filters: recordOf(args.filters), limit: args.limit, scene: args.scene }, 'mcp')
    case 'bigdata_shard_status':
      return service.shardStatus()
    case 'bigdata_report':
      return service.report({
        dataset: args.dataset,
        payload: recordOf(args.payload),
        op: args.op,
        natural_key: args.natural_key,
        provenance: recordOf(args.provenance),
      })
    case 'bigdata_network_stats':
      return service.networkStats()
    default:
      throw new Error(`未知工具：${name}`)
  }
}
