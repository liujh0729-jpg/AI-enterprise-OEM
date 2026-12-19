import { describe, expect, it } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { handleMcpMessage, MCP_PROTOCOL_VERSION, MCP_SERVER_NAME } from '../src/app/mcp-endpoint.js'

/** 记录 execute 收到的参数，用于断言 arguments 的规整与转发。 */
function recorder(): { tools: ToolDefinition[]; received: Array<Record<string, unknown>> } {
  const received: Array<Record<string, unknown>> = []
  const tools = [
    {
      name: 'demo_record',
      description: '记录参数',
      parameters: {},
      async execute(args: Record<string, unknown>) {
        received.push(args)
        return 'ok'
      },
    },
  ] as unknown as ToolDefinition[]
  return { tools, received }
}

describe('MCP endpoint edge cases', () => {
  it('processes every message of a batch independently and drops notifications from replies', async () => {
    const tools: ToolDefinition[] = []
    const batch = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
    ]
    const replies = await Promise.all(batch.map(message => handleMcpMessage(message, tools)))
    expect(replies[0]).toMatchObject({ jsonrpc: '2.0', id: 1, result: { tools: [] } })
    expect(replies[1]).toBeNull()
    expect(replies[2]).toEqual({ jsonrpc: '2.0', id: 2, result: {} })
    expect(replies.filter(Boolean)).toHaveLength(2)
  })

  it('omits required and keeps empty properties for a tool without parameters', async () => {
    const tools = [{ name: 'demo_empty', description: '', parameters: {} }] as unknown as ToolDefinition[]
    const response = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, tools) as {
      result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }
    }
    const schema = response.result.tools[0]?.inputSchema
    expect(schema).toMatchObject({ type: 'object', properties: {}, additionalProperties: false })
    expect(schema).not.toHaveProperty('required')
  })

  it('moves required fields into the required array without leaving required in properties', async () => {
    const tools = [{
      name: 'demo_schema',
      description: '',
      parameters: {
        text: { type: 'string', required: true },
        count: { type: 'integer' },
      },
    }] as unknown as ToolDefinition[]
    const response = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, tools) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown>; required?: string[] } }> }
    }
    const schema = response.result.tools[0]?.inputSchema
    expect(schema?.required).toEqual(['text'])
    expect(schema?.properties).toEqual({ text: { type: 'string' }, count: { type: 'integer' } })
    expect(schema?.properties.text).not.toHaveProperty('required')
  })

  it('treats null, array and string arguments as an empty object', async () => {
    const { tools, received } = recorder()
    for (const args of [null, [1, 2], 'text']) {
      const response = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'demo_record', arguments: args } }, tools)
      expect(response).toMatchObject({ result: { isError: false } })
    }
    expect(received).toEqual([{}, {}, {}])
  })

  it('forwards arguments unchanged, including nested objects and numbers', async () => {
    const { tools, received } = recorder()
    const args = { scene: { id: 7, tags: ['a', 'b'] }, count: 3 }
    await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'demo_record', arguments: args } }, tools)
    expect(received[0]).toBe(args)
    expect(received[0]).toEqual({ scene: { id: 7, tags: ['a', 'b'] }, count: 3 })
  })

  it('serializes object results as JSON text and undefined as null', async () => {
    const tools = [
      { name: 'demo_object', description: '', parameters: {}, async execute() { return { ok: true, n: 2 } } },
      { name: 'demo_undefined', description: '', parameters: {}, async execute() { return undefined } },
    ] as unknown as ToolDefinition[]
    expect(await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'demo_object' } }, tools))
      .toMatchObject({ result: { content: [{ type: 'text', text: '{"ok":true,"n":2}' }], isError: false } })
    expect(await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'demo_undefined' } }, tools))
      .toMatchObject({ result: { content: [{ type: 'text', text: 'null' }], isError: false } })
  })

  it('reports the source protocol version and server name from initialize', async () => {
    expect(MCP_PROTOCOL_VERSION).toBe('2025-06-18')
    expect(MCP_SERVER_NAME).toBe('awbotdsh-media')
    const response = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'initialize' }, [])
    expect(response).toMatchObject({
      result: { protocolVersion: MCP_PROTOCOL_VERSION, serverInfo: { name: MCP_SERVER_NAME } },
    })
  })

  it('returns -32601 for unknown methods and -32602 for unknown tools with readable messages', async () => {
    const methodError = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'resources/list' }, [])
    expect(methodError).toMatchObject({ id: 1, error: { code: -32601, message: '不支持的方法：resources/list' } })
    const toolError = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope' } }, [])
    expect(toolError).toMatchObject({ id: 2, error: { code: -32602, message: '未知工具：nope' } })
  })
})
