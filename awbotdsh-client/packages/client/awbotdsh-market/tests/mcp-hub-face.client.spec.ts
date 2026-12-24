/**
 * MCP Hub 数据面：运行状态摘要必须带上后端给出的统计（已连接工具数、
 * 重连次数与下次重试时间），而不是只显示一个 state 字符串。
 */
import { describe, expect, it } from 'vitest'
import { createMcpHubFace } from '../src/client/mcp-hub-face.ts'

/** 构造只含 remote.settings 与 remote.mcpManager 的最小 ctx。 */
function faceWith(status: Record<string, unknown>) {
  const settings = {
    describe: async () => ({
      ok: true as const,
      value: {
        namespaces: [{
          ns: 'mcp',
          revision: 1,
          value: { servers: { github: { transport: 'stdio', command: 'npx', args: ['-y', 'server-github'], enabled: true } } },
        }],
      },
    }),
    mutate: async () => ({ ok: true as const, value: undefined }),
  }
  const mcpManager = {
    watch: async function* () {
      yield [{ name: 'github', status }]
    },
    probe: async () => ({ ok: true as const, value: {} }),
    restart: async () => ({ ok: true as const, value: undefined }),
    startAuthorization: async () => ({ ok: true as const, value: { id: 'a', phase: 'starting' } }),
    signOut: async () => ({ ok: true as const, value: undefined }),
  }
  const ctx = {
    get: (name: string) => name === 'remote' ? {} : name === 'remote.settings' ? settings : name === 'remote.mcpManager' ? mcpManager : undefined,
  }
  return createMcpHubFace(ctx as never)
}

describe('MCP Hub status statistics', () => {
  it('reports the connected tool count and connection time from the manager status', async () => {
    const connectedAt = Date.parse('2026-12-23T10:00:00Z')
    const face = faceWith({ state: 'connected', toolCount: 7, connectedAt })
    const state = await face.load()
    const row = state.servers.find(server => server.name === 'github')
    expect(row?.status).toContain('connected')
    expect(row?.status).toContain('7 个工具')
    expect(row?.status).toContain('连接于')
  })

  it('reports reconnect attempt budget and next retry time', async () => {
    const nextRetryAtMs = Date.parse('2026-12-23T10:01:00Z')
    const face = faceWith({ state: 'reconnecting', attempt: 2, maxAttempts: 5, nextRetryAtMs, lastError: 'socket closed' })
    const state = await face.load()
    const row = state.servers.find(server => server.name === 'github')
    expect(row?.status).toContain('第 2/5 次重连')
    expect(row?.status).toContain('下次重试')
    expect(row?.status).toContain('socket closed')
  })

  it('reports the attempt number while connecting', async () => {
    const face = faceWith({ state: 'connecting', attempt: 1 })
    const state = await face.load()
    expect(state.servers.find(server => server.name === 'github')?.status).toContain('第 2 次尝试')
  })
})
