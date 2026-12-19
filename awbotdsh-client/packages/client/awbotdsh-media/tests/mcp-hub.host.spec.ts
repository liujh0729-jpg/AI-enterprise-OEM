import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { MCP_ENDPOINT_PATH, MCP_SERVER_NAME, registerMediaMcpHub } from '../src/mcp-hub.js'

/** 假的 ctx：只提供 get。 */
function fakeContext(services: Record<string, unknown>): Context {
  return { get: (name: string, _required?: boolean) => services[name] } as unknown as Context
}

describe('MCP Hub 注册', () => {
  it('有 mcp-manager 与 webServer 时注册 streamable-http 条目', () => {
    const registered: Array<[string, { transport: string; url: string; toolLoading?: string }]> = []
    const manager = { register: (name: string, entry: { transport: 'streamable-http'; url: string; toolLoading?: string }) => { registered.push([name, entry]); return () => undefined } }
    const ctx = fakeContext({ mcpManager: manager, webServer: { getOrigin: () => 'http://127.0.0.1:3080' } })
    registerMediaMcpHub(ctx)
    expect(registered).toEqual([[MCP_SERVER_NAME, { transport: 'streamable-http', url: `http://127.0.0.1:3080${MCP_ENDPOINT_PATH}`, toolLoading: 'on-demand' }]])
  })

  it('没有 mcp-manager 时静默跳过（不拦截插件加载）', () => {
    const dispose = registerMediaMcpHub(fakeContext({ webServer: { getOrigin: () => 'http://x' } }))
    expect(typeof dispose).toBe('function')
    // 空操作 disposer 可重复调用且不抛错。
    expect(() => { dispose() }).not.toThrow()
  })

  it('端口未绑定（getOrigin 抛错）时跳过', () => {
    let called = false
    const manager = { register: () => { called = true; return () => undefined } }
    const ctx = fakeContext({ mcpManager: manager, webServer: { getOrigin: () => { throw new Error('not bound') } } })
    registerMediaMcpHub(ctx)
    expect(called).toBe(false)
  })

  it('返回 mcp-manager 给的 disposer', () => {
    let disposed = false
    const manager = { register: () => () => { disposed = true } }
    const ctx = fakeContext({ mcpManager: manager, webServer: { getOrigin: () => 'http://127.0.0.1:3080' } })
    registerMediaMcpHub(ctx)()
    expect(disposed).toBe(true)
  })
})
