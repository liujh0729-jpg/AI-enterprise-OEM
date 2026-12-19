import { describe, expect, it } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { handleMcpMessage, MCP_PROTOCOL_VERSION } from '../src/app/mcp-endpoint.js'

const tools = [
  {
    name: 'demo_echo',
    description: '回显',
    parameters: { text: { type: 'string', required: true }, count: { type: 'integer' } },
    output: { schema: { type: 'string' } },
    async execute(args: Record<string, unknown>) {
      if (args.fail === true) throw new Error('故意失败')
      return `echo:${String(args.text ?? '')}`
    },
  },
  {
    name: 'demo_fail',
    description: '总是失败',
    parameters: {},
    output: { schema: { type: 'string' } },
    async execute() {
      throw new Error('故意失败')
    },
  },
] as unknown as ToolDefinition[]

describe('MCP endpoint (JSON-RPC subset)', () => {
  it('answers initialize with server info and protocol version', async () => {
    const response = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'initialize' }, tools)
    expect(response).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocolVersion: MCP_PROTOCOL_VERSION, serverInfo: { name: 'awbotdsh-media' } } })
  })

  it('lists tools with object input schemas and required fields', async () => {
    const response = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, tools) as { result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> } }
    const echo = response.result.tools.find(tool => tool.name === 'demo_echo')
    expect(echo?.inputSchema).toMatchObject({
      type: 'object',
      required: ['text'],
      properties: { text: { type: 'string' }, count: { type: 'integer' } },
    })
    expect((echo?.inputSchema as { properties: Record<string, unknown> }).properties).not.toHaveProperty('text.required')
  })

  it('calls a tool and returns text content', async () => {
    const response = await handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'demo_echo', arguments: { text: 'hi' } } }, tools)
    expect(response).toMatchObject({ id: 3, result: { content: [{ type: 'text', text: 'echo:hi' }], isError: false } })
  })

  it('reports tool failures as isError instead of throwing', async () => {
    const response = await handleMcpMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'demo_fail' } }, tools)
    expect(response).toMatchObject({ result: { isError: true, content: [{ type: 'text', text: '故意失败' }] } })
  })

  it('rejects unknown tools and methods', async () => {
    expect(await handleMcpMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope' } }, tools))
      .toMatchObject({ error: { code: -32602 } })
    expect(await handleMcpMessage({ jsonrpc: '2.0', id: 6, method: 'resources/list' }, tools))
      .toMatchObject({ error: { code: -32601 } })
  })

  it('ignores notifications and answers ping', async () => {
    expect(await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools)).toBeNull()
    expect(await handleMcpMessage({ jsonrpc: '2.0', id: 7, method: 'ping' }, tools)).toEqual({ jsonrpc: '2.0', id: 7, result: {} })
  })
})
