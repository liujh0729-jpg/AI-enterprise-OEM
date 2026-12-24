/**
 * 内置 MCP 服务的 stdio 入口：按行收发 JSON-RPC，实现 initialize / tools/list / tools/call。
 *
 * 由 mcpManager 以 `node mcp-builtin-worker.js` 启动（同一 Node 可执行文件、同一 DSH_HOME），
 * 自行初始化知识库与本地表格，复用主进程同一套实现。stdout 只写协议消息，诊断走 stderr。
 */
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { KnowledgeService } from './knowledge/service.js'
import { LocalTableStore } from './daily/local-tables.js'
import { PresentationService } from './daily/presentation/service.js'
import { PdfService } from './daily/pdf/service.js'
import { FlowchartService } from './daily/flowchart/service.js'
import { BUILTIN_MCP_SERVER, BUILTIN_MCP_TOOLS, callBuiltinMcpTool, type BuiltinMcpDeps } from './mcp-builtin.js'

interface JsonRpcMessage {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

/** 与知识库插件一致：DSH_HOME 优先，否则用户主目录下的 .dsh。 */
function dshHome(): string {
  return path.resolve(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'))
}

/** 知识库配置与主进程共用同一 settings.json，根目录以它为准。 */
async function openDeps(): Promise<{ deps: BuiltinMcpDeps; close(): Promise<void> }> {
  const home = dshHome()
  const knowledge = await new KnowledgeService(home, {
    listSessions: async () => [],
    snapshot: async () => { throw new Error('内置 MCP 不可读取会话') },
  }).init()
  const tables = new LocalTableStore()
  await tables.init()
  // 演示画布的帧来源在 worker 里只用于核对可解析性；PPT / 思维导图 / 原型句柄以空实现拒绝，避免读第二套状态。
  const presentation = new PresentationService({
    ppt: { get: () => { throw new Error('worker 不读取 PPT 项目') } },
    tables,
    mindmap: { export: async () => { throw new Error('worker 不读取思维导图') } },
    prototype: { list: () => [] },
  })
  await presentation.init()
  // PDF 文档库是纯本地 JSON 库：内置 MCP 与主进程读同一份数据目录。
  const pdf = new PdfService()
  await pdf.init()
  // 流程图与主进程共用同一数据根（$DSH_HOME 下的插件目录），不复制第二份存储。
  const flowchart = new FlowchartService()
  await flowchart.init()
  return {
    deps: { knowledge, tables, presentation, pdf, flowchart },
    close: async () => { await knowledge.dispose() },
  }
}

function send(message: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(message) + '\n')
}

function reply(id: JsonRpcMessage['id'], result: unknown): void {
  send({ jsonrpc: '2.0', id: id ?? null, result })
}

function fail(id: JsonRpcMessage['id'], code: number, message: string): void {
  send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
}

async function main(): Promise<void> {
  const opened = await openDeps()
  let closing = false
  const shutdown = async (): Promise<void> => {
    if (closing) return
    closing = true
    await opened.close().catch(() => undefined)
    process.exit(0)
  }
  process.on('SIGTERM', () => { void shutdown() })
  process.on('SIGINT', () => { void shutdown() })
  process.stdin.on('close', () => { void shutdown() })

  const lines = createInterface({ input: process.stdin })
  for await (const line of lines) {
    const raw = line.trim()
    if (!raw) continue
    let message: JsonRpcMessage
    try {
      message = JSON.parse(raw) as JsonRpcMessage
    } catch {
      fail(null, -32700, 'JSON 解析失败')
      continue
    }
    const method = typeof message.method === 'string' ? message.method : ''
    try {
      if (method === 'initialize') {
        reply(message.id, {
          protocolVersion: '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: BUILTIN_MCP_SERVER, version: '0.2.1' },
        })
      } else if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
        // 通知没有响应。
      } else if (method === 'ping') {
        reply(message.id, {})
      } else if (method === 'tools/list') {
        reply(message.id, { tools: BUILTIN_MCP_TOOLS })
      } else if (method === 'tools/call') {
        const params = message.params ?? {}
        const name = typeof params.name === 'string' ? params.name : ''
        const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? params.arguments as Record<string, unknown>
          : {}
        try {
          const value = await callBuiltinMcpTool(opened.deps, name, args)
          reply(message.id, { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false })
        } catch (error) {
          reply(message.id, {
            content: [{ type: 'text', text: JSON.stringify({ error_message: error instanceof Error ? error.message : String(error) }) }],
            isError: true,
          })
        }
      } else {
        fail(message.id, -32601, `未知方法：${method}`)
      }
    } catch (error) {
      fail(message.id, -32603, error instanceof Error ? error.message : String(error))
    }
  }
  await shutdown()
}

void main().catch((error: unknown) => {
  process.stderr.write(`内置 MCP 启动失败：${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
