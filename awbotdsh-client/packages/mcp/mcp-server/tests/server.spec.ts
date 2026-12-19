/** HTTP transport projection: the registry catalog, CUA additions, and serialized program calls. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolBatchInput, ToolBatchResult } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createAgentMcpServer } from '../src/server.ts'

const image = {
  attachmentId: brandString<AttachmentId>('screenshot-1'),
  mediaType: 'image/png' as const,
  bytes: 3,
  width: 2,
  height: 2,
}

const cuaRegistration = {
  name: 'cua_run_code',
  description: 'Run a program against the global cua object.',
  parameters: {
    type: 'object',
    properties: {
      code: { type: 'string' }, description: { type: 'string' },
      sandbox_permissions: { type: 'string' }, justification: { type: 'string' },
    },
    required: ['code', 'description'], additionalProperties: false,
  },
}

const globRegistration = {
  name: 'glob',
  description: 'Find files.',
  parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
}

function batch(text: string): ToolBatchResult {
  return {
    results: [{ callId: 'mcp-1' as never, result: { isError: false, value: text, content: [{ type: 'text', text }] } }],
    additionalContexts: [], concluded: false,
  }
}

function imageBatch(): ToolBatchResult {
  return {
    results: [{ callId: 'mcp-1' as never, result: { isError: false, value: null, content: [{ type: 'image', attachment: image }] } }],
    additionalContexts: [], concluded: false,
  }
}

interface Options {
  programs?: boolean
  imageResult?: boolean
}

function fixture(options: Options = {}) {
  const ctx = new Context()
  const maintenance = new AbortController()
  const members: Pick<Agent, 'id' | 'ctx' | 'runMaintenance' | 'cancel' | 'whenIdle'> = {
    id: brandString<SessionId>('mcp-fake'),
    ctx: new Context(),
    runMaintenance: <T>(task: (signal: AbortSignal) => Promise<T>) => task(maintenance.signal),
    cancel: () => { maintenance.abort() },
    whenIdle: async () => {},
  }
  const agent = members as Agent
  const execute = vi.fn(async (input: ToolBatchInput): Promise<ToolBatchResult> => {
    const name = input.calls[0]?.name
    if (options.imageResult === true && name === 'cua_run_code') return imageBatch()
    return batch(`${String(name)} output`)
  })
  const get = vi.fn((name: string) => name === 'glob' ? globRegistration : name === 'cua_run_code' ? cuaRegistration : undefined)
  const getAll = vi.fn(() => [globRegistration, cuaRegistration])
  const readImage = vi.fn(async () => ({ ref: image, data: new Uint8Array([1, 2, 3]) }))
  const readImageRequest = vi.fn(async () => ({ data: new Uint8Array([4, 5, 6]), mediaType: 'image/png' as const }))
  const release = vi.fn(async () => {})
  const screenshotRequestTarget = vi.fn(() => ({ width: 2, height: 2, maxBytes: 100 }))
  const create = vi.fn(async (): Promise<AgentHandle> => ({ agent, dispose: async () => {} }))
  ctx.provide('agents', { create, withInitiator: <T>(_agent: Agent, task: () => T): T => task() } as never)
  ctx.provide('agentPresets', { defaultId: 'standard', mount: async () => undefined } as never)
  ctx.provide('tools', { getAll, get, execute } as never)
  ctx.provide('systemPrompt', { assemble: async () => ({ sections: [{ name: 'computer-use:dsh-cua', text: 'Fixture guidance' }] }) } as never)
  ctx.provide('attachments', { readImage, readImageRequest } as never)
  if (options.programs !== false) {
    ctx.provide('cuaPrograms', { release, screenshotRequestTarget } as never)
  }
  onTestFinished(async () => { await ctx.fiber.dispose() })
  return { ctx, execute, readImage, readImageRequest, release, screenshotRequestTarget }
}

async function setup(options: Options = {}) {
  const parts = fixture(options)
  const lifetime = new AbortController()
  const adapter = await createAgentMcpServer(parts.ctx, { consent: 'elicit', cwd: '/workspace', signal: lifetime.signal })
  onTestFinished(async () => {
    lifetime.abort()
    await adapter.dispose()
  })
  let id = 0
  const rpc = async (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const response = await adapter.transport.handleRequest(new Request('http://127.0.0.1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    }))
    expect(response.ok).toBe(true)
    return await response.json() as Record<string, unknown>
  }
  await rpc('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'server-spec', version: '1' },
  })
  const list = async () => (await rpc('tools/list')).result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }
  const call = async (name: string, args: Record<string, unknown>) => (await rpc('tools/call', { name, arguments: args })).result as {
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>
    isError?: boolean
  }
  return { ...parts, adapter, list, call }
}

describe('local MCP server', () => {
  it('lists registry tools plus the CUA reference and reset, stripping escalation fields', async () => {
    const { list } = await setup()
    const { tools } = await list()
    expect(tools.map(tool => tool.name)).toEqual(['glob', 'cua_run_code', 'cua_get_api_reference', 'cua_reset'])
    const program = tools.find(tool => tool.name === 'cua_run_code')
    expect(program?.inputSchema).toMatchObject({
      properties: { code: { type: 'string' }, description: { type: 'string' } },
      required: ['code', 'description'],
    })
    expect(program?.inputSchema).not.toHaveProperty('sandbox_permissions')
  })

  it('runs programs through the Agent executor and rejects escalation arguments before dispatch', async () => {
    const { call, execute } = await setup()
    const refused = await call('cua_run_code', {
      code: '1', description: 'Escalate', sandbox_permissions: 'danger-full-access', justification: 'test',
    })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]?.text).toContain('remove sandbox_permissions and justification')
    expect(execute).not.toHaveBeenCalled()
    const ran = await call('cua_run_code', { code: '1 + 1', description: 'Add' })
    expect(ran.content).toEqual([{ type: 'text', text: 'cua_run_code output' }])
    expect(execute).toHaveBeenCalledOnce()
  })

  it('serves the CUA API reference without executing a tool', async () => {
    const { call, execute } = await setup()
    const reference = await call('cua_get_api_reference', {})
    expect(reference.content).toEqual([{ type: 'text', text: '## cua API reference\n\nFixture guidance' }])
    expect(execute).not.toHaveBeenCalled()
  })

  it('projects CUA screenshots from the provider request version', async () => {
    const { call, readImage, readImageRequest, screenshotRequestTarget } = await setup({ imageResult: true })
    const result = await call('cua_run_code', { code: 'screenshot', description: 'Capture' })
    expect(result.content).toEqual([{ type: 'image', data: Buffer.from([4, 5, 6]).toString('base64'), mimeType: 'image/png' }])
    expect(screenshotRequestTarget).toHaveBeenCalledWith(image)
    expect(readImageRequest).toHaveBeenCalledOnce()
    expect(readImage).not.toHaveBeenCalled()
  })

  it('adds CUA tools when the provider is enabled after the server started', async () => {
    const { ctx, list, release, screenshotRequestTarget } = await setup({ programs: false })
    expect((await list()).tools.map(tool => tool.name)).toEqual(['glob', 'cua_run_code'])
    ctx.provide('cuaPrograms', { release, screenshotRequestTarget } as never)
    expect((await list()).tools.map(tool => tool.name)).toEqual([
      'glob', 'cua_run_code', 'cua_get_api_reference', 'cua_reset',
    ])
  })

  it('resets by cancelling the program, releasing its environment, and waiting for idle', async () => {
    const { call, release } = await setup()
    const result = await call('cua_reset', {})
    expect(result.isError).not.toBe(true)
    expect(release).toHaveBeenCalledOnce()
  })
})
