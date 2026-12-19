/**
 * MCP 端点的 HTTP 外壳：在 `/api/drama/mcp` 接收 JSON-RPC 请求并发响应。
 *
 * 消息处理（initialize / tools/list / tools/call / ping）在 `app/mcp-endpoint`，
 * 本文件只负责请求体读取、大小上限与响应写出。鉴权沿用 `/api/drama` 的 owner 校验。
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { handleMcpMessage, type McpRequest, type McpTool } from '../app/mcp-endpoint.js'

/** 读取请求体：有长度上限，超限拒绝。 */
async function readBody(req: IncomingMessage, limit = 12 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buffer.length
    if (size > limit) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * 构造 `/api/drama/mcp` 的处理器。
 * @param tools - 工具表工厂；每次请求重新读取，避免缓存过期（由组合根传 `dramaTools(service)`）。
 */
export function createMcpHandler(tools: () => readonly McpTool[]): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '只支持 POST' }))
      return
    }
    // 调用方断开时取消工具执行：不把已经开始的长任务留成孤儿。
    const aborter = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) aborter.abort()
    })
    const send = (status: number, body: unknown): void => {
      if (body === null) {
        res.writeHead(202)
        res.end()
        return
      }
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(await readBody(req))
    } catch (error) {
      send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: error instanceof Error ? error.message : '解析失败' } })
      return
    }
    const available = tools()
    // 支持批量请求（数组）；空数组按规范回 -32600。
    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        send(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: '空批量请求' } })
        return
      }
      const replies = []
      for (const item of parsed) {
        if (!item || typeof item !== 'object') {
          replies.push({ jsonrpc: '2.0', id: null, error: { code: -32600, message: '批量中的元素必须是请求对象' } })
          continue
        }
        replies.push(await handleMcpMessage(item as McpRequest, available, aborter.signal))
      }
      // 全是通知时没有可回写的内容：按规范回 202。
      send(replies.some(Boolean) ? 200 : 202, replies.some(Boolean) ? replies.filter(Boolean) : null)
      return
    }
    if (!parsed || typeof parsed !== 'object') {
      send(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: '无效请求' } })
      return
    }
    try {
      const request: McpRequest = parsed
      const response = await handleMcpMessage(request, available, aborter.signal)
      send(response === null ? 202 : 200, response)
    } catch (error) {
      const id = (parsed as { id?: unknown }).id ?? null
      send(500, { jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } })
    }
  }
}
